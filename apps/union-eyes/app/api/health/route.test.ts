import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@nzila/db', () => ({ db: { execute: vi.fn(async () => []) } }))
vi.mock('@nzila/os-core/telemetry', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }))

const KEYS = ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN', 'REDIS_URL'] as const
const saved: Record<string, string | undefined> = {}

describe('health route: Redis semantics', () => {
  beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    vi.resetModules()
  })
  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  })

  const redisCheck = async () => {
    const { GET } = await import('./route')
    const response = await GET()
    return ((await response.json()) as { checks: { redis: { status: string; note?: string } } }).checks.redis
  }

  it('reports a missing Redis as degraded, because rate limiting is a security control', async () => {
    const redis = await redisCheck()
    expect(redis.status).toBe('degraded')
    expect(redis.note).toMatch(/rate limiting is degraded/i)
    expect(redis.note).not.toMatch(/optional/i)
  })

  it('reports an unreachable Redis as degraded without hanging the probe', async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:1'
    const started = Date.now()
    const redis = await redisCheck()
    expect(redis.status).toBe('degraded')
    expect(redis.note).toMatch(/unreachable/i)
    expect(Date.now() - started).toBeLessThan(5_000)
  })
})

describe('health route: catalog admission reuse', () => {
  const evaluate = vi.fn()
  const report = (ok: boolean) => ({ ok, applicationReady: false, environment: 'test', source: 'test', violations: ok ? [] : ['drift'] })
  const deferred = () => {
    let resolve!: (value: ReturnType<typeof report>) => void
    const promise = new Promise<ReturnType<typeof report>>((r) => { resolve = r })
    return { promise, resolve }
  }
  const catalogCheck = async () => {
    const { GET } = await import('./route')
    const response = await GET()
    return ((await response.json()) as { checks: { catalogAuthority: { status: string } } }).checks.catalogAuthority.status
  }

  beforeEach(() => {
    vi.resetModules()
    evaluate.mockReset()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-03T00:00:00Z'))
    vi.doMock('@/lib/operations/catalog-admission', () => ({
      CATALOG_ADMISSION_PUBLIC_ERROR: 'catalog authority admission failed',
      evaluateCatalogAdmission: evaluate,
    }))
  })
  afterEach(() => {
    vi.doUnmock('@/lib/operations/catalog-admission')
    vi.useRealTimers()
  })

  it('answers from the last passing result while one refresh runs, then applies a failed refresh', async () => {
    evaluate.mockResolvedValueOnce(report(true))
    expect(await catalogCheck()).toBe('ok')
    vi.setSystemTime(new Date('2026-12-03T00:00:45Z'))
    const refresh = deferred()
    evaluate.mockReturnValueOnce(refresh.promise)
    // Both probes return without waiting on the in-flight refresh, which is shared.
    expect(await catalogCheck()).toBe('ok')
    expect(await catalogCheck()).toBe('ok')
    expect(evaluate).toHaveBeenCalledTimes(2)
    refresh.resolve(report(false))
    await refresh.promise
    await Promise.resolve()
    evaluate.mockResolvedValueOnce(report(false))
    expect(await catalogCheck()).toBe('fail')
    expect(evaluate).toHaveBeenCalledTimes(3)
  })

  it('never serves a passing result older than the stale bound', async () => {
    evaluate.mockResolvedValueOnce(report(true))
    expect(await catalogCheck()).toBe('ok')
    vi.setSystemTime(new Date('2026-12-03T00:01:01Z'))
    evaluate.mockResolvedValueOnce(report(false))
    expect(await catalogCheck()).toBe('fail')
    expect(evaluate).toHaveBeenCalledTimes(2)
  })
})
