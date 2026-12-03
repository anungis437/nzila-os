import { afterEach, expect, it, vi } from 'vitest'
import { confirmedReceipt, inboundAdminRequest, sourceRecordFromFile } from '../admin-client'
afterEach(() => vi.unstubAllGlobals())
it('does not treat an empty2xx or an unwrapped object as an authoritative result', async () => {
  for (const body of [{}, { sources: [] }, { success: false, data: {} }]) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(body), { status: 200 })),
    )
    await expect(
      inboundAdminRequest('/api/admin/integrations/inbound/sources'),
    ).rejects.toMatchObject({ status: 502 })
  }
})
it('accepts only a bounded single source object and a persisted receipt naming its actual mapping', () => {
  expect(sourceRecordFromFile('{"id":"synthetic"}')).toEqual({ id: 'synthetic' })
  for (const text of ['[]', 'null', '"source"', '{"x":"' + 'a'.repeat(256 * 1024) + '"}'])
    expect(() => sourceRecordFromFile(text)).toThrow()
  const receipt = {
    kind: 'receipt',
    persisted: true,
    receiptId: '11111111-1111-4111-8111-111111111111',
    mappingVersion: 3,
    status: 'failed',
  }
  expect(confirmedReceipt(receipt)).toBe(true)
  for (const changed of [
    { persisted: false },
    { mappingVersion: 0 },
    { receiptId: '-'.repeat(36) },
    { status: 'success' },
  ])
    expect(confirmedReceipt({ ...receipt, ...changed })).toBe(false)
})
