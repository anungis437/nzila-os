/** Current authenticated access, exact admitted version bytes, server seal and mandatory audit settle together.
 * No archive bytes are returned until the caller's RLS transaction has committed its audit. */
import { createHash, randomUUID } from 'node:crypto'
import { ApiError, ErrorCode } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { decideCase, drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'
import { caseDocumentReadDecisionsIn } from '@/lib/documents/case-document-read'
import { loadTypedDocumentCaseTarget } from '@/lib/documents/case-document-target'
import { packetDocumentAdmissionIn } from './packet-document-admission-source'
import { blobIntakeStorage } from '@/lib/documents/intake-storage'
import { scanBufferWithClamAV } from '@/lib/security/clamav'
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source'
import { authorizePacketRecipientIn } from './packet-recipient'
import { packetDocumentsIn } from './packet-documents'
import { classifyDocument, DEFAULT_DOCUMENT_CLASS_POLICY } from '@/lib/authority/document-class'
import { verifyHandoffArchiveSource } from './handoff-archive-contract'
import { readPacketLifecycleIn } from './packet-lifecycle'
import { sealPacketDownloadEvidence } from './packet-lifecycle-seal'
import { buildHandoffArchive, HANDOFF_MAX_FILE_BYTES, HANDOFF_MAX_TOTAL_BYTES, type HandoffArchiveFile } from './handoff-archive-format'
import type { RepresentationActor } from './service'

type PacketRow = { id: string; grievance_id: string; recipient_user_id: string; assembled_by: string;
  handoff_record_id: string | null; packet_sha256: string; manifest: unknown; content: unknown }
const hash = (value: Buffer | string) => createHash('sha256').update(value).digest('hex')
const unavailable = () => new ApiError(ErrorCode.SERVICE_UNAVAILABLE, 'The handoff archive source could not be verified.')

export async function handoffArchiveIn(tx: RLSTx, actor: RepresentationActor, grievanceId: string, packetId: string) {
  const exec = drizzleExecutor(tx)
  const [row] = (await exec.query<PacketRow>(`SELECT id::text, grievance_id::text,recipient_user_id,assembled_by,
    handoff_record_id::text,packet_sha256,manifest,content FROM public.grievance_handoff_packets
    WHERE organization_id=$1::uuid AND grievance_id=$2::uuid AND id=$3::uuid`, [actor.organizationId, grievanceId, packetId])).rows
  if (!row || ![row.recipient_user_id, row.assembled_by].includes(actor.userId)) throw ApiError.notFound('Handoff packet')
  let source: ReturnType<typeof verifyHandoffArchiveSource>
  try { source = verifyHandoffArchiveSource(row) } catch { throw unavailable() }
  // Lock the complete current case census before any physical parent/fact read. A changed census must be retried,
  // never repaired with a late principal lock. These preliminary rows confer no authority.
  const census = async () => (await exec.query<{ id: string }>(`SELECT DISTINCT document_id::text id FROM public.document_links
    WHERE organization_id=$1::uuid AND linked_entity_id=$2::uuid AND linked_entity_type::text IN('case','grievance')`,
    [actor.organizationId, grievanceId])).rows.map(value => value.id)
  const delegators = async () => (await exec.query<{ id: string }>(`SELECT DISTINCT delegator_user_id id
    FROM public.ue_authority_delegations WHERE organization_id=$1::uuid AND delegate_user_id=ANY($2::text[])
    AND status='active' AND revoked_at IS NULL`, [actor.organizationId, [actor.userId, row.recipient_user_id]])).rows.map(value => value.id)
  const docIds = [...new Set([...(await census()), ...source.manifest.documents.included.map(value => value.documentId)])]
  const principals = [...new Set([row.recipient_user_id, ...(await delegators())])]
  const delegationId = (await exec.query<{ id: string | null }>("SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') id")).rows[0]?.id ?? null
  await lockAuthorityReadSet(exec, { principalUserId: actor.userId, organizationId: actor.organizationId,
    resourceIds: [grievanceId, packetId, ...docIds], relatedPrincipalIds: principals, delegationId })
  if ((await census()).some(value => !docIds.includes(value)) || (await delegators()).some(value => !principals.includes(value)))
    throw ApiError.conflict('The case authority changed. Reload before downloading the handoff archive.')
  if ((await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:read' })).effect !== 'allow')
    throw ApiError.notFound('Handoff packet')
  if (source.manifest.contentPolicy.mode === 'internal'
    && (await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:read_internal' })).effect !== 'allow')
    throw ApiError.forbidden('Internal case authority is required for this handoff archive.')
  const parent = await loadProcedureParentIn(tx, actor.organizationId, grievanceId, 'grievance')
  let recipient = actor.userId === row.recipient_user_id ? null
    : await authorizePacketRecipientIn(tx, actor, grievanceId, row.recipient_user_id)
  if (recipient && source.manifest.contentPolicy.mode === 'internal' && !recipient.permissions.canReadInternal)
    throw ApiError.forbidden('The named recipient no longer has internal case authority.')
  const decisions = await caseDocumentReadDecisionsIn(tx, actor, source.manifest.documents.included.map(value => value.documentId))
  let currentDocuments = recipient ? await packetDocumentsIn(tx, { organizationId: actor.organizationId,
    caseId: grievanceId, governedFormalMirror: parent.governedFormalMirror }) : []
  const assertDocumentRecipientAndDownload = async (document: typeof source.manifest.documents.included[number]) => {
    const downloadRestrictions = (await exec.query<{ user_id: string }>(`SELECT user_id FROM public.document_access_grants
      WHERE organization_id=$1::uuid AND document_id=$2::uuid AND user_id=ANY($3::text[])
      AND status='active' AND can_view=true AND can_download=false AND revoked_at IS NULL
      AND (expires_at IS NULL OR expires_at>clock_timestamp())`, [actor.organizationId, document.documentId,
      [actor.userId, row.recipient_user_id]])).rows
    if (downloadRestrictions.length) throw ApiError.forbidden('A document grant does not permit this download.')
    if (recipient) {
      // Re-evaluate current classification and grants as well as the assembler's own document decision.
      const current = currentDocuments.find(value => value.id === document.documentId)
      if (!current) throw unavailable()
      const cls = classifyDocument({ uploadedBy: current.ownSubmissionPrincipal, label: current.privacy_label,
        containsLegalPrivilege: current.contains_legal_privilege, thirdPartySensitive: current.third_party_sensitive },
        row.recipient_user_id, DEFAULT_DOCUMENT_CLASS_POLICY)
      const allowed = await recipient.mayReceiveDocument(cls, document.documentId)
      if (!allowed) throw ApiError.forbidden('A packet document is no longer authorized for its recipient.')
    }
  }
  const files: HandoffArchiveFile[] = []
  let total = 0
  for (const document of source.manifest.documents.included) {
    // An assembler's export permission never substitutes for their own permission to see the actual document bytes.
    if (decisions.get(document.documentId)?.effect !== 'allow') throw ApiError.forbidden('A packet document is no longer accessible.')
    const target = await loadTypedDocumentCaseTarget(exec, actor.organizationId, document.documentId)
    if (!target || target.id !== grievanceId || target.kind === 'claim' && !parent.governedFormalMirror) throw unavailable()
    const versions = (await exec.query<{ storage_key: string; content_hash: string; version_no: number;
      import_batch_id: string | null }>(`SELECT v.storage_key,v.content_hash,v.version_no,d.import_batch_id::text
      FROM public.documents d JOIN public.document_versions v ON v.organization_id=d.organization_id AND v.document_id=d.id
      WHERE d.organization_id=$1::uuid AND d.id=$2::uuid AND v.id=$3::uuid
        AND d.status='active' AND d.deleted_at IS NULL`, [actor.organizationId, document.documentId, document.versionId])).rows
    if (versions.length !== 1) throw unavailable()
    const version = versions[0]
    if (version.content_hash !== document.contentSha256 || version.version_no !== document.versionNo
      || hash(version.storage_key) !== document.storageKeySha256) throw unavailable()
    const admitted = await packetDocumentAdmissionIn(tx, {
      organizationId: actor.organizationId, caseId: grievanceId, typedCaseKind: target.kind,
      documentId: document.documentId, importBatchId: version.import_batch_id,
      version: {id: document.versionId, versionNo: version.version_no, storageKey: version.storage_key, contentHash: version.content_hash},
    })
    if (!admitted || admitted.admission !== document.admission) throw unavailable()
    await assertDocumentRecipientAndDownload(document)
    const size = admitted.intake.sizeBytes
    total += size
    if (!Number.isSafeInteger(size) || size <= 0 || size > HANDOFF_MAX_FILE_BYTES || total > HANDOFF_MAX_TOTAL_BYTES) throw unavailable()
    let bytes: Buffer
    try {
      bytes = await blobIntakeStorage.read(version.storage_key, size)
      if (bytes.length !== size || hash(bytes) !== document.contentSha256) throw unavailable()
      const scan = await scanBufferWithClamAV(bytes)
      if (scan.status !== 'clean' || scan.engine !== 'clamav') throw unavailable()
    } catch { throw unavailable() }
    files.push({ documentId: document.documentId, versionId: document.versionId, versionNo: document.versionNo,
      contentSha256: document.contentSha256, mimeType: admitted.intake.mimeType, bytes })
  }
  const lifecycle = row.handoff_record_id ? await readPacketLifecycleIn(tx, actor, grievanceId, packetId) : null
  const attestation = lifecycle?.records.find(value => value.kind === 'packet_executive_attestation')
  const receipt = lifecycle?.records.find(value => value.kind === 'packet_recipient_receipt')
  const archive = await buildHandoffArchive({ organizationId: actor.organizationId, grievanceId, packetId,
    sourcePacketSha256: row.packet_sha256, recipientUserId: row.recipient_user_id, exportedBy: actor.userId,
    contentMode: source.manifest.contentPolicy.mode, handoffRecordId: row.handoff_record_id, content: source.content,
    ...(attestation ? { lifecycle: { sourceManifest: source.manifest, attestation: { recordId: attestation.recordId, value: attestation.value },
      ...(receipt ? { receipt: { recordId: receipt.recordId, value: receipt.value } } : {}) } } : {}) }, files)
  const downloadNonce = attestation ? randomUUID() : null
  await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId,
    action: 'grievance_handoff_packet.download', resourceType: 'grievance_handoff_packets', resourceId: packetId,
    details: { grievanceId, recipientUserId: row.recipient_user_id, sourcePacketSha256: row.packet_sha256,
      archiveSha256: archive.sha256, seal: archive.seal, includedDocuments: archive.files.length,
      sizeBytes: archive.bytes.length, contentMode: source.manifest.contentPolicy.mode, delivery: 'not_asserted',
      ...(attestation ? { attestationRecordId: attestation.recordId, attestationSeal: attestation.value.seal,
        sourceSha256: attestation.value.sourceSha256, downloadNonce } : {}) } })
  if (attestation) {
    // The same transaction identifies the actual producer audit, then seals a bounded receipt witness.
    // Generic audit text cannot manufacture this MAC; no case content or withheld manifest is copied here.
    const audits = (await exec.query<{ id: string }>(`SELECT id::text FROM public.audit_logs
      WHERE organization_id=$1::uuid AND user_id=$2 AND resource_id::text=$3 AND action='grievance_handoff_packet.download'
      AND details->>'downloadNonce'=$4 AND public.ue_case_domain_row_current(xmin)`,
    [actor.organizationId, actor.userId, packetId, downloadNonce])).rows
    if (audits.length !== 1) throw unavailable()
    const verifiedAt = (await exec.query<{ at: string }>("SELECT date_trunc('milliseconds',clock_timestamp())::text at")).rows[0].at
    const evidence = sealPacketDownloadEvidence({ purpose: 'ue-packet-download-evidence/1', organizationId: actor.organizationId,
      caseKind: 'grievance', caseId: grievanceId, packetId, packetSha256: row.packet_sha256,
      recipientUserId: row.recipient_user_id, handoffRecordId: row.handoff_record_id!, attestationRecordId: attestation.recordId,
      attestationSeal: attestation.value.seal, sourceSha256: attestation.value.sourceSha256, downloadedBy: actor.userId,
      downloadAuditId: audits[0].id, downloadNonce: downloadNonce!, archiveSha256: archive.sha256, verifiedAt: new Date(verifiedAt).toISOString() })
    await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId,
      action: 'grievance_handoff_packet.download_proof', resourceType: 'grievance_handoff_packets', resourceId: packetId,
      details: { packetId, packetSha256: row.packet_sha256, recipientUserId: row.recipient_user_id,
        downloadAuditId: evidence.downloadAuditId, evidence, delivery: 'not_asserted' } })
  }
  // Advisory locks serialize revocation, but the clock keeps moving during storage/scanning/ZIP/audit I/O.
  // A failed final check rolls this audit back and returns no bytes, including if audit settlement itself waited.
  if ((await census()).some(value => !docIds.includes(value)) || (await delegators()).some(value => !principals.includes(value)))
    throw ApiError.conflict('The case authority changed before archive settlement.')
  if ((await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:read' })).effect !== 'allow')
    throw ApiError.notFound('Handoff packet')
  if (source.manifest.contentPolicy.mode === 'internal'
    && (await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:read_internal' })).effect !== 'allow')
    throw ApiError.forbidden('Internal case authority expired before archive settlement.')
  if (recipient) {
    recipient = await authorizePacketRecipientIn(tx, actor, grievanceId, row.recipient_user_id)
    if (source.manifest.contentPolicy.mode === 'internal' && !recipient.permissions.canReadInternal)
      throw ApiError.forbidden('Recipient authority expired before archive settlement.')
    currentDocuments = await packetDocumentsIn(tx, { organizationId: actor.organizationId,
      caseId: grievanceId, governedFormalMirror: parent.governedFormalMirror })
  }
  const finalDecisions = await caseDocumentReadDecisionsIn(tx, actor, source.manifest.documents.included.map(value => value.documentId))
  for (const document of source.manifest.documents.included) {
    if (finalDecisions.get(document.documentId)?.effect !== 'allow')
      throw ApiError.forbidden('Document authority expired before archive settlement.')
    await assertDocumentRecipientAndDownload(document)
  }
  return archive
}

export function downloadHandoffArchive(actor: RepresentationActor, grievanceId: string, packetId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, tx => handoffArchiveIn(tx, actor, grievanceId, packetId))
}

/** Recipient discovery reveals only their own opaque packet references, never withheld classes or internal manifests. */
export function receivedHandoffArchives(actor: RepresentationActor, grievanceId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async tx => {
    const exec = drizzleExecutor(tx)
    const delegationId = (await exec.query<{ id: string | null }>("SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') id")).rows[0]?.id ?? null
    await lockAuthorityReadSet(exec, { principalUserId: actor.userId, organizationId: actor.organizationId,
      resourceIds: [grievanceId], delegationId })
    if ((await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:read' })).effect !== 'allow') throw ApiError.notFound('Grievance')
    const internal = (await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:read_internal' })).effect === 'allow'
    const packets = (await exec.query<{ id: string; packet_sha256: string; assembled_at: string; content_mode: string }>(`SELECT
      id::text, packet_sha256, assembled_at::text, manifest->'contentPolicy'->>'mode' content_mode
      FROM public.grievance_handoff_packets WHERE organization_id=$1::uuid AND grievance_id=$2::uuid
      AND recipient_user_id=$3 AND manifest->>'version'='ue-handoff-packet/2'
      AND (manifest->'contentPolicy'->>'mode'='limited' OR $4::boolean AND manifest->'contentPolicy'->>'mode'='internal')
      ORDER BY assembled_at DESC,id DESC LIMIT 100`, [actor.organizationId, grievanceId, actor.userId, internal])).rows
    return { organizationId: actor.organizationId, grievanceId, recipientUserId: actor.userId, packets }
  })
}
