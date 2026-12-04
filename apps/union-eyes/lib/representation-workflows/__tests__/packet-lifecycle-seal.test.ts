import { randomUUID } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { PacketAttestationCommandSchema, PacketReceiptCommandSchema } from '../packet-lifecycle-contract'
import { sealPacketAttestation, sealPacketReceipt, sealPacketDownloadEvidence, verifiedPacketDownloadEvidence, verifiedPacketAttestation, verifiedPacketReceipt } from '../packet-lifecycle-seal'
const key = 'controlled-local-packet-signing-key-32-bytes'
const binding = () => ({ organizationId: randomUUID(), caseKind: 'grievance' as const, caseId: randomUUID(),
  packetId: randomUUID(), packetSha256: 'a'.repeat(64), recipientUserId: 'named-recipient', handoffRecordId: randomUUID() })
const sign = () => sealPacketAttestation({ purpose: 'ue-packet-executive-attestation/1', ...binding(), operationId: randomUUID(),
  sourceSha256: 'b'.repeat(64), signedBy: 'actual-executive', executiveOffice: 'president', signedAt: '2026-11-30T06:00:00.000Z',
  signatureId: randomUUID(), imageHash: 'c'.repeat(64), displayName: 'Synthetic Executive', displayTitle: null }, key)
afterEach(() => vi.unstubAllEnvs())
it('binds the authenticated executive, exact immutable packet/source/recipient and own signature snapshot', () => {
  const value = sign()
  expect(verifiedPacketAttestation(value, key)).toEqual(value)
  for (const [field, changed] of Object.entries({ packetId: randomUUID(), packetSha256: 'd'.repeat(64), sourceSha256: 'e'.repeat(64),
    recipientUserId: 'other', organizationId: randomUUID(), caseId: randomUUID(), signedBy: 'other-executive', signatureId: randomUUID(),
    imageHash: 'f'.repeat(64), signedAt: '2026-11-30T06:01:00.000Z', operationId: randomUUID() }))
    expect(() => verifiedPacketAttestation({ ...value, [field]: changed }, key)).toThrow(/seal mismatch/)
  expect(() => verifiedPacketAttestation(value, 'other-controlled-key')).toThrow(/seal mismatch/)
})
it('domain separates a named recipient receipt and binds its exact signature and actual download evidence', () => {
  const signed = sign(), attestationRecordId = randomUUID(), downloadAuditId = randomUUID()
  const downloadEvidence = sealPacketDownloadEvidence({ purpose: 'ue-packet-download-evidence/1', organizationId: signed.organizationId,
    caseKind: signed.caseKind, caseId: signed.caseId, packetId: signed.packetId, packetSha256: signed.packetSha256,
    recipientUserId: signed.recipientUserId, handoffRecordId: signed.handoffRecordId, attestationRecordId, attestationSeal: signed.seal,
    sourceSha256: signed.sourceSha256, downloadedBy: signed.recipientUserId, downloadAuditId, downloadNonce: randomUUID(),
    archiveSha256: 'd'.repeat(64), verifiedAt: '2026-11-30T06:04:00.000Z' }, key)
  expect(verifiedPacketDownloadEvidence(downloadEvidence,key)).toEqual(downloadEvidence)
  const receipt = sealPacketReceipt({ purpose: 'ue-packet-recipient-receipt/1',
    organizationId: signed.organizationId, caseKind: signed.caseKind, caseId: signed.caseId, packetId: signed.packetId,
    packetSha256: signed.packetSha256, recipientUserId: signed.recipientUserId, handoffRecordId: signed.handoffRecordId,
    operationId: randomUUID(), attestationRecordId, attestationSeal: signed.seal,
    receivedBy: signed.recipientUserId, receivedAt: '2026-11-30T06:05:00.000Z', downloadAuditId, archiveSha256: 'd'.repeat(64), downloadEvidence }, key)
  const { seal: _seal, ...unsigned } = receipt
  expect(() => sealPacketReceipt({ ...unsigned, downloadEvidence: { ...downloadEvidence, seal: '0'.repeat(64) } }, key)).toThrow(/seal mismatch/)
  expect(() => sealPacketReceipt({ ...unsigned, downloadAuditId: randomUUID() }, key)).toThrow(/download binding/)
  expect(verifiedPacketReceipt(receipt, key)).toEqual(receipt)
  for (const [field, changed] of Object.entries({ receivedBy: 'arbitrary-staff', downloadAuditId: randomUUID(),
    archiveSha256: 'e'.repeat(64), attestationRecordId: randomUUID(), attestationSeal: 'f'.repeat(64) }))
    expect(() => verifiedPacketReceipt({ ...receipt, [field]: changed }, key)).toThrow(/seal mismatch/)
  expect(() => verifiedPacketReceipt(signed, key)).toThrow()
  expect(() => verifiedPacketAttestation(receipt, key)).toThrow()
})
it('commands cannot provide a signer, office, timestamp, receipt actor or invented approval', () => {
  const value = sign(), command = { operationId: randomUUID(), packetSha256: value.packetSha256,
    signatureId: value.signatureId, approveExactPacket: true }
  expect(PacketAttestationCommandSchema.parse(command)).toEqual(command)
  for (const injected of [{ signedBy: 'other' }, { executiveOffice: 'president' }, { signedAt: value.signedAt }, { imageHash: value.imageHash }])
    expect(PacketAttestationCommandSchema.safeParse({ ...command, ...injected }).success).toBe(false)
  expect(PacketAttestationCommandSchema.safeParse({ ...command, approveExactPacket: false }).success).toBe(false)
  expect(PacketReceiptCommandSchema.safeParse({ operationId: randomUUID(), attestationRecordId: randomUUID(),
    packetSha256: value.packetSha256, acknowledgeExactPacket: true, receivedBy: 'other' }).success).toBe(false)
})
it('has no development signing-key fallback', () => {
  vi.stubEnv('EVIDENCE_SEAL_KEY', '')
  const { seal: _ignored, ...unsigned } = sign()
  expect(() => sealPacketAttestation(unsigned)).toThrow(/not configured/)
})
