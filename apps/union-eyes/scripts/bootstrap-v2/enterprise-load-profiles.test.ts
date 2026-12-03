import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  ENTERPRISE_LOAD_PROFILES,
  REQUIRED_GROUPS,
  WORKLOAD_MIX,
  assertProfileTarget,
  assertProfilesWellFormed,
  assessEnterpriseStage,
  requestsPerOperation,
  type OperationSamples,
} from './enterprise-load-profiles'

const [p100, p500, p1000] = ENTERPRISE_LOAD_PROFILES
const capacity = () => ({
  sampledAt: new Date().toISOString(),
  host: {
    cpuCount: 8,
    availableParallelism: 8,
    totalMemoryBytes: 16 * 1024 ** 3,
    freeMemoryBytes: 8 * 1024 ** 3,
    loadAverage: [0, 0, 0],
  },
  next: { pid: 123, residentBytes: 1024 ** 3, cpuPercent: 10 },
  database: {
    activeConnections: 2,
    waitingConnections: 0,
    totalConnections: 10,
    maxConnections: 100,
    committed: 10,
    rolledBack: 0,
    blocksRead: 0,
    blocksHit: 100,
    deadlocks: 0,
    tempBytes: 0,
  },
  reminders: {
    due: 0,
    expiredLeases: 0,
    oldestDueAgeSeconds: null,
    sent: 0,
    failed: 0,
    deadLetter: 0,
  },
})

const samplesAt = (latency: number, n = 100, errors = 0): Record<string, OperationSamples> =>
  Object.fromEntries(
    WORKLOAD_MIX.map((op) => [
      op.id,
      { latenciesMs: Array.from({ length: n }, () => latency), errors },
    ]),
  )

