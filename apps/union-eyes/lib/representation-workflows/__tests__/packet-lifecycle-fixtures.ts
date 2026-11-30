/** Controlled wire fixture only; signatures here establish contract shape, not actor authority. */
import { randomUUID } from 'node:crypto'
import { sealPacketAttestation, sealPacketReceipt, sealPacketDownloadEvidence } from '../packet-lifecycle-seal'
import type { PacketLifecycleView } from '../packet-lifecycle-contract'
export const packetScope = { organizationId: '11111111-1111-4111-8111-111111111111', caseId: 'aaaaaaaa-0000-4000-8000-000000000001',
  packetId: 'bbbbbbbb-0000-4000-8000-000000000001' }
export const packetSignatureId = 'cccccccc-0000-4000-8000-000000000001'
export const packetHash = 'a'.repeat(64)
const key = 'controlled-packet-contract-fixture-key-32'
export function packetLifecycleView(): PacketLifecycleView {
  return { ...packetScope, packetSha256: packetHash, records: [], permissions: { canSign: true, canAcknowledge: false },
    delivery: 'not_asserted', authorityModel: 'canonical_case_recipient' }
}
export function recordPacketAttestation(view: PacketLifecycleView, operationId: string = randomUUID(), signedBy = 'executive') {
  const value = sealPacketAttestation({ purpose: 'ue-packet-executive-attestation/1', ...packetScope,
    caseKind: 'grievance', packetSha256: packetHash, recipientUserId: 'recipient', handoffRecordId: randomUUID(), operationId,
    sourceSha256: 'b'.repeat(64), signedBy, executiveOffice: 'president', signedAt: '2026-11-30T06:00:00.000Z',
    signatureId: packetSignatureId, imageHash: 'c'.repeat(64), displayName: 'Synthetic Executive', displayTitle: null }, key)
  const record = { recordId: randomUUID(), kind: 'packet_executive_attestation' as const, value }
  view.records.push(record); return record
}
export function recordPacketReceipt(view: PacketLifecycleView, operationId: string = randomUUID()) {
  const signed = view.records.find(r => r.kind === 'packet_executive_attestation')
  if (!signed) throw new Error('Fixture needs executive attestation')
  const downloadEvidence = sealPacketDownloadEvidence({ purpose: 'ue-packet-download-evidence/1', ...packetScope, caseKind: 'grievance',
    packetSha256: packetHash, recipientUserId: 'recipient', handoffRecordId: signed.value.handoffRecordId,
    attestationRecordId: signed.recordId, attestationSeal: signed.value.seal, sourceSha256: signed.value.sourceSha256,
    downloadedBy: 'recipient', downloadAuditId: randomUUID(), downloadNonce: randomUUID(), archiveSha256: 'd'.repeat(64),
    verifiedAt: '2026-11-30T06:04:00.000Z' }, key)
  const value = sealPacketReceipt({ purpose: 'ue-packet-recipient-receipt/1', ...packetScope, caseKind: 'grievance',
    packetSha256: packetHash, recipientUserId: 'recipient', handoffRecordId: signed.value.handoffRecordId, operationId,
    attestationRecordId: signed.recordId, attestationSeal: signed.value.seal, receivedBy: 'recipient', receivedAt: '2026-11-30T06:05:00.000Z',
    downloadAuditId: downloadEvidence.downloadAuditId, archiveSha256: downloadEvidence.archiveSha256, downloadEvidence }, key)
  const record = { recordId: randomUUID(), kind: 'packet_recipient_receipt' as const, value }
  view.records.push(record); return record
}
export const packetEnvelope = (value: unknown) => new Response(JSON.stringify({ success: true, data: { data: value } }),
  { status: 200, headers: { 'Content-Type': 'application/json' } })
