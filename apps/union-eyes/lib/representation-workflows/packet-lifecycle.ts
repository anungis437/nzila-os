/** Exact immutable packet approval/receipt. This never grants case access or asserts provider delivery. */
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { decideCase, drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { liveMembershipRoleIn } from '@/lib/authority/store/live-membership-role'
import { caseDocumentReadDecisionsIn } from '@/lib/documents/case-document-read'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source'
import { EXECUTIVE_OFFICES, type RepresentationActor } from './service'
import { buildHandoffPacketIn } from './handoff-packet'
import { verifyHandoffArchiveSource,verifyHandoffPacketIntegrityProjection } from './handoff-archive-contract'
import { packetSourceFingerprint as sourceDigest } from './packet-lifecycle-source'
import { PacketAttestationCommandSchema, PacketReceiptCommandSchema, type PacketAttestationCommand, type PacketReceiptCommand, type PacketAttestation } from './packet-lifecycle-contract'
import { sealPacketAttestation, sealPacketReceipt, verifiedPacketAttestation, verifiedPacketReceipt,
  verifiedPacketDownloadEvidence, packetLifecycleKey } from './packet-lifecycle-seal'

interface PacketRow {
  id: string; grievance_id: string; recipient_user_id: string; assembled_by: string;
  handoff_record_id: string | null; packet_sha256: string; manifest: unknown; source_sha256:string;
}
interface RecordRow { id: string; record_kind: string; parent_record_id: string | null; recorded_by: string; payload: unknown }
const kinds = ['packet_executive_attestation', 'packet_recipient_receipt'] as const
const unavailable = () => ApiError.conflict('This packet needs a verified current source. Reload and assemble a fresh packet.')

async function packetContextIn(tx: RLSTx, actor: RepresentationActor, caseId: string, packetId: string) {
  const exec = drizzleExecutor(tx)
  // Scoped census grants no access. Full principal/resource set precedes all physical-parent reads.
  const stored = (await exec.query<Omit<PacketRow,'source_sha256'>&{content_proof:unknown}>(`SELECT source.*
    FROM jsonb_to_record(public.ue_handoff_packet_lifecycle_integrity_v1($1::uuid,$2::uuid,$3::uuid))
    AS source(id text,grievance_id text,recipient_user_id text,assembled_by text,handoff_record_id text,packet_sha256 text,manifest jsonb,content_proof jsonb)
    WHERE source.id IS NOT NULL`,[actor.organizationId,caseId,packetId])).rows[0]
  if (!stored) throw ApiError.notFound('Handoff packet')
  const source=verifyHandoffPacketIntegrityProjection(stored)
  const row:PacketRow={...stored,source_sha256:source.sourceSha256}
  const census = async () => (await exec.query<{ id: string }>(`SELECT DISTINCT document_id::text id FROM public.document_links
    WHERE organization_id=$1::uuid AND linked_entity_id=$2::uuid AND linked_entity_type::text IN('case','grievance')`,
  [actor.organizationId, caseId])).rows.map(x => x.id)
  const delegators = async () => (await exec.query<{ id: string }>(`SELECT DISTINCT delegator_user_id id FROM public.ue_authority_delegations
    WHERE organization_id=$1::uuid AND delegate_user_id=ANY($2::text[]) AND status='active' AND revoked_at IS NULL`,
  [actor.organizationId, [actor.userId, row.recipient_user_id]])).rows.map(x => x.id)
  const docs = [...new Set([...(await census()), ...source.manifest.documents.included.map(x => x.documentId)])]
  const people = [...new Set([row.recipient_user_id, ...(await delegators())])]
  const delegation = (await exec.query<{ id: string | null }>("SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') id")).rows[0]?.id
  await lockAuthorityReadSet(exec, { principalUserId: actor.userId, organizationId: actor.organizationId,
    resourceIds: [caseId, packetId, ...docs], relatedPrincipalIds: people, delegationId: delegation })
  if ((await census()).some(x => !docs.includes(x)) || (await delegators()).some(x => !people.includes(x)))
    throw unavailable()
  if ((await decideCase(tx, { ...actor, caseId, action: 'case:read_internal' })).effect !== 'allow')
    throw ApiError.notFound('Handoff packet')
  await loadProcedureParentIn(tx, actor.organizationId, caseId, 'grievance')
  if (!row.handoff_record_id || source.manifest.contentPolicy.purpose !== 'final_level_handoff'
    || source.manifest.contentPolicy.mode !== 'internal') throw ApiError.conflict('Only an internal final-level handoff packet can be signed or acknowledged.')
  return { row, source, exec }
}
async function lifecycleRecordsIn(tx: RLSTx, org: string, caseId: string, packetId: string) {
  return (await drizzleExecutor(tx).query<RecordRow>(`SELECT id::text,record_kind,parent_record_id::text,recorded_by,payload
    FROM public.grievance_representation_records WHERE organization_id=$1::uuid AND grievance_id=$2::uuid
    AND case_kind='grievance' AND record_kind=ANY($3::text[]) AND payload->>'packetId'=$4 ORDER BY recorded_at,id`,
  [org, caseId, kinds, packetId])).rows
}
async function assertOperationScopeIn(tx: RLSTx, actor: RepresentationActor, caseId: string, packetId: string, operationId: string, kind: typeof kinds[number]) {
  const rows = (await drizzleExecutor(tx).query<{ packet_id: string; case_id: string; record_kind: string }>(`SELECT
    payload->>'packetId' packet_id,grievance_id::text case_id,record_kind FROM public.grievance_representation_records
    WHERE organization_id=$1::uuid AND recorded_by=$2 AND record_kind=ANY($3::text[]) AND payload->>'operationId'=$4`,
  [actor.organizationId, actor.userId, kinds, operationId])).rows
  if (rows.some(row => row.packet_id !== packetId || row.case_id !== caseId || row.record_kind !== kind))
    throw ApiError.conflict('This operation belongs to another recorded packet action. Review its original result.')
}
const signedBinding = (value: ReturnType<typeof verifiedPacketAttestation>, row: PacketRow, org: string) => {
  if (value.organizationId !== org || value.caseId !== row.grievance_id || value.packetId !== row.id
    || value.packetSha256 !== row.packet_sha256 || value.recipientUserId !== row.recipient_user_id
    || value.handoffRecordId !== row.handoff_record_id || value.sourceSha256 !== row.source_sha256) throw unavailable()
}
async function nowIn(tx: RLSTx) {
  const row = (await drizzleExecutor(tx).query<{ at: string }>("SELECT date_trunc('milliseconds',clock_timestamp())::text at")).rows[0]
  return new Date(row.at).toISOString()
}
async function appendIn<T extends ReturnType<typeof verifiedPacketAttestation> | ReturnType<typeof verifiedPacketReceipt>>(
  tx: RLSTx, actor: RepresentationActor, caseId: string, kind: typeof kinds[number], parentId: string, office: string | null, value: T) {
  const recordId = randomUUID(), at = 'signedAt' in value ? value.signedAt : value.receivedAt
  await tx.execute(sql`INSERT INTO public.grievance_representation_records
    (id,organization_id,grievance_id,case_kind,record_kind,parent_record_id,actor_office,payload,recorded_by,recorded_at)
    VALUES(${recordId}::uuid,${actor.organizationId}::uuid,${caseId}::uuid,'grievance',${kind},${parentId}::uuid,
      ${office},${JSON.stringify(value)}::jsonb,${actor.userId},${at}::timestamptz)`)
  await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId,
    action: `grievance_handoff_packet.${kind}`, resourceType: 'grievance_representation_records', resourceId: recordId,
    details: { operationId: value.operationId, packetId: value.packetId, packetSha256: value.packetSha256,
      recipientUserId: value.recipientUserId, seal: value.seal } })
  return { recordId, replay: false, value }
}
async function verifiedDownloadIn(tx: RLSTx, actor: RepresentationActor, packet: PacketRow, attestationId: string, signed: PacketAttestation) {
  const key = packetLifecycleKey()
  const rows = (await drizzleExecutor(tx).query<{ id: string; archive_sha256: string; nonce: string; evidence: unknown }>(`SELECT
    d.id::text,d.details->>'archiveSha256' archive_sha256,d.details->>'downloadNonce' nonce,p.details->'evidence' evidence
    FROM public.audit_logs d JOIN public.audit_logs p ON p.organization_id=d.organization_id AND p.user_id=d.user_id
      AND p.resource_id::text=d.resource_id::text AND p.action='grievance_handoff_packet.download_proof'
      AND p.resource_type='grievance_handoff_packets' AND p.details->>'downloadAuditId'=d.id::text
    WHERE d.organization_id=$1::uuid AND d.user_id=$2 AND d.resource_id::text=$3 AND d.action='grievance_handoff_packet.download'
      AND d.resource_type='grievance_handoff_packets' AND d.details->>'sourcePacketSha256'=$4
      AND d.details->>'attestationRecordId'=$5 AND d.details->>'attestationSeal'=$6
      AND d.details->>'recipientUserId'=$2 AND d.details->>'sourceSha256'=$7
      AND coalesce(d.details->>'outcome','success')='success' AND coalesce(p.details->>'outcome','success')='success'
    ORDER BY d.created_at DESC,d.id DESC,p.created_at DESC,p.id DESC LIMIT 100`,
  [actor.organizationId, actor.userId, packet.id, packet.packet_sha256, attestationId, signed.seal, signed.sourceSha256])).rows
  for (const row of rows) {
    try {
      const evidence = verifiedPacketDownloadEvidence(row.evidence, key)
      if (evidence.organizationId === actor.organizationId && evidence.caseId === packet.grievance_id && evidence.packetId === packet.id
        && evidence.packetSha256 === packet.packet_sha256 && evidence.recipientUserId === packet.recipient_user_id
        && evidence.downloadedBy === actor.userId && evidence.downloadedBy === evidence.recipientUserId
        && evidence.handoffRecordId === packet.handoff_record_id && evidence.attestationRecordId === attestationId
        && evidence.attestationSeal === signed.seal && evidence.sourceSha256 === signed.sourceSha256
        && evidence.downloadAuditId === row.id && evidence.archiveSha256 === row.archive_sha256 && evidence.downloadNonce === row.nonce)
        return evidence
    } catch { /* An untrusted generic audit row is not a server archive witness. SQL/config failures are outside this catch. */ }
  }
  return null
}

