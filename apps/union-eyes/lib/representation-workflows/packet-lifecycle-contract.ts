/** Browser-safe exact-packet command and immutable readback contracts. Documentary handoff rows remain separate. */
import { z } from 'zod'
const digest = z.string().regex(/^[a-f0-9]{64}$/)
const principal = z.string().min(1).max(200)
export const PacketAttestationCommandSchema = z.object({
  operationId: z.string().uuid(), packetSha256: digest, signatureId: z.string().uuid(), approveExactPacket: z.literal(true),
}).strict()
export const PacketReceiptCommandSchema = z.object({
  operationId: z.string().uuid(), attestationRecordId: z.string().uuid(), packetSha256: digest, acknowledgeExactPacket: z.literal(true),
}).strict()
const binding = {
  organizationId: z.string().uuid(), caseKind: z.literal('grievance'), caseId: z.string().uuid(),
  packetId: z.string().uuid(), packetSha256: digest, recipientUserId: principal, handoffRecordId: z.string().uuid(),
}
export const PacketDownloadEvidenceSchema = z.object({
  purpose: z.literal('ue-packet-download-evidence/1'), ...binding,
  attestationRecordId: z.string().uuid(), attestationSeal: digest, sourceSha256: digest,
  downloadedBy: principal, downloadAuditId: z.string().uuid(), downloadNonce: z.string().uuid(),
  archiveSha256: digest, verifiedAt: z.string().datetime(), seal: digest,
}).strict()
export const PacketAttestationSchema = z.object({
  purpose: z.literal('ue-packet-executive-attestation/1'), ...binding,
  operationId: z.string().uuid(), sourceSha256: digest,
  signedBy: principal, executiveOffice: z.string().min(1), signedAt: z.string().datetime(),
  signatureId: z.string().uuid(), imageHash: digest, displayName: z.string().min(1).max(255), displayTitle: z.string().max(255).nullable(),
  seal: digest,
}).strict()
export const PacketReceiptSchema = z.object({
  purpose: z.literal('ue-packet-recipient-receipt/1'), ...binding,
  operationId: z.string().uuid(), attestationRecordId: z.string().uuid(), attestationSeal: digest,
  receivedBy: principal, receivedAt: z.string().datetime(), downloadAuditId: z.string().uuid(), archiveSha256: digest,
  downloadEvidence: PacketDownloadEvidenceSchema,
  seal: digest,
}).strict()
export type PacketAttestationCommand = z.infer<typeof PacketAttestationCommandSchema>
export type PacketReceiptCommand = z.infer<typeof PacketReceiptCommandSchema>
export type PacketAttestation = z.infer<typeof PacketAttestationSchema>
export type PacketReceipt = z.infer<typeof PacketReceiptSchema>
export type PacketDownloadEvidence = z.infer<typeof PacketDownloadEvidenceSchema>
export const PacketLifecycleViewSchema = z.object({
  organizationId: z.string().uuid(), caseId: z.string().uuid(), packetId: z.string().uuid(), packetSha256: digest,
  records: z.array(z.discriminatedUnion('kind', [
    z.object({ recordId: z.string().uuid(), kind: z.literal('packet_executive_attestation'), value: PacketAttestationSchema }).strict(),
    z.object({ recordId: z.string().uuid(), kind: z.literal('packet_recipient_receipt'), value: PacketReceiptSchema }).strict(),
  ])),
  permissions: z.object({ canSign: z.boolean(), canAcknowledge: z.boolean() }).strict(),
  delivery: z.literal('not_asserted'), authorityModel: z.literal('canonical_case_recipient'),
}).strict()
export type PacketLifecycleView = z.infer<typeof PacketLifecycleViewSchema>
