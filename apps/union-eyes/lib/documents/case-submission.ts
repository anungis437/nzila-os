/** Existing intake→document/version admission for an explicitly scoped primary submission. */
import { createHash, randomUUID } from 'node:crypto'
import { and, eq } from 'drizzle-orm'
import { documents, documentVersions, documentLinks, documentIntakes } from '@/db/schema/documents-schema'
import { claims } from '@/db/schema/claims-schema'
import { ApiError, ErrorCode } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'
import { enforceDocumentRead } from '@/lib/authority/store/enforce'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import { decideCase, drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source'
import { scanBufferWithClamAV, type MalwareScanResult } from '@/lib/security/clamav'
import { openIntake, checkIntakeForAcceptance, bindIntakeInTx, type IntakeStorage } from './intake-lifecycle'
import { blobIntakeStorage } from './intake-storage'
import { CaseSubmissionAdmission, CaseSubmissionAttachment, MAX_CASE_SUBMISSION_BYTES, CASE_SUBMISSION_MIME_TYPES, MEMBER_SUBMISSION_MATTER, STAFF_EVIDENCE_MATTER, matterForCaseSubmission, type CaseSubmissionMode } from './case-submission-contract'
import { digestCaseSubmissionKey, loadCaseSubmissionSource } from './case-submission-source'

export interface CaseSubmissionActor { organizationId: string; userId: string }
export interface CaseSubmissionDependencies { storage: IntakeStorage; scan: (bytes: Buffer) => Promise<MalwareScanResult> }
const production: CaseSubmissionDependencies = { storage: blobIntakeStorage, scan: scanBufferWithClamAV }
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

async function authorizeTargetIn(tx: RLSTx, actor: CaseSubmissionActor, caseId: string, expectedMode?: CaseSubmissionMode) {
  const own = await decideCase(tx, { ...actor, caseId, action: 'case:submit_own_evidence' })
  const mode = expectedMode ?? (own.effect === 'allow' ? 'member_submission' : 'staff_evidence')
  if (mode === 'member_submission') {
    const { rows: [context] } = await drizzleExecutor(tx).query<{ delegation: string | null }>("SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') AS delegation");
    if (context?.delegation) throw ApiError.forbidden('A personal submission cannot act under another person’s authority.')
  }
  const allowed = mode === 'member_submission' ? own : await decideCase(tx, { ...actor, caseId, action: 'case:upload_evidence' })
  if (allowed.effect !== 'allow') throw ApiError.notFound('Case')
  const parent = await loadProcedureParentIn(tx, actor.organizationId, caseId, 'claim', true)
  if (parent.governedFormalMirror) throw ApiError.conflict('This primary phase continues in a formal grievance and is retained as recorded.')
  return { mode, parent }
}

export async function openCaseSubmissionIntake(actor: CaseSubmissionActor, caseId: string,
  file: { filename: string; mimeType: string; bytes: Buffer }, deps: CaseSubmissionDependencies = production) {
  if (file.bytes.length <= 0 || file.bytes.length > MAX_CASE_SUBMISSION_BYTES || !(CASE_SUBMISSION_MIME_TYPES as readonly string[]).includes(file.mimeType)) throw ApiError.badRequest('Unsupported case submission file.');
  const { mode } = await withRLSContext({ organizationId: actor.organizationId }, tx => authorizeTargetIn(tx, actor, caseId))
  return openIntake({ ...actor, operation: 'create_document', filename: file.filename, mimeType: file.mimeType,
    bytes: file.bytes, matter: { type: matterForCaseSubmission(mode), id: caseId } }, deps.storage)
}

const view = (source: NonNullable<Awaited<ReturnType<typeof loadCaseSubmissionSource>>>) => CaseSubmissionAttachment.parse({
  url: `/api/documents/${source.proof.documentId}/download`, documentId: source.proof.documentId, versionId: source.proof.versionId,
  retained: true, fileName: source.filename, fileSize: source.sizeBytes, fileType: source.mimeType,
  uploadedAt: source.uploadedAt, uploadedBy: source.principalUserId, malwareScan: source.proof.scan,
})

export async function acceptCaseSubmissionIntake(actor: CaseSubmissionActor, caseId: string, intakeId: string, deps: CaseSubmissionDependencies = production) {
  const intake = await withRLSContext({ organizationId: actor.organizationId }, async tx =>
    (await tx.select().from(documentIntakes).where(and(eq(documentIntakes.id, intakeId), eq(documentIntakes.organizationId, actor.organizationId), eq(documentIntakes.principalUserId, actor.userId))).limit(1))[0])
  if (!intake) throw ApiError.notFound('Intake')
  if (Number(intake.sizeBytes) <= 0 || Number(intake.sizeBytes) > MAX_CASE_SUBMISSION_BYTES || !(CASE_SUBMISSION_MIME_TYPES as readonly string[]).includes(intake.mimeType)) throw ApiError.conflict('The upload is not a supported case submission file.')
  const mode = intake.matterType === MEMBER_SUBMISSION_MATTER ? 'member_submission' : intake.matterType === STAFF_EVIDENCE_MATTER ? 'staff_evidence' : null
  if (!mode || intake.matterId !== caseId || intake.operation !== 'create_document' || intake.targetDocumentId !== null)
    throw ApiError.conflict('The upload was not opened for this primary case submission.')
  const checked = await checkIntakeForAcceptance({ ...actor, intakeId, operation: 'create_document', matter: { type: matterForCaseSubmission(mode), id: caseId } }, deps.storage)
  if (!checked.ok) {
    if (checked.kind === 'not_found') throw ApiError.notFound('Intake')
    if (checked.kind === 'object_missing') throw new ApiError(ErrorCode.SERVICE_UNAVAILABLE, 'The uploaded object is unavailable; no submission was accepted.')
    throw ApiError.conflict('The upload is expired, changed or no longer available for this submission.')
  }
  if (checked.replay) return withRLSContext({ organizationId: actor.organizationId }, async tx => {
    const read = checked.intake.acceptedDocumentId ? await enforceDocumentRead(drizzleExecutor(tx), { memberships: activeMembershipSource }, { principalUserId: actor.userId, organizationId: actor.organizationId, documentId: checked.intake.acceptedDocumentId, authenticated: true }) : null
    if (read?.effect !== 'allow') throw ApiError.notFound('Submission')
    const original = checked.intake.acceptedDocumentId ? await loadCaseSubmissionSource(drizzleExecutor(tx), actor.organizationId, checked.intake.acceptedDocumentId) : null
    if (!original || original.caseId !== caseId || original.principalUserId !== actor.userId) throw ApiError.conflict('The accepted submission source changed.')
    return { attachment: view(original), replay: true }
  })
  await withRLSContext({ organizationId: actor.organizationId }, tx => authorizeTargetIn(tx, actor, caseId, mode))
  // Scan the same bounded bytes whose hash/size match the immutable issued intake.
  const bytes = await deps.storage.read(checked.intake.storageKey, Number(checked.intake.sizeBytes))
  if (bytes.length !== Number(checked.intake.sizeBytes) || hash(bytes) !== checked.intake.contentHash)
    throw ApiError.conflict('The stored object changed; no submission was accepted.')
  const scan = await deps.scan(bytes)
  if (scan.status !== 'clean') throw new ApiError(scan.status === 'infected' ? ErrorCode.VALIDATION_ERROR : ErrorCode.SERVICE_UNAVAILABLE,
    scan.status === 'infected' ? 'The submission was blocked by malware scanning.' : 'Malware scanning is unavailable; no submission was accepted.')
  const documentId = randomUUID(), versionId = randomUUID(), now = new Date()
  const proof = CaseSubmissionAdmission.parse({ purpose: 'ue_case_evidence_admission_v1', version: 1, mode, intakeId,
    caseKind: 'claim', caseId, documentId, versionId, principalUserId: actor.userId, contentHash: checked.intake.contentHash,
    storageKeyDigest: digestCaseSubmissionKey(checked.intake.storageKey), sizeBytes: bytes.length, mimeType: checked.intake.mimeType,
    scan: { status: scan.status, engine: scan.engine, scannedAt: scan.scannedAt } })
  return withRLSContext({ organizationId: actor.organizationId }, async tx => {
    await authorizeTargetIn(tx, actor, caseId, mode)
    const [current] = await tx.select().from(documentIntakes).where(and(eq(documentIntakes.id, intakeId), eq(documentIntakes.organizationId, actor.organizationId), eq(documentIntakes.principalUserId, actor.userId))).limit(1).for('update')
    if (!current || current.storageKey !== checked.intake.storageKey || current.contentHash !== checked.intake.contentHash
      || current.matterType !== matterForCaseSubmission(mode) || current.matterId !== caseId || current.status !== 'open') throw ApiError.conflict('The upload changed before acceptance.')
    const metadata = { caseSubmission: proof }
    await tx.insert(documents).values({ id: documentId, organizationId: actor.organizationId, title: current.originalFilename,
      name: current.originalFilename, filename: current.originalFilename, fileUrl: `/api/documents/${documentId}/download`,
      fileType: current.mimeType, documentType: mode === 'member_submission' ? 'member_submission' : 'case_evidence',
      mimeType: current.mimeType, contentType: current.mimeType, fileSize: bytes.length, sizeBytes: bytes.length,
      blobContainer: process.env.AZURE_BLOB_CONTAINER ?? 'union-eyes', blobPath: current.storageKey, sha256: current.contentHash, checksum: current.contentHash,
      uploadedBy: actor.userId, uploadedAt: now, createdAt: now, updatedAt: now, privacyLabel: mode === 'member_submission' ? 'case_restricted' : 'team_confidential',
      containsPii: true, memberPii: mode === 'member_submission', containsLegalPrivilege: false, metadata })
    const [version] = await tx.insert(documentVersions).values({ id: versionId, organizationId: actor.organizationId, documentId, versionNo: 1,
      storageKey: current.storageKey, contentHash: current.contentHash, uploadedBy: actor.userId, uploadedAt: now, metadata }).returning({ uploadedAt: documentVersions.uploadedAt })
    if (!version) throw ApiError.conflict('The accepted document version was not recorded.')
    await tx.insert(documentLinks).values({ organizationId: actor.organizationId, documentId, linkedEntityType: 'case',
      linkedEntityId: caseId, linkedBy: actor.userId, linkedAt: now, metadata: { purpose: proof.purpose, intakeId } })
    await bindIntakeInTx(tx, { ...actor, intakeId, documentId, versionId })
    const attachment = CaseSubmissionAttachment.parse({ url: `/api/documents/${documentId}/download`, documentId, versionId,
      retained: true, fileName: current.originalFilename, fileSize: bytes.length, fileType: current.mimeType,
      uploadedAt: version.uploadedAt.toISOString(), uploadedBy: actor.userId, malwareScan: proof.scan })
    // Compatibility is a projection of a real admitted document, never a second file/store.
    const [row] = await tx.select({ attachments: claims.attachments }).from(claims).where(and(eq(claims.organizationId, actor.organizationId), eq(claims.claimId, caseId))).limit(1)
    const old = Array.isArray(row?.attachments) ? row.attachments : []
    await tx.update(claims).set({ attachments: [...old, attachment], updatedAt: now }).where(and(eq(claims.organizationId, actor.organizationId), eq(claims.claimId, caseId)))
    await persistAtomicAudit(tx, { ...actor, action: 'document.case_submission.accept', resourceType: 'documents', resourceId: documentId,
      details: { intakeId, versionId, caseKind: 'claim', caseId, mode, contentHash: current.contentHash, storageKeyDigest: proof.storageKeyDigest } })
    return { attachment, replay: false }
  })
}