export async function attestPacketIn(tx: RLSTx, actor: RepresentationActor, caseId: string, packetId: string, input: PacketAttestationCommand) {
  const command = PacketAttestationCommandSchema.parse(input), { row, source, exec } = await packetContextIn(tx, actor, caseId, packetId)
  await assertOperationScopeIn(tx, actor, caseId, packetId, command.operationId, 'packet_executive_attestation')
  if (command.packetSha256 !== row.packet_sha256) throw unavailable()
  const existing = await lifecycleRecordsIn(tx, actor.organizationId, caseId, packetId)
  const prior = existing.find(x => x.record_kind === 'packet_executive_attestation')
  if (prior) {
    const value = verifiedPacketAttestation(prior.payload); signedBinding(value, row, actor.organizationId)
    if (value.operationId !== command.operationId || value.signedBy !== actor.userId || value.signatureId !== command.signatureId)
      throw ApiError.conflict('This exact packet already has an executive attestation. Review its recorded sign-off.')
    return { recordId: prior.id, replay: true, value }
  }
  if (actor.userId === row.recipient_user_id) throw ApiError.forbidden('The recipient cannot sign their own handoff for receipt.')
  if ((await decideCase(tx, { ...actor, caseId, action: 'case:transition' })).effect !== 'allow'
    || (await decideCase(tx, { ...actor, caseId, action: 'case:export_sealed_evidence' })).effect !== 'allow')
    throw ApiError.forbidden('Current case handoff authority is required.')
  const office = await liveMembershipRoleIn(tx, actor.organizationId, actor.userId)
  if (!office || !(EXECUTIVE_OFFICES as readonly string[]).includes(office)) throw ApiError.forbidden('A current executive office holder must sign.')
  const current = await buildHandoffPacketIn(tx, actor, caseId,
    { recipientUserId: row.recipient_user_id, handoffRecordId: row.handoff_record_id }, row.id)
  const sourceSha256 = source.sourceSha256
  if (sourceSha256 !== sourceDigest(verifyHandoffArchiveSource({ ...row, manifest: current.manifest,
    content: current.content, assembled_by: actor.userId, packet_sha256: current.manifest.packetSha256 }))) throw unavailable()
  const decisions = await caseDocumentReadDecisionsIn(tx, actor, source.manifest.documents.included.map(x => x.documentId))
  if (source.manifest.documents.included.some(x => decisions.get(x.documentId)?.effect !== 'allow'))
    throw ApiError.forbidden('Signing cannot grant access to an included document.')
  const profile = (await exec.query<{ image_hash: string; display_name: string; display_title: string | null }>(`SELECT image_hash,display_name,display_title
    FROM public.user_signatures WHERE organization_id=$1::uuid AND user_id=$2 AND id=$3::uuid AND is_active=true FOR SHARE`,
  [actor.organizationId, actor.userId, command.signatureId])).rows[0]
  if (!profile) throw ApiError.forbidden('Choose your own active saved signature.')
  const value = sealPacketAttestation({ purpose: 'ue-packet-executive-attestation/1', organizationId: actor.organizationId,
    caseKind: 'grievance', caseId, packetId, packetSha256: row.packet_sha256, recipientUserId: row.recipient_user_id,
    handoffRecordId: row.handoff_record_id!, operationId: command.operationId, sourceSha256,
    signedBy: actor.userId, executiveOffice: office, signedAt: await nowIn(tx), signatureId: command.signatureId,
    imageHash: profile.image_hash, displayName: profile.display_name, displayTitle: profile.display_title })
  const result = await appendIn(tx, actor, caseId, 'packet_executive_attestation', row.handoff_record_id!, office, value)
  // Source locks serialize writers, but expiry continues while mandatory audit may wait.
  const finalCurrent = await buildHandoffPacketIn(tx, actor, caseId,
    { recipientUserId: row.recipient_user_id, handoffRecordId: row.handoff_record_id }, row.id)
  const finalDecisions = await caseDocumentReadDecisionsIn(tx, actor, source.manifest.documents.included.map(x => x.documentId))
  if ((await liveMembershipRoleIn(tx, actor.organizationId, actor.userId)) !== office
    || (await decideCase(tx, { ...actor, caseId, action: 'case:transition' })).effect !== 'allow'
    || sourceSha256 !== sourceDigest(verifyHandoffArchiveSource({ ...row, manifest: finalCurrent.manifest,
      content: finalCurrent.content, assembled_by: actor.userId, packet_sha256: finalCurrent.manifest.packetSha256 }))
    || source.manifest.documents.included.some(x => finalDecisions.get(x.documentId)?.effect !== 'allow'))
    throw unavailable()
  return result
}

