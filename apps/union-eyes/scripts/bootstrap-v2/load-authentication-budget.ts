/** Preparation policy for the existing owned HTTP harness; workload scheduling is unchanged. */
export type AuthenticationAttempt = {
  principalDigest: string
  stage: 'login' | 'mfa' | 'organization'
  attempt: number
  status: number | null
  elapsedMs: number
  retryAfterMs: number | null
  waitMs: number
  retryScheduled: boolean
}

export interface AuthenticationBudget {
  deadlineAt: number
  maxRetries: number
  maxWaitMs: number
  observe(attempt: AuthenticationAttempt): void
}

export function authenticationRetryAfter(value: string | null, now = Date.now()): number | null {
  if (!value) return null
  if (/^\d+$/.test(value.trim())) {
    const ms = Number(value.trim()) * 1000
    return Number.isSafeInteger(ms) ? ms : null
  }
  // HTTP dates must carry an explicit GMT zone; do not interpret arbitrary local dates.
  if (!/^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) return null
  const date = Date.parse(value)
  return Number.isFinite(date) ? Math.max(0, date - now) : null
}

export async function requestAuthenticationStage<T extends { response: Response }>(
  stage: AuthenticationAttempt['stage'],
  principalDigest: string,
  send: () => Promise<T>,
  budget?: AuthenticationBudget,
): Promise<T> {
  if (!budget) return send()
  if (
    !Number.isFinite(budget.deadlineAt) ||
    !Number.isInteger(budget.maxRetries) ||
    budget.maxRetries < 0 ||
    budget.maxRetries > 5 ||
    !Number.isFinite(budget.maxWaitMs) ||
    budget.maxWaitMs < 0 ||
    budget.maxWaitMs > 60_000
  ) {
    throw Object.assign(new Error('Invalid authentication preparation budget'), {
      code: 'AUTH_PREPARATION_BUDGET_INVALID',
    })
  }
  for (let attempt = 1; ; attempt++) {
    if (performance.now() >= budget.deadlineAt) {
      throw Object.assign(new Error('Authentication preparation budget exhausted'), {
        code: 'AUTH_PREPARATION_BUDGET_EXHAUSTED',
      })
    }
    const started = performance.now()
    let result: T
    try {
      result = await send()
    } catch (error) {
      budget.observe({
        principalDigest,
        stage,
        attempt,
        status: null,
        elapsedMs: performance.now() - started,
        retryAfterMs: null,
        waitMs: 0,
        retryScheduled: false,
      })
      throw error
    }
    const retryAfterMs =
      result.response.status === 429
        ? authenticationRetryAfter(result.response.headers.get('retry-after'))
        : null
    const retryScheduled =
      result.response.status === 429 &&
      retryAfterMs !== null &&
      attempt <= budget.maxRetries &&
      retryAfterMs <= budget.maxWaitMs &&
      performance.now() + retryAfterMs < budget.deadlineAt
    budget.observe({
      principalDigest,
      stage,
      attempt,
      status: result.response.status,
      elapsedMs: performance.now() - started,
      retryAfterMs,
      waitMs: retryScheduled ? retryAfterMs! : 0,
      retryScheduled,
    })
    if (!retryScheduled) return result
    await new Promise<void>((resolve) => setTimeout(resolve, retryAfterMs!))
  }
}
