/** A formal case takes an actual tenant/principal/matter-bound intake, never a caller's URL or checksum. */
import { createHash, randomUUID } from 'node:crypto'
import { and, eq, sql } from 'drizzle-orm'
import { documents, documentVersions, documentLinks, documentIntakes } from '@/db/schema/documents-schema'
import { grievanceEvents } from '@/db/schema/domains/claims/grievance-lifecycle'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { ApiError, ErrorCode } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { scanBufferWithClamAV } from '@/lib/security/clamav'
import { openIntake, checkIntakeForAcceptance, bindIntakeInTx } from './intake-lifecycle'
import { blobIntakeStorage } from './intake-storage'
import { requireDocumentCaseWriteIn, requireExistingCaseDocumentWriteIn, type DocumentWriteActor } from './case-document-write'
import { MAX_CASE_SUBMISSION_BYTES, CASE_SUBMISSION_MIME_TYPES } from './case-submission-contract'
import type { CaseSubmissionDependencies } from './case-submission'
import { FORMAL_CASE_DOCUMENT_MATTER, FormalCaseDocumentInput, FormalCaseDocumentReceipt } from './formal-case-document-contract'

const production: CaseSubmissionDependencies = { storage: blobIntakeStorage, scan: scanBufferWithClamAV }
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export async function openFormalCaseDocumentIntake(actor: DocumentWriteActor, grievanceId: string,
  file: { filename: string; mimeType: string; bytes: Buffer }, deps = production) {
  if (!file.filename || file.filename.length > 255 || file.bytes.length <= 0 || file.bytes.length > MAX_CASE_SUBMISSION_BYTES
    || !(CASE_SUBMISSION_MIME_TYPES as readonly string[]).includes(file.mimeType)) throw ApiError.badRequest('Unsupported case evidence file.')
  await withRLSContext({ organizationId: actor.organizationId }, tx =>
    requireDocumentCaseWriteIn(tx, actor, { kind: 'grievance', id: grievanceId }))
  return openIntake({ ...actor, operation: 'create_document', filename: file.filename, mimeType: file.mimeType,
    bytes: file.bytes, matter: { type: FORMAL_CASE_DOCUMENT_MATTER, id: grievanceId } }, deps.storage)
}