export async function acknowledgePacketIn(tx: RLSTx, actor: RepresentationActor, caseId: string, packetId: string, input: PacketReceiptCommand) {
  const command = PacketReceiptCommandSchema.parse(input), { row, source, exec } = await packetContextIn(tx, actor, caseId, packetId)
  await assertOperationScopeIn(tx, actor, caseId, packetId, command.operationId, 'packet_recipient_receipt')
  if (actor.userId !== row.recipient_user_id) throw ApiError.forbidden('Only this packet’s named recipient may acknowledge it.')
  if (command.packetSha256 !== row.packet_sha256) throw unavailable()
  const records = await lifecycleRecordsIn(tx, actor.organizationId, caseId, packetId)
  const attestation = records.find(x => x.id === command.attestationRecordId && x.record_kind === 'packet_executive_attestation')
  if (!attestation) throw ApiError.notFound('Packet executive attestation')
  const signed = verifiedPacketAttestation(attestation.payload); signedBinding(signed, row, actor.organizationId)
  const prior = records.find(x => x.record_kind === 'packet_recipient_receipt')
  if (prior) {
    const value = verifiedPacketReceipt(prior.payload)
    if (value.operationId !== command.operationId || value.receivedBy !== actor.userId
      || value.attestationRecordId !== attestation.id || value.attestationSeal !== signed.seal) throw ApiError.conflict('This packet already has a recorded recipient acknowledgement.')
    return { recordId: prior.id, replay: true, value }
  }
  const currentReceiptAuthority = async (downloadId: string | null = null) => (await exec.query<{ allowed: boolean }>(
    'SELECT public.ue_packet_receipt_authorized($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text,$6::uuid) allowed',
    [actor.organizationId, caseId, packetId, attestation.id, row.packet_sha256, downloadId],
  )).rows[0]?.allowed === true
  if (!await currentReceiptAuthority()) throw ApiError.forbidden('Current named-recipient case and download authority is required.')
  const permittedClasses = async () => {
    const decisions = await caseDocumentReadDecisionsIn(tx, actor, source.manifest.documents.included.map(x => x.documentId))
    return source.manifest.documents.included.every(x => decisions.get(x.documentId)?.effect === 'allow')
  }
  if (!await permittedClasses()) throw ApiError.forbidden('Current packet document authority is required.')
  const download = await verifiedDownloadIn(tx, actor, row, attestation.id, signed)
  if (!download) throw ApiError.forbidden('A server-verified archive containing this exact attestation is required before acknowledgement.')
  const value = sealPacketReceipt({ purpose: 'ue-packet-recipient-receipt/1', organizationId: actor.organizationId,
    caseKind: 'grievance', caseId, packetId, packetSha256: row.packet_sha256, recipientUserId: row.recipient_user_id,
    handoffRecordId: row.handoff_record_id!, operationId: command.operationId, attestationRecordId: attestation.id,
    attestationSeal: signed.seal, receivedBy: actor.userId, receivedAt: await nowIn(tx), downloadAuditId: download.downloadAuditId,
    archiveSha256: download.archiveSha256, downloadEvidence: download })
  const result = await appendIn(tx, actor, caseId, 'packet_recipient_receipt', attestation.id, null, value)
  if (!await currentReceiptAuthority(value.downloadAuditId)
    || (await decideCase(tx, { ...actor, caseId, action: 'case:read_internal' })).effect !== 'allow'
    || !await permittedClasses())
    throw ApiError.forbidden('Recipient authority expired before acknowledgement settlement.')
  return result
}

