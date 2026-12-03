import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { procedureRequest, jsonBody, ProcedureRequestError } from '../model'
const schema = z.object({ id: z.string() })
const signal = () => new AbortController().signal
afterEach(() => vi.unstubAllGlobals())
it.each([401, 403, 409, 500, 503])(
  'requires read reconciliation after a write answered %i',
  async (status) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ message: 'Refused or unconfirmed' }), { status }),
        ),
    )
    await expect(
      procedureRequest('/controlled', schema, signal(), jsonBody('POST', {})),
    ).rejects.toMatchObject({ name: 'ProcedureRequestError', requiresReload: true })
  },
)
it('does not describe malformed successful write data as an unsubmitted form validation error', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ success: true, data: { data: { wrong: true } } })),
      ),
  )
  await expect(
    procedureRequest('/controlled', schema, signal(), jsonBody('POST', {})),
  ).rejects.toBeInstanceOf(ProcedureRequestError)
})
it('keeps a known validation refusal editable and never substitutes a successful empty record', async () => {
  vi.stubGlobal(
    'fetch',
    vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ message: 'Invalid source' }), { status: 400 }),
      ),
  )
  await expect(
    procedureRequest('/controlled', schema, signal(), jsonBody('POST', {})),
  ).rejects.toMatchObject({ requiresReload: false, message: 'Invalid source' })
})