export async function acceptFormalCaseDocumentIntake(actor: DocumentWriteActor, grievanceId: string,
  supplied: FormalCaseDocumentInput, deps = production) {
  grievanceId = grievanceId.toLowerCase()
  const input = FormalCaseDocumentInput.parse(supplied)
  await withRLSContext({ organizationId: actor.organizationId }, tx =>
    requireDocumentCaseWriteIn(tx, actor, { kind: 'grievance', id: grievanceId }))
  const checked = await checkIntakeForAcceptance({ ...actor, intakeId: input.intakeId, operation: 'create_document',
    matter: { type: FORMAL_CASE_DOCUMENT_MATTER, id: grievanceId } }, deps.storage)
  if (!checked.ok) {
    if (checked.kind === 'not_found') throw ApiError.notFound('Intake')
    if (checked.kind === 'object_missing') throw new ApiError(ErrorCode.SERVICE_UNAVAILABLE, 'The uploaded file is unavailable.')
    throw ApiError.conflict('The upload is expired, changed or not available for this case.')
  }
  const intake = checked.intake
  if (Number(intake.sizeBytes) <= 0 || Number(intake.sizeBytes) > MAX_CASE_SUBMISSION_BYTES
    || !(CASE_SUBMISSION_MIME_TYPES as readonly string[]).includes(intake.mimeType)) throw ApiError.conflict('Unsupported evidence intake.')
  if (checked.replay && (!intake.acceptedDocumentId || !intake.acceptedVersionId)) throw ApiError.conflict('The accepted evidence receipt is incomplete.')
  if (checked.replay) return withRLSContext({ organizationId: actor.organizationId }, async tx => {
    await requireDocumentCaseWriteIn(tx, actor, { kind: 'grievance', id: grievanceId }, intake.acceptedDocumentId ? [intake.acceptedDocumentId] : [])
    const target = await requireExistingCaseDocumentWriteIn(tx, actor, intake.acceptedDocumentId!, 'upload')
    if (target?.kind !== 'grievance' || target.id !== grievanceId) throw ApiError.conflict('The accepted evidence case link changed.')
    const rows = await tx.select({ documentId: documents.id, versionId: documentVersions.id })
      .from(documents).innerJoin(documentVersions, and(eq(documentVersions.documentId, documents.id), eq(documentVersions.organizationId, actor.organizationId)))
      .innerJoin(documentLinks, and(eq(documentLinks.documentId, documents.id), eq(documentLinks.organizationId, actor.organizationId)))
      .where(and(eq(documents.organizationId, actor.organizationId), eq(documents.id, intake.acceptedDocumentId!),
        eq(documents.uploadedBy, actor.userId), sql`${documents.deletedAt} IS NULL`, eq(documentVersions.uploadedBy, actor.userId),
        eq(documentVersions.id, intake.acceptedVersionId!), eq(documentVersions.storageKey, intake.storageKey), eq(documentVersions.contentHash, intake.contentHash),
        eq(documentLinks.linkedEntityType, 'grievance'), eq(documentLinks.linkedEntityId, grievanceId)))
    if (rows.length !== 1) throw ApiError.conflict('The accepted evidence source cannot be reconciled.')
    return FormalCaseDocumentReceipt.parse({ ...rows[0], grievanceId, replay: true })
  })
  const bytes = await deps.storage.read(intake.storageKey, Number(intake.sizeBytes))
  if (bytes.length !== Number(intake.sizeBytes) || hash(bytes) !== intake.contentHash) throw ApiError.conflict('The uploaded file changed.')
  const scan = await deps.scan(bytes)
  if (scan.status !== 'clean') throw new ApiError(scan.status === 'infected' ? ErrorCode.VALIDATION_ERROR : ErrorCode.SERVICE_UNAVAILABLE,
    scan.status === 'infected' ? 'The file was blocked by malware scanning.' : 'Malware scanning is unavailable; no document was accepted.')
  const documentId = randomUUID(), versionId = randomUUID(), now = new Date()
  return withRLSContext({ organizationId: actor.organizationId }, async tx => {
    await requireDocumentCaseWriteIn(tx, actor, { kind: 'grievance', id: grievanceId })
    const [current] = await tx.select().from(documentIntakes).where(and(eq(documentIntakes.id, input.intakeId),
      eq(documentIntakes.organizationId, actor.organizationId), eq(documentIntakes.principalUserId, actor.userId))).limit(1).for('update')
    if (!current || current.status !== 'open' || current.storageKey !== intake.storageKey || current.contentHash !== intake.contentHash
      || current.operation !== 'create_document' || current.targetDocumentId !== null
      || current.matterType !== FORMAL_CASE_DOCUMENT_MATTER || current.matterId !== grievanceId) throw ApiError.conflict('The upload changed before acceptance.')
    const metadata = { caseEvidence: { purpose: 'formal_case_evidence_v1', intakeId: current.id, versionId, grievanceId,
      contentHash: current.contentHash, sizeBytes: bytes.length, scan: { status: scan.status, engine: scan.engine, scannedAt: scan.scannedAt } } }
    await tx.insert(documents).values({ id: documentId, organizationId: actor.organizationId, title: input.title, name: input.title,
      filename: current.originalFilename, fileUrl: `/api/documents/${documentId}/download`, fileType: input.documentType,
      documentType: input.documentType, mimeType: current.mimeType, contentType: current.mimeType, fileSize: bytes.length, sizeBytes: bytes.length,
      blobContainer: process.env.AZURE_BLOB_CONTAINER ?? 'union-eyes', blobPath: current.storageKey, sha256: current.contentHash, checksum: current.contentHash,
      uploadedBy: actor.userId, uploadedAt: now, createdAt: now, updatedAt: now, privacyLabel: input.privacyLabel,
      containsPii: input.containsPii ?? false, containsMedicalSensitive: input.containsMedicalSensitive ?? false,
      containsLegalPrivilege: input.containsLegalPrivilege ?? false, memberPii: input.memberPii ?? false,
      medicalSensitive: input.medicalSensitive ?? false, disciplinarySensitive: input.disciplinarySensitive ?? false, metadata })
    await tx.insert(documentVersions).values({ id: versionId, organizationId: actor.organizationId, documentId,
      versionNo: 1, storageKey: current.storageKey, contentHash: current.contentHash, uploadedBy: actor.userId, uploadedAt: now, metadata })
    await tx.insert(documentLinks).values({ organizationId: actor.organizationId, documentId, linkedEntityType: 'grievance',
      linkedEntityId: grievanceId, linkedBy: actor.userId, linkedAt: now })
    await bindIntakeInTx(tx, { ...actor, intakeId: current.id, documentId, versionId })
    await tx.insert(grievanceEvents).values({ grievanceId, eventType: 'document_uploaded', actorUserId: actor.userId,
      notes: `Document uploaded: ${input.documentType}` })
    await persistAtomicAudit(tx, { ...actor, action: 'grievance.document_upload', resourceType: 'grievance_documents', resourceId: documentId,
      details: { grievanceId, versionId, intakeId: current.id, privacyLabel: input.privacyLabel, documentType: input.documentType, contentHash: current.contentHash } })
    return FormalCaseDocumentReceipt.parse({ documentId, versionId, grievanceId, replay: false })
  })
}
