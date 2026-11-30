import { afterEach, expect, it, vi } from 'vitest'
import {
  authenticationRetryAfter,
  requestAuthenticationStage,
  type AuthenticationAttempt,
  type AuthenticationBudget,
} from './load-authentication-budget'

afterEach(() => vi.useRealTimers())
const response = (status: number, retryAfter?: string) => ({
  response: new Response(null, {
    status,
    headers: retryAfter ? { 'retry-after': retryAfter } : {},
  }),
})
function policy(events: AuthenticationAttempt[]): AuthenticationBudget {
  return {
    deadlineAt: performance.now() + 100_000,
    maxRetries: 2,
    maxWaitMs: 60_000,
    observe: (event) => {
      events.push(event)
    },
  }
}
it('reads seconds and explicit HTTP dates without inventing a delay for malformed headers', () => {
  const now = Date.parse('2026-11-29T12:00:00Z')
  expect(authenticationRetryAfter('3', now)).toBe(3000)
  expect(authenticationRetryAfter('Sun, 29 Nov 2026 12:00:05 GMT', now)).toBe(5000)
  for (const value of [null, '-1', '1.5', 'tomorrow', '2026-11-29', '999999999999999999'])
    expect(authenticationRetryAfter(value, now)).toBeNull()
})
it('waits for the full server delay, retaining both the429 and subsequent response', async () => {
  vi.useFakeTimers()
  const events: AuthenticationAttempt[] = []
  const send = vi
    .fn()
    .mockResolvedValueOnce(response(429, '5'))
    .mockResolvedValueOnce(response(200))
  const pending = requestAuthenticationStage('mfa', 'a'.repeat(64), send, policy(events))
  await vi.advanceTimersByTimeAsync(4999)
  expect(send).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect((await pending).response.status).toBe(200)
  expect(
    events.map(({ status, attempt, retryScheduled, waitMs }) => ({
      status,
      attempt,
      retryScheduled,
      waitMs,
    })),
  ).toEqual([
    { status: 429, attempt: 1, retryScheduled: true, waitMs: 5000 },
    { status: 200, attempt: 2, retryScheduled: false, waitMs: 0 },
  ])
})
it.each([['3600'], ['invalid'], [undefined]])(
  'refuses a429 retry whose delay is missing, invalid or outside budget: %s',
  async (retryAfter) => {
    const events: AuthenticationAttempt[] = []
    const send = vi.fn().mockResolvedValue(response(429, retryAfter))
    expect(
      (await requestAuthenticationStage('login', 'a'.repeat(64), send, policy(events))).response
        .status,
    ).toBe(429)
    expect(send).toHaveBeenCalledTimes(1)
    expect(events[0]).toMatchObject({ status: 429, retryScheduled: false, waitMs: 0 })
  },
)
it('bounds repeated zero-delay refusals and never retries401/500', async () => {
  vi.useFakeTimers()
  const events: AuthenticationAttempt[] = []
  const send = vi.fn().mockResolvedValue(response(429, '0'))
  const pending = requestAuthenticationStage('login', 'a'.repeat(64), send, policy(events))
  await vi.runAllTimersAsync()
  expect((await pending).response.status).toBe(429)
  expect(send).toHaveBeenCalledTimes(3)
  expect(events).toHaveLength(3)
  for (const status of [401, 500]) {
    const request = vi.fn().mockResolvedValue(response(status, '0'))
    expect(
      (await requestAuthenticationStage('organization', 'a'.repeat(64), request, policy([])))
        .response.status,
    ).toBe(status)
    expect(request).toHaveBeenCalledTimes(1)
  }
})
it('records failure without copying error text, and stops when evidence persistence fails', async () => {
  const events: AuthenticationAttempt[] = []
  await expect(
    requestAuthenticationStage(
      'login',
      'a'.repeat(64),
      async () => {
        throw new Error('private password or connection text')
      },
      policy(events),
    ),
  ).rejects.toThrow()
  expect(events[0]).toMatchObject({ status: null, retryScheduled: false })
  expect(JSON.stringify(events)).not.toContain('private password')
  const send = vi.fn().mockResolvedValue(response(429, '0'))
  await expect(
    requestAuthenticationStage('login', 'a'.repeat(64), send, {
      ...policy([]),
      observe: () => {
        throw new Error('evidence disk unavailable')
      },
    }),
  ).rejects.toThrow('evidence disk unavailable')
  expect(send).toHaveBeenCalledTimes(1)
})
it('refuses an exhausted/invalid budget before making any request', async () => {
  const send = vi.fn()
  await expect(
    requestAuthenticationStage('login', 'a'.repeat(64), send, {
      ...policy([]),
      deadlineAt: performance.now() - 1,
    }),
  ).rejects.toMatchObject({ code: 'AUTH_PREPARATION_BUDGET_EXHAUSTED' })
  await expect(
    requestAuthenticationStage('login', 'a'.repeat(64), send, {
      ...policy([]),
      maxRetries: Infinity,
    }),
  ).rejects.toMatchObject({ code: 'AUTH_PREPARATION_BUDGET_INVALID' })
  expect(send).not.toHaveBeenCalled()
})
