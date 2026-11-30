/** Raw database ciphertext does not release a saved case pack after authority is revoked. */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto'
import { TENANT_EXIT_MAX_BYTES, TENANT_EXIT_PURPOSE } from './contract'
export interface ExitArtifactBinding {
  organizationId: string
  requestId: string
  artifactId: string
  userId: string
}
export interface ExitArtifactEnvelope {
  version: 1
  nonce: string
  tag: string
  ciphertext: Buffer
  sha256: string
  bytes: number
}
function key(secret: string | undefined, binding: ExitArtifactBinding) {
  if (!secret || secret.length < 32) throw new Error('TENANT_EXIT_ARTIFACT_KEY_UNAVAILABLE')
  return Buffer.from(hkdfSync('sha256', secret, binding.organizationId, TENANT_EXIT_PURPOSE, 32))
}
function context(binding: ExitArtifactBinding) {
  return Buffer.from(
    JSON.stringify({
      purpose: TENANT_EXIT_PURPOSE,
      organizationId: binding.organizationId,
      requestId: binding.requestId,
      artifactId: binding.artifactId,
      userId: binding.userId,
    }),
  )
}
export function sealExitArtifact(
  bytes: Buffer,
  binding: ExitArtifactBinding,
  secret = process.env.EVIDENCE_SEAL_KEY,
): ExitArtifactEnvelope {
  if (!bytes.length || bytes.length > TENANT_EXIT_MAX_BYTES)
    throw new RangeError('TENANT_EXIT_ARTIFACT_SIZE_REFUSED')
  const nonce = randomBytes(12),
    cipher = createCipheriv('aes-256-gcm', key(secret, binding), nonce)
  cipher.setAAD(context(binding))
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()])
  return {
    version: 1,
    nonce: nonce.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    ciphertext,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  }
}
export function openExitArtifact(
  envelope: ExitArtifactEnvelope,
  binding: ExitArtifactBinding,
  secret = process.env.EVIDENCE_SEAL_KEY,
) {
  if (
    envelope.version !== 1 ||
    !/^[a-f0-9]{24}$/.test(envelope.nonce) ||
    !/^[a-f0-9]{32}$/.test(envelope.tag) ||
    !/^[a-f0-9]{64}$/.test(envelope.sha256) ||
    !Number.isInteger(envelope.bytes) ||
    envelope.bytes < 1 ||
    envelope.bytes > TENANT_EXIT_MAX_BYTES ||
    envelope.ciphertext.length !== envelope.bytes
  )
    throw new Error('TENANT_EXIT_ARTIFACT_ENVELOPE_REFUSED')
  const decipher = createDecipheriv(
    'aes-256-gcm',
    key(secret, binding),
    Buffer.from(envelope.nonce, 'hex'),
  )
  decipher.setAAD(context(binding))
  decipher.setAuthTag(Buffer.from(envelope.tag, 'hex'))
  const bytes = Buffer.concat([decipher.update(envelope.ciphertext), decipher.final()])
  if (
    bytes.length !== envelope.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== envelope.sha256
  )
    throw new Error('TENANT_EXIT_ARTIFACT_DIGEST_REFUSED')
  return bytes
}
