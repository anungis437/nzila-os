import { afterEach, describe, it, expect, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { verifyMembershipCommand, MembershipClientError, readLifecycle } from './client'
const id = randomUUID(),
  operationId = randomUUID(),
  signal = new AbortController().signal
const accepted = () =>
  new Response(JSON.stringify({ success: true, data: { event: { id, operationId } } }), {
    headers: { 'content-type': 'application/json' },
  })
afterEach(() => vi.unstubAllGlobals())
describe('retained membership command recovery', () => {
  it('distinguishes a definitive rejected command from a denied readback after acceptance', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 409 })),
    )
    const pending = { url: '/api/member-identity-reviews', body: { operationId } }
    await expect(
      verifyMembershipCommand(
        pending,
        signal,
        async () => [],
        () => undefined,
      ),
    ).rejects.toMatchObject({ status: 409, commandRejected: true })
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => accepted()),
    )
    const saved = vi.fn()
    await expect(
      verifyMembershipCommand(
        pending,
        signal,
        async () => {
          throw new MembershipClientError(403, 'Readback withheld')
        },
        saved,
      ),
    ).rejects.toMatchObject({ status: 403, commandRejected: false })
    expect(saved).toHaveBeenCalledWith(id)
  })
  it('refuses a foreign organization response before returning member facts', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                organizationId: randomUUID(),
                memberId: randomUUID(),
                memberUserId: 'synthetic',
                canManage: true,
                accountAccess: 'separate',
                headRevisions: {},
                current: [],
                scheduled: [],
                history: [],
                hasMore: false,
              },
            }),
          ),
      ),
    )
    await expect(
      readLifecycle('/api/members/fixture/lifecycle', signal, randomUUID()),
    ).rejects.toMatchObject({ status: 409, commandRejected: false })
  })
  it('retries a lost acknowledgement with the exact same operation/payload and requires independent readback', async () => {
    const command = {
        url: '/api/members/example/lifecycle',
        body: { operationId, value: 'retired' },
      },
      transport = vi
        .fn()
        .mockRejectedValueOnce(new Error('lost response'))
        .mockResolvedValueOnce(accepted())
    vi.stubGlobal('fetch', transport)
    const read = vi.fn(async () => [{ id, operationId }]),
      saved = vi.fn()
    await expect(verifyMembershipCommand(command, signal, read, saved)).rejects.toThrow(
      'lost response',
    )
    expect(read).not.toHaveBeenCalled()
    expect(await verifyMembershipCommand(command, signal, read, saved)).toBe(id)
    expect(transport.mock.calls[0][1].body).toBe(transport.mock.calls[1][1].body)
    expect(saved).toHaveBeenCalledWith(id)
    expect(read).toHaveBeenCalledOnce()
  })
  it('retains a valid acceptance before readback failure; a later verification performs only GET through its owner', async () => {
    const transport = vi.fn(async () => accepted())
    vi.stubGlobal('fetch', transport)
    let retained: string | undefined
    await expect(
      verifyMembershipCommand(
        { url: '/api/member-identity-reviews', body: { operationId } },
        signal,
        async () => [],
        (v) => {
          retained = v
        },
      ),
    ).rejects.toThrow(/independently verified/)
    expect(retained).toBe(id)
    expect(
      await verifyMembershipCommand(
        { url: '/api/member-identity-reviews', body: { operationId }, acceptedId: retained },
        signal,
        async () => [{ id, operationId }],
        () => undefined,
      ),
    ).toBe(id)
    expect(transport).toHaveBeenCalledOnce()
  })
  it('never accepts a malformed/mismatched save receipt or another operation readback as success', async () => {
    for (const body of [
      { success: true, data: {} },
      { success: true, data: { event: { id, operationId: randomUUID() } } },
    ]) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response(JSON.stringify(body))),
      )
      const read = vi.fn(async () => [{ id, operationId }])
      await expect(
        verifyMembershipCommand(
          { url: '/api/membership-transfers', body: { operationId } },
          signal,
          read,
          () => undefined,
        ),
      ).rejects.toThrow()
      expect(read).not.toHaveBeenCalled()
    }
    await expect(
      verifyMembershipCommand(
        { url: '/api/membership-transfers', body: { operationId }, acceptedId: id },
        signal,
        async () => [{ id, operationId: randomUUID() }],
        () => undefined,
      ),
    ).rejects.toThrow(/independently verified/)
  })
})
