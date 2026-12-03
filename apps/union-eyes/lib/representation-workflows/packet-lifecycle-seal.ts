/** Server integrity binds an authenticated app attestation; it does not claim a certificate or external delivery. */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { canonicalPythonJson } from '@/lib/audit/canonical-audit-chain'
import { PacketAttestationSchema, PacketReceiptSchema, PacketDownloadEvidenceSchema,
  type PacketAttestation, type PacketReceipt, type PacketDownloadEvidence } from './packet-lifecycle-contract'

export function packetLifecycleKey() {
  const key = process.env.EVIDENCE_SEAL_KEY
  if (!key || Buffer.byteLength(key, 'utf8') < 32) throw new Error('Packet attestation signing is not configured')
  return key
}
type Unsigned<T> = Omit<T, 'seal'>
function seal<T extends { purpose: string }>(value: T, key: string) {
  return createHmac('sha256', key).update(value.purpose + '\n' + canonicalPythonJson(value)).digest('hex')
}
export function sealPacketAttestation(value: Unsigned<PacketAttestation>, key = packetLifecycleKey()): PacketAttestation {
  return PacketAttestationSchema.parse({ ...value, seal: seal(value, key) })
}
export function sealPacketReceipt(value: Unsigned<PacketReceipt>, key = packetLifecycleKey()): PacketReceipt {
  receiptDownloadBinding(value, key)
  return PacketReceiptSchema.parse({ ...value, seal: seal(value, key) })
}
/** Only the real server archive constructor calls this producer, after verifying its ZIP and attestation. */
export function sealPacketDownloadEvidence(value: Unsigned<PacketDownloadEvidence>, key = packetLifecycleKey()): PacketDownloadEvidence {
  return PacketDownloadEvidenceSchema.parse({ ...value, seal: seal(value, key) })
}
export function verifiedPacketDownloadEvidence(value: unknown, key = packetLifecycleKey()) {
  const parsed = PacketDownloadEvidenceSchema.parse(value), { seal: actual, ...unsigned } = parsed
  if (!timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(seal(unsigned, key), 'hex')))
    throw new Error('Packet archive download evidence seal mismatch')
  return parsed
}
function receiptDownloadBinding(value: Unsigned<PacketReceipt>, key: string) {
  const proof = verifiedPacketDownloadEvidence(value.downloadEvidence, key)
  if (proof.organizationId !== value.organizationId || proof.caseId !== value.caseId || proof.packetId !== value.packetId
    || proof.packetSha256 !== value.packetSha256 || proof.recipientUserId !== value.recipientUserId
    || proof.handoffRecordId !== value.handoffRecordId || proof.downloadedBy !== value.receivedBy
    || proof.downloadedBy !== value.recipientUserId || proof.downloadAuditId !== value.downloadAuditId
    || proof.archiveSha256 !== value.archiveSha256 || proof.attestationRecordId !== value.attestationRecordId
    || proof.attestationSeal !== value.attestationSeal || Date.parse(proof.verifiedAt) > Date.parse(value.receivedAt))
    throw new Error('Packet receipt archive download binding mismatch')
}
export function verifiedPacketAttestation(value: unknown, key = packetLifecycleKey()) {
  const parsed = PacketAttestationSchema.parse(value), { seal: actual, ...unsigned } = parsed
  if (!timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(seal(unsigned, key), 'hex')))
    throw new Error('Packet executive attestation seal mismatch')
  return parsed
}
export function verifiedPacketReceipt(value: unknown, key = packetLifecycleKey()) {
  const parsed = PacketReceiptSchema.parse(value), { seal: actual, ...unsigned } = parsed
  if (!timingSafeEqual(Buffer.from(actual, 'hex'), Buffer.from(seal(unsigned, key), 'hex')))
    throw new Error('Packet recipient receipt seal mismatch')
  receiptDownloadBinding(parsed, key)
  return parsed
}
