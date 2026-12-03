import { createHmac, timingSafeEqual } from 'node:crypto'
import { INSTITUTION_EXIT_PURPOSE } from './contract'
export interface ProtocolReceiptBinding {
  organizationId: string
  userId: string
  requestId: string
  receiptId: string
  operationId: string
  sequence: number
  previousHash: string | null
  payloadHash: string
  recordedAt: string
}
export function sealInstitutionReceipt(
  binding: ProtocolReceiptBinding,
  secret = process.env.EVIDENCE_SEAL_KEY,
) {
  if (!secret || secret.length < 32) throw Error('INSTITUTION_EXIT_SEAL_UNAVAILABLE')
  const fields = {
    organizationId: binding.organizationId,
    userId: binding.userId,
    requestId: binding.requestId,
    receiptId: binding.receiptId,
    operationId: binding.operationId,
    sequence: binding.sequence,
    previousHash: binding.previousHash,
    payloadHash: binding.payloadHash,
    recordedAt: binding.recordedAt,
  }
  return createHmac('sha256', secret)
    .update(
      JSON.stringify({
        purpose: INSTITUTION_EXIT_PURPOSE,
        ...Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))),
      }),
    )
    .digest('hex')
}
export function verifyInstitutionReceipt(
  binding: ProtocolReceiptBinding,
  seal: unknown,
  secret = process.env.EVIDENCE_SEAL_KEY,
) {
  if (typeof seal !== 'string' || !/^[a-f0-9]{64}$/.test(seal)) return false
  try {
    return timingSafeEqual(
      Buffer.from(seal, 'hex'),
      Buffer.from(sealInstitutionReceipt(binding, secret), 'hex'),
    )
  } catch {
    return false
  }
}
