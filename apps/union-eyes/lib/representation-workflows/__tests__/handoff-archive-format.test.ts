/** Actual ZIP bytes and evidence seal; no storage, authority or served-route claim. */
import { createHash, randomUUID } from 'node:crypto'
import JSZip from 'jszip'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { buildHandoffArchive, HANDOFF_MAX_FILE_BYTES, handoffArchiveEntryName } from '../handoff-archive-format'
import { verifySeal } from '@/lib/evidence-export'
const context = () => ({ organizationId: randomUUID(), grievanceId: randomUUID(), packetId: randomUUID(),
  sourcePacketSha256: 'a'.repeat(64), recipientUserId: 'canonical-recipient', exportedBy: 'canonical-assembler',
  contentMode: 'limited' as const, handoffRecordId: null, content: { caseRecord: { status: 'draft' } } })
const file = (bytes = Buffer.from('Synthetic admitted document bytes')) => ({ documentId: randomUUID(), versionId: randomUUID(),
  versionNo: 1, contentSha256: createHash('sha256').update(bytes).digest('hex'), mimeType: 'text/plain', bytes })
beforeEach(() => vi.stubEnv('EVIDENCE_SEAL_KEY', 'controlled-test-key-no-deployed-secret'))
afterEach(() => vi.unstubAllEnvs())
it('includes exact binary files and a server-verified seal binding every descriptor and recipient-filtered snapshot', async () => {
  const expected = context(), source = file(), result = await buildHandoffArchive(expected, [source])
  const zip = await JSZip.loadAsync(result.bytes, { checkCRC32: true })
  expect(Object.keys(zip.files).filter(name => !zip.files[name].dir).sort()).toEqual([
    handoffArchiveEntryName(source), 'evidence-pack.json', 'manifest.json', 'verification.json'].sort())
  expect(await zip.file(handoffArchiveEntryName(source))!.async('nodebuffer')).toEqual(source.bytes)
  const pack = JSON.parse(await zip.file('evidence-pack.json')!.async('string'))
  expect(verifySeal(pack)).toBe(true)
  expect(pack.caseRecord).toMatchObject({ packetId: expected.packetId, sourcePacketSha256: expected.sourcePacketSha256,
    snapshot: expected.content, files: [expect.objectContaining({ documentId: source.documentId, sha256: source.contentSha256 })],
    signatureDisclosure: { recipientDelivery: 'not_asserted', executiveSignature: 'separate_documentary_record_not_certificate_verified' } })
  expect(result.sha256).toBe(createHash('sha256').update(result.bytes).digest('hex'))
  pack.caseRecord.files[0].sha256 = '0'.repeat(64)
  expect(verifySeal(pack)).toBe(false)
})
it('refuses changed bytes, duplicate documents and noncanonical path identities', async () => {
  const source = file()
  await expect(buildHandoffArchive(context(), [{ ...source, bytes: Buffer.from('different') }])).rejects.toThrow('file source')
  await expect(buildHandoffArchive(context(), [source, { ...file(), documentId: source.documentId }])).rejects.toThrow('file source')
  await expect(buildHandoffArchive(context(), [{ ...source, documentId: '../../outside' }])).rejects.toThrow('file source')
})
it('refuses oversize files, snapshots and invalid source packet context', async () => {
  await expect(buildHandoffArchive(context(), [file(Buffer.alloc(HANDOFF_MAX_FILE_BYTES + 1))])).rejects.toThrow('file source')
  await expect(buildHandoffArchive({ ...context(), content: { huge: 'x'.repeat(2 * 1024 * 1024) } }, [])).rejects.toThrow('snapshot limit')
  await expect(buildHandoffArchive({ ...context(), packetId: 'foreign' }, [])).rejects.toThrow('identity')
})
it('requires the configured production seal key and does not fall back to a development attestation', async () => {
  vi.stubEnv('NODE_ENV', 'production'); vi.stubEnv('EVIDENCE_SEAL_KEY', '')
  await expect(buildHandoffArchive(context(), [])).rejects.toThrow('EVIDENCE_SEAL_KEY')
})
it('freezes source buffers before asynchronous compression', async () => {
  const source = file(), original = Buffer.from(source.bytes)
  const pending = buildHandoffArchive(context(), [source])
  source.bytes.fill(0)
  const result = await pending, zip = await JSZip.loadAsync(result.bytes)
  expect(await zip.file(handoffArchiveEntryName(source))!.async('nodebuffer')).toEqual(original)
})
