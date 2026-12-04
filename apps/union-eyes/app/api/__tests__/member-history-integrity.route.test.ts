/** Route parsing/binding proof; canonical session and SQL invariants are exercised by the native file. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
const calls = vi.hoisted(() => ({
  record: vi.fn(),
  correct: vi.fn(),
  read: vi.fn(),
  transaction: {},
}))
vi.mock('@/lib/api/framework', () => ({
  withApi: (_: unknown, handler: unknown) => handler,
  ApiError: Object.fromEntries(
    [
      ['badRequest', 400],
      ['forbidden', 403],
      ['notFound', 404],
      ['conflict', 409],
    ].map(([key, status]) => [
      key,
      (message: string) => Object.assign(new Error(message), { status }),
    ]),
  ),
}))
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: (_: unknown, work: (tx: unknown) => unknown) => work(calls.transaction),
}))
vi.mock('@/lib/membership/history-integrity', () => ({
  recordMemberHistory: calls.record,
  correctMemberHistory: calls.correct,
  readMemberHistory: calls.read,
  MemberHistoryError: class extends Error {},
}))
const route = () => import('../members/[id]/history/route')
const context = (body?: unknown, search = '') => ({
  organizationId: '11111111-1111-4111-8111-111111111111',
  userId: 'admin:canonical',
  params: { id: 'member:canonical' },
  request: {
    url: 'http://localhost/api/members/member:canonical/history' + search,
    json: async () => body,
  },
})
const operationId = '22222222-2222-4222-8222-222222222222'

describe('member history command route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    calls.record.mockResolvedValue({ event: { id: 'e' }, repeated: false })
    calls.read.mockResolvedValue({ events: [], nextCursor: null })
  })
  it('binds actor, organization and member from authenticated context, never from a body claim', async () => {
    const { POST } = await route()
    const result = await POST(
      context({
        action: 'record',
        operationId,
        title: 'Verified note',
        eventDate: '2026-01-01T00:00:00Z',
      }),
    )
    expect(result).toMatchObject({ repeated: false })
    expect(calls.record).toHaveBeenCalledWith(
      calls.transaction,
      expect.objectContaining({
        actorUserId: 'admin:canonical',
        memberUserId: 'member:canonical',
        organizationId: context().organizationId,
        eventDate: '2026-01-01T00:00:00Z',
      }),
    )
    await expect(
      POST(
        context({
          action: 'record',
          operationId,
          title: 'Forged',
          eventDate: '2026-01-01T00:00:00Z',
          actorUserId: 'another',
        }),
      ),
    ).rejects.toMatchObject({ status: 400 })
    expect(calls.record).toHaveBeenCalledTimes(1)
  })
  it('preserves microseconds in both incoming observations and subsequent cursors', async () => {
    const { GET, POST } = await route()
    const instant = '2026-01-01T00:00:00.123456Z'
    await POST(
      context({ action: 'record', operationId, title: 'Exact observation', eventDate: instant }),
    )
    expect(calls.record).toHaveBeenCalledWith(
      calls.transaction,
      expect.objectContaining({ eventDate: instant }),
    )
    const beforeId = '33333333-3333-4333-8333-333333333333'
    await GET(context(undefined, `?beforeDate=${encodeURIComponent(instant)}&beforeId=${beforeId}`))
    expect(calls.read).toHaveBeenCalledWith(
      calls.transaction,
      expect.objectContaining({ before: { date: instant, id: beforeId } }),
    )
    await expect(
      POST(
        context({
          action: 'record',
          operationId,
          title: 'Rounded input',
          eventDate: '2026-01-01T00:00:00.1234567Z',
        }),
      ),
    ).rejects.toMatchObject({ status: 400 })
  })
  it('requires the exact corrected event, a reason and a stable operation ID', async () => {
    const { POST } = await route()
    const body = {
      action: 'correct',
      operationId,
      eventId: '33333333-3333-4333-8333-333333333333',
      reason: 'Correct visibility',
      visibleToMember: false,
    }
    await POST(context(body))
    expect(calls.correct).toHaveBeenCalledWith(calls.transaction, expect.objectContaining(body))
    await expect(POST(context({ ...body, reason: '' }))).rejects.toMatchObject({ status: 400 })
    await expect(POST(context({ ...body, isPublic: true }))).rejects.toMatchObject({ status: 400 })
  })
  it('refuses the destructive legacy methods without a transaction or audit substitute', async () => {
    const { PATCH, DELETE } = await route()
    await expect(PATCH(context({ eventId: 'e' }))).rejects.toMatchObject({ status: 409 })
    await expect(DELETE(context({ eventId: 'e' }))).rejects.toMatchObject({ status: 409 })
    expect(calls.record).not.toHaveBeenCalled()
    expect(calls.correct).not.toHaveBeenCalled()
  })
  it('binds bounded reads and refuses malformed pagination', async () => {
    const { GET } = await route()
    await GET(context(undefined, '?limit=20'))
    expect(calls.read).toHaveBeenCalledWith(
      calls.transaction,
      expect.objectContaining({
        limit: 20,
        actorUserId: 'admin:canonical',
        memberUserId: 'member:canonical',
      }),
    )
    for (const query of [
      '?limit=NaN',
      '?limit=-1',
      '?beforeId=missing-date',
      '?includeSuperseded=all',
      '?beforeDate=not-a-date&beforeId=33333333-3333-4333-8333-333333333333',
    ]) {
      await expect(GET(context(undefined, query))).rejects.toMatchObject({ status: 400 })
    }
    expect(calls.read).toHaveBeenCalledTimes(1)
  })
})