async function mutationResult<T>(work: Promise<T>) {
  try { return await work } catch (error) {
    let cause: unknown = error
    for (let i = 0; i < 8 && cause && typeof cause === 'object'; i++) {
      const failure = cause as { code?: string; constraint?: string; constraint_name?: string; cause?: unknown }
      if (failure.code === '23505' && ['ue_packet_lifecycle_operation', 'ue_packet_attestation_once', 'ue_packet_receipt_once']
        .includes(failure.constraint ?? failure.constraint_name ?? ''))
        throw ApiError.conflict('This exact packet action was recorded concurrently. Reload its status before retrying.')
      cause = failure.cause
    }
    throw error
  }
}
export function attestPacket(actor: RepresentationActor, caseId: string, packetId: string, input: PacketAttestationCommand) {
  return mutationResult(withRLSContext({ organizationId: actor.organizationId }, tx => attestPacketIn(tx, actor, caseId, packetId, input)))
}
export function acknowledgePacket(actor: RepresentationActor, caseId: string, packetId: string, input: PacketReceiptCommand) {
  return mutationResult(withRLSContext({ organizationId: actor.organizationId }, tx => acknowledgePacketIn(tx, actor, caseId, packetId, input)))
}
export function readPacketLifecycle(actor: RepresentationActor, caseId: string, packetId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, tx => readPacketLifecycleIn(tx, actor, caseId, packetId))
}
/** Reuses the original authenticated transaction; archive callers prelock the complete set including packetId. */
export async function readPacketLifecycleIn(tx: RLSTx, actor: RepresentationActor, caseId: string, packetId: string) {
    const { row } = await packetContextIn(tx, actor, caseId, packetId)
    const rows = await lifecycleRecordsIn(tx, actor.organizationId, caseId, packetId)
    const records = rows.map(r => {
      if (r.record_kind === 'packet_executive_attestation') {
        const value = verifiedPacketAttestation(r.payload); signedBinding(value, row, actor.organizationId)
        if (value.signedBy !== r.recorded_by || r.parent_record_id !== row.handoff_record_id) throw unavailable()
        return { recordId: r.id, kind: 'packet_executive_attestation' as const, value }
      }
      const value = verifiedPacketReceipt(r.payload)
      const signedRecord = rows.find(x => x.id === value.attestationRecordId && x.record_kind === 'packet_executive_attestation')
      if (!signedRecord || value.receivedBy !== r.recorded_by || value.receivedBy !== row.recipient_user_id
        || value.packetId !== row.id || value.packetSha256 !== row.packet_sha256 || value.organizationId !== actor.organizationId
        || value.caseId !== caseId || value.recipientUserId !== row.recipient_user_id || value.handoffRecordId !== row.handoff_record_id
        || value.attestationSeal !== verifiedPacketAttestation(signedRecord.payload).seal
        || value.downloadEvidence.sourceSha256 !== verifiedPacketAttestation(signedRecord.payload).sourceSha256
        || r.parent_record_id !== signedRecord.id) throw unavailable()
      return { recordId: r.id, kind: 'packet_recipient_receipt' as const, value }
    })
    const office = await liveMembershipRoleIn(tx, actor.organizationId, actor.userId)
    const canSign = !!office && (EXECUTIVE_OFFICES as readonly string[]).includes(office) && actor.userId !== row.recipient_user_id
      && (await decideCase(tx, { ...actor, caseId, action: 'case:transition' })).effect === 'allow'
      && (await decideCase(tx, { ...actor, caseId, action: 'case:export_sealed_evidence' })).effect === 'allow'
    const signedRecord = records.find(r => r.kind === 'packet_executive_attestation')
    let canAcknowledge = actor.userId === row.recipient_user_id && !!signedRecord &&
      (await drizzleExecutor(tx).query<{ allowed: boolean }>('SELECT public.ue_packet_receipt_authorized($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::text) allowed',
        [actor.organizationId, caseId, packetId, signedRecord.recordId, row.packet_sha256])).rows[0]?.allowed === true
    if (canAcknowledge && signedRecord) canAcknowledge = !!await verifiedDownloadIn(tx, actor, row, signedRecord.recordId, signedRecord.value)
    return { organizationId: actor.organizationId, caseId, packetId, packetSha256: row.packet_sha256, records,
      permissions: { canSign, canAcknowledge },
      delivery: 'not_asserted' as const, authorityModel: 'canonical_case_recipient' as const }
}
