/** A raw audit marker/phase cannot manufacture proof that the app released and acknowledged a verified file. */
import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto'
import { z } from 'zod'
import type { ExitArtifactBinding } from './artifact-envelope'
const sha = z.string().regex(/^[a-f0-9]{64}$/)
const bodySchema = z
  .object({
    purpose: z.literal('ue_tenant_exit_self_receipt_v1'),
    version: z.literal(1),
    organizationId: z.string().uuid(),
    userId: z.string().min(1),
    requestId: z.string().uuid(),
    artifactId: z.string().uuid(),
    sha256: sha,
    bytes: z.number().int().positive().max(2097152),
    acknowledgedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    downloadAuditId: z.string().uuid(),
    downloadTokenSha256: sha,
  })
  .strict()
export type ExitReceiptBody = z.infer<typeof bodySchema>
export type ExitReceiptProof = ExitReceiptBody & { seal: string }
function key(organizationId: string, secret = process.env.EVIDENCE_SEAL_KEY) {
  if (!secret || secret.length < 32) throw Error('TENANT_EXIT_RECEIPT_KEY_UNAVAILABLE')
  return Buffer.from(
    hkdfSync('sha256', secret, organizationId, 'ue_tenant_exit_receipt_key_v1', 32),
  )
}
function mac(value: unknown, organizationId: string, secret?: string) {
  return createHmac('sha256', key(organizationId, secret))
    .update(JSON.stringify(value))
    .digest('hex')
}
export const downloadTokenSha256 = (token: string) =>
  createHash('sha256').update(token).digest('hex')
export function exitDownloadToken(
  binding: ExitArtifactBinding,
  artifact: { sha256: string; bytes: number },
  secret?: string,
) {
  return mac(
    {
      purpose: 'ue_tenant_exit_download_v1',
      organizationId: binding.organizationId,
      userId: binding.userId,
      requestId: binding.requestId,
      artifactId: binding.artifactId,
      sha256: artifact.sha256,
      bytes: artifact.bytes,
    },
    binding.organizationId,
    secret,
  )
}
export function verifyExitDownloadToken(
  token: string,
  binding: ExitArtifactBinding,
  artifact: { sha256: string; bytes: number },
  secret?: string,
) {
  if (!/^[a-f0-9]{64}$/.test(token)) return false
  return timingSafeEqual(
    Buffer.from(token, 'hex'),
    Buffer.from(exitDownloadToken(binding, artifact, secret), 'hex'),
  )
}
export function sealExitReceipt(raw: ExitReceiptBody, secret?: string): ExitReceiptProof {
  const body = bodySchema.parse(raw)
  return { ...body, seal: mac(body, body.organizationId, secret) }
}
export function verifyExitReceipt(
  raw: unknown,
  expected: ExitArtifactBinding & { sha256: string; bytes: number; acknowledgedAt: string },
  secret?: string,
) {
  try {
    const full = bodySchema.extend({ seal: sha }).parse(raw),
      { seal, ...body } = full
    if (
      body.organizationId !== expected.organizationId ||
      body.userId !== expected.userId ||
      body.requestId !== expected.requestId ||
      body.artifactId !== expected.artifactId ||
      body.sha256 !== expected.sha256 ||
      body.bytes !== expected.bytes ||
      body.acknowledgedAt !== expected.acknowledgedAt
    )
      return false
    return timingSafeEqual(
      Buffer.from(seal, 'hex'),
      Buffer.from(mac(body, body.organizationId, secret), 'hex'),
    )
  } catch {
    return false
  }
}