describe('enterprise load profile definitions', () => {
  it('define 100, 500 and 1,000 users with a complete mix that sums to 100', () => {
    expect(() => assertProfilesWellFormed()).not.toThrow()
    expect(ENTERPRISE_LOAD_PROFILES.map((p) => p.concurrency)).toEqual([100, 500, 1000])
    expect(WORKLOAD_MIX.reduce((n, op) => n + op.weight, 0)).toBe(100)
    for (const group of REQUIRED_GROUPS)
      expect(
        WORKLOAD_MIX.some((op) => op.group === group),
        group,
      ).toBe(true)
    expect(p100.target).toBe('owned_workstation')
    expect([p500.target, p1000.target]).toEqual([
      'sized_disposable_environment',
      'sized_disposable_environment',
    ])
  })

  it('name only routes that exist in the application', () => {
    for (const op of WORKLOAD_MIX) {
      const file = resolve(__dirname, '../../app/api', op.route.replace(/^\/api\//, ''), 'route.ts')
      expect(existsSync(file), op.route).toBe(true)
    }
  })

  it('reject a malformed mix or profile set', () => {
    expect(() =>
      assertProfilesWellFormed(
        WORKLOAD_MIX.map((op, i) => (i === 0 ? { ...op, weight: op.weight + 1 } : op)),
      ),
    ).toThrow(/sum to exactly 100/)
    expect(() =>
      assertProfilesWellFormed(WORKLOAD_MIX.map((op, i) => (i === 0 ? { ...op, p99Ms: 1 } : op))),
    ).toThrow(/p99/)
    expect(() =>
      assertProfilesWellFormed(
        WORKLOAD_MIX.filter((op) => op.group !== 'search').map((op, i) =>
          i === 0 ? { ...op, weight: op.weight + 8 } : op,
        ),
      ),
    ).toThrow(/search/)
    expect(() =>
      assertProfilesWellFormed(WORKLOAD_MIX, ENTERPRISE_LOAD_PROFILES.slice(0, 2)),
    ).toThrow()
    expect(() =>
      assertProfilesWellFormed(WORKLOAD_MIX, [p100, p500, { ...p1000, maxErrorRate: 0.05 }]),
    ).toThrow(/error budget/)
  })

  it('split a stage total over operations exactly', () => {
    for (const total of [0, 1, 99, 12_345]) {
      expect(Object.values(requestsPerOperation(total)).reduce((a, b) => a + b, 0)).toBe(total)
    }
  })
})

describe('stage assessment', () => {
  it('passes only when every objective holds', () => {
    const ok = assessEnterpriseStage(p100, samplesAt(100), WORKLOAD_MIX.length * 100, 0)
    expect(ok.passed).toBe(true)
    expect(ok.failures).toEqual([])
  })

  it('fails on latency, errors, missing samples, low throughput and any boundary violation', () => {
    expect(
      assessEnterpriseStage(p100, samplesAt(5_000), WORKLOAD_MIX.length * 100, 0).failures.join(),
    ).toMatch(/exceeds/)
    expect(
      assessEnterpriseStage(
        p100,
        samplesAt(100, 100, 1),
        WORKLOAD_MIX.length * 100,
        0,
      ).failures.join(),
    ).toMatch(/error rate/)
    const missing = samplesAt(100)
    delete missing['steward.search.read']
    expect(assessEnterpriseStage(p100, missing, WORKLOAD_MIX.length * 100, 0).failures).toContain(
      'steward.search.read: no samples',
    )
    expect(
      assessEnterpriseStage(p100, samplesAt(100), WORKLOAD_MIX.length * 200, 0).failures.join(),
    ).toMatch(/throughput/)
    const leak = assessEnterpriseStage(p100, samplesAt(100), WORKLOAD_MIX.length * 100, 1)
    expect(leak.passed).toBe(false)
    expect(leak.failures).toContain('1 boundary violation(s)')
  })

  it('treats an empty run as a failure, never a pass', () => {
    const empty = assessEnterpriseStage(p100, {}, 1000, 0)
    expect(empty.passed).toBe(false)
    expect(empty.errorRate).toBe(1)
  })
})

describe('profile targets', () => {
  it('accept only an owned loopback origin', () => {
    expect(assertProfileTarget(p100, 'http://127.0.0.1:43123', capacity())).toBe(
      'http://127.0.0.1:43123',
    )
    for (const origin of [
      'https://staging.example.com',
      'http://10.0.0.4:3000',
      'http://127.0.0.1:80',
      'http://127.0.0.1:43123/api',
      'http://u:p@127.0.0.1:43123',
    ]) {
      expect(() => assertProfileTarget(p100, origin, capacity()), origin).toThrow()
    }
  })

  it('requires current measurements rather than a self-declared environment label at every size', () => {
    for (const profile of [p100, p500, p1000]) {
      expect(assertProfileTarget(profile, 'http://127.0.0.1:43123', capacity())).toBe(
        'http://127.0.0.1:43123',
      )
      expect(() =>
        assertProfileTarget(profile, 'http://127.0.0.1:43123', {
          ...capacity(),
          sampledAt: '2020-01-01T00:00:00Z',
        }),
      ).toThrow(/STALE/)
      expect(() =>
        assertProfileTarget(profile, 'http://127.0.0.1:43123', {
          ...capacity(),
          host: { ...capacity().host, freeMemoryBytes: 0 },
        }),
      ).toThrow(/RESERVE/)
      expect(() =>
        assertProfileTarget(profile, 'http://127.0.0.1:43123', {
          ...capacity(),
          database: { ...capacity().database, totalConnections: 100 },
        }),
      ).toThrow(/RESERVE/)
    }
  })
})

describe('host memory observation', () => {
  const sample = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Pages free:                                    33682.',
    'Pages active:                                 292268.',
    'Pages inactive:                               284450.',
    'Pages speculative:                              7210.',
    'Pages wired down:                             191316.',
  ].join('\n')

  it('counts reclaimable inactive and speculative pages with the free ones on macOS', async () => {
    const { darwinAvailableBytes } = await import('./enterprise-load-observations')
    expect(darwinAvailableBytes(sample)).toBe((33682 + 284450 + 7210) * 16384)
  })

  it('refuses a vm_stat answer it cannot read rather than reporting memory', async () => {
    const { darwinAvailableBytes } = await import('./enterprise-load-observations')
    expect(() => darwinAvailableBytes(sample.replace(/^Pages inactive.*$/m, ''))).toThrow('HOST_MEMORY_UNOBSERVED')
  })
})
