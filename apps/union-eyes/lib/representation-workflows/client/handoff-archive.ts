/** Browser transport checks. HMAC verification stays on the server; no signing secret reaches this module. */
export const HANDOFF_DOWNLOAD_MAX_BYTES = 34 * 1024 * 1024
export type HandoffDownloadContext = { organizationId: string; grievanceId: string; packetId: string;
  actorId: string; sourcePacketSha256: string }
/** Existing organization-context memberships are server-resolved; conflicting rows must not select a principal. */
export function canonicalHandoffActorId(memberships: readonly { organizationId: string; userId: string }[], organizationId: string) {
  const matches = memberships.filter(value => value.organizationId === organizationId)
  return matches.length === 1 && typeof matches[0].userId === 'string' && matches[0].userId.trim() === matches[0].userId
    && matches[0].userId.length > 0 && matches[0].userId.length <= 255
    && !/[\u0000-\u001f\u007f]/.test(matches[0].userId) ? matches[0].userId : null
}
export async function readHandoffArchive(response: Response, expected: HandoffDownloadContext, signal: AbortSignal) {
  const invalid = () => new Error('The handoff archive response could not be verified.')
  let actor: string
  try { actor = decodeURIComponent(response.headers.get('x-handoff-actor') ?? '') } catch { throw invalid() }
  if (!response.ok || !response.body || response.headers.get('content-type')?.split(';')[0] !== 'application/zip'
    || response.headers.get('x-handoff-organization') !== expected.organizationId
    || response.headers.get('x-handoff-case') !== expected.grievanceId || response.headers.get('x-handoff-packet') !== expected.packetId
    || actor !== expected.actorId
    || response.headers.get('x-handoff-source-sha256') !== expected.sourcePacketSha256
    || response.headers.get('x-handoff-seal-verified') !== 'true'
    || !/^[a-f0-9]{64}$/.test(response.headers.get('x-handoff-sha256') ?? '')) throw invalid()
  const declared = response.headers.get('content-length')
  if (!declared || !/^[1-9][0-9]*$/.test(declared) || Number(declared) > HANDOFF_DOWNLOAD_MAX_BYTES) throw invalid()
  const reader = response.body.getReader(), chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      if (signal.aborted) throw invalid()
      const next = await reader.read()
      if (next.done) break
      length += next.value.byteLength
      if (length > HANDOFF_DOWNLOAD_MAX_BYTES || length > Number(declared)) throw invalid()
      chunks.push(next.value)
    }
  } finally { try { await reader.cancel() } finally { reader.releaseLock() } }
  if (signal.aborted || length !== Number(declared)) throw invalid()
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || bytes[2] !== 0x03 || bytes[3] !== 0x04) throw invalid()
  const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
  if (signal.aborted || sha256 !== response.headers.get('x-handoff-sha256')) throw invalid()
  return bytes
}
