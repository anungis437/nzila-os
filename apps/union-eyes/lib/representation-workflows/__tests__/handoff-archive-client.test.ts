import { webcrypto, createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { canonicalHandoffActorId, readHandoffArchive, HANDOFF_DOWNLOAD_MAX_BYTES, type HandoffDownloadContext } from '../client/handoff-archive'
const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4])
const expected: HandoffDownloadContext = { organizationId: randomUUID(), grievanceId: randomUUID(), packetId: randomUUID(),
  actorId: 'actual-canonical-principal', sourcePacketSha256: 'a'.repeat(64) }
const headers = () => ({ 'Content-Type': 'application/zip', 'Content-Length': String(bytes.length),
  'X-Handoff-Organization': expected.organizationId, 'X-Handoff-Case': expected.grievanceId,
  'X-Handoff-Packet': expected.packetId, 'X-Handoff-Actor': expected.actorId,
  'X-Handoff-Source-Sha256': expected.sourcePacketSha256, 'X-Handoff-Seal-Verified': 'true',
  'X-Handoff-Sha256': createHash('sha256').update(bytes).digest('hex') })
beforeEach(() => vi.stubGlobal('crypto', webcrypto))
afterEach(() => vi.unstubAllGlobals())
it('uses a single exact canonical organization membership and refuses absent, conflicting or malformed principals', () => {
  const own = { organizationId: expected.organizationId, userId: 'canonical-user' }
  expect(canonicalHandoffActorId([own], expected.organizationId)).toBe('canonical-user')
  expect(canonicalHandoffActorId([own], 'foreign')).toBeNull()
  expect(canonicalHandoffActorId([own, { ...own, userId: 'different-user' }], expected.organizationId)).toBeNull()
  expect(canonicalHandoffActorId([{ ...own, userId: ' invalid ' }], expected.organizationId)).toBeNull()
})
it('checks the complete response context, size and delivered byte digest', async () => {
  expect(await readHandoffArchive(new Response(bytes, { headers: headers() }), expected, new AbortController().signal)).toEqual(new Uint8Array(bytes))
})
it('supports canonical non-UUID UTF-8 principals without treating the provider subject as an actor', async () => {
  const actorId = 'canonical-é%identity'
  expect(await readHandoffArchive(new Response(bytes, { headers: { ...headers(), 'X-Handoff-Actor': encodeURIComponent(actorId) } }),
    { ...expected, actorId }, new AbortController().signal)).toEqual(new Uint8Array(bytes))
})
it.each(['X-Handoff-Organization', 'X-Handoff-Case', 'X-Handoff-Packet', 'X-Handoff-Actor', 'X-Handoff-Source-Sha256',
  'X-Handoff-Sha256', 'X-Handoff-Seal-Verified', 'Content-Type'])('refuses wrong %s', async key => {
  const bad = new Headers(headers()); bad.set(key, 'incorrect')
  await expect(readHandoffArchive(new Response(bytes, { headers: bad }), expected, new AbortController().signal)).rejects.toThrow('verified')
})
it('refuses truncation, forged content lengths, oversize claims and aborted downloads', async () => {
  for (const length of ['1', '999', String(HANDOFF_DOWNLOAD_MAX_BYTES + 1), '-1']) {
    await expect(readHandoffArchive(new Response(bytes, { headers: { ...headers(), 'Content-Length': length } }),
      expected, new AbortController().signal)).rejects.toThrow('verified')
  }
  const controller = new AbortController(); controller.abort()
  await expect(readHandoffArchive(new Response(bytes, { headers: headers() }), expected, controller.signal)).rejects.toThrow('verified')
})
it('refuses modified bytes and a non-ZIP body even if its own digest matches', async () => {
  await expect(readHandoffArchive(new Response(Buffer.alloc(bytes.length), { headers: headers() }), expected,
    new AbortController().signal)).rejects.toThrow('verified')
  const other = Buffer.from('notazip!')
  await expect(readHandoffArchive(new Response(other, { headers: { ...headers(),
    'X-Handoff-Sha256': createHash('sha256').update(other).digest('hex') } }), expected, new AbortController().signal)).rejects.toThrow('verified')
})
