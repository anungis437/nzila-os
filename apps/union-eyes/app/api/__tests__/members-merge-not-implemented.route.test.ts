/**
 * Member merge is deliberately not implemented: identity ambiguity is resolved through governed identity review, never by
 * merging two people (UEQ-MEM-04). Both methods answer 501 behind their role floor, and nothing is merged.
 */
import { describe, expect, it, vi } from 'vitest'

const configs: Array<{ auth?: { minRole?: string } }> = []
vi.mock('@/lib/api/framework', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/framework')>()),
  withApi: (config: { auth?: { minRole?: string } }, handler: (ctx: unknown) => Promise<unknown>) => {
    configs.push(config)
    return handler
  },
}))

const { POST, GET } = (await import('../members/merge/route')) as unknown as Record<'POST' | 'GET', (ctx: unknown) => Promise<unknown>>

describe('member merge', () => {
  it('answers not implemented for both methods, behind an administrator floor for the write', async () => {
    await expect(POST({})).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED', message: expect.stringMatching(/no records were merged/) })
    await expect(GET({})).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    expect(configs.map((c) => c.auth?.minRole)).toEqual(['admin', 'member'])
  })
})
