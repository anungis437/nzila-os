import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const helpers = {
    eq: () => ({}),
    and: () => ({}),
    or: () => ({}),
    gte: () => ({}),
    lte: () => ({}),
    isNotNull: () => ({}),
    desc: () => ({}),
  }
  const stub = new Proxy({}, { get: () => ({}) })
  const m = {
    auth: vi.fn(),
    claimsFindMany: vi.fn(() => [] as unknown[]),
    membersFindMany: vi.fn(() => [] as unknown[]),
    membersFindFirst: vi.fn(() => undefined as unknown),
    metricsFindMany: vi.fn(() => [] as unknown[]),
    metricsFindFirst: vi.fn(() => undefined as unknown),
    insertReturning: vi.fn(() => [{ id: 'row-1' }] as unknown[]),
    forecastLinearRegression: vi.fn(),
    generateEnsembleForecast: vi.fn(),
    detectTrend: vi.fn(),
    revalidatePath: vi.fn(),
    loggerError: vi.fn(),
    getOrganizationIdForUser: vi.fn(),
    audit: vi.fn(),
    execute: vi.fn(),
    insertValues: vi.fn(),
  }
  const q = (resultFn: () => unknown) => (opts: { where?: unknown; orderBy?: unknown }) => {
    if (opts && typeof opts.where === 'function')
      (opts.where as (...a: unknown[]) => unknown)(stub, helpers)
    if (opts && typeof opts.orderBy === 'function')
      (opts.orderBy as (...a: unknown[]) => unknown)(stub, helpers)
    return resultFn()
  }
  const fakeDb = {
    execute: m.execute,
    query: {
      claims: { findMany: q(() => m.claimsFindMany()), findFirst: q(() => m.claimsFindMany()) },
      organizationMembers: {
        findMany: q(() => m.membersFindMany()),
        findFirst: q(() => m.membersFindFirst()),
      },
      analyticsMetrics: {
        findMany: q(() => m.metricsFindMany()),
        findFirst: q(() => m.metricsFindFirst()),
      },
    },
    insert: () => ({ values: (value:unknown) => { m.insertValues(value); return { returning: () => m.insertReturning() } } }),
  }
  return { ...m, fakeDb }
})

vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: mocks.audit }))
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: (_ctx: unknown, cb: (db: unknown) => unknown) => cb(mocks.fakeDb),
}))
vi.mock('@/db/schema', () => ({
  analyticsMetrics: {},
  kpiConfigurations: {},
  mlPredictions: {},
  trendAnalyses: {},
}))
vi.mock('@/lib/ml/predictive-analytics', () => ({
  forecastLinearRegression: mocks.forecastLinearRegression,
  generateEnsembleForecast: mocks.generateEnsembleForecast,
  detectTrend: mocks.detectTrend,
}))
vi.mock('@nzila/platform-auth/entra/server', () => ({ auth: mocks.auth }))
vi.mock('next/cache', () => ({ revalidatePath: mocks.revalidatePath }))
vi.mock('@/lib/logger', () => ({ logger: { error: mocks.loggerError } }))

import {
  calculateMetrics as actualcalculateMetrics,
  generatePredictions as actualgeneratePredictions,
  detectMetricTrends as actualdetectMetricTrends,
  createKPI as actualcreateKPI,
  getAnalyticsMetrics as actualgetAnalyticsMetrics,
} from '../analytics-actions'

import { canonicalActionScope, ACTION_ORG } from './fixtures/canonical-action-scope'
import { UserRole } from '@/lib/auth/roles'
let fixtureRole = UserRole.STEWARD
async function inCanonicalFixture<T>(operation: () => Promise<T>) {
  const actor = await mocks.auth()
  return canonicalActionScope(operation, {
    userId: actor?.userId ?? 'missing-actor',
    role: fixtureRole,
    expiresAt: actor?.userId && actor?.orgId ? new Date(Date.now() + 60000) : new Date(0),
  })
}
const calculateMetrics = (...args: Parameters<typeof actualcalculateMetrics>) =>
  inCanonicalFixture(() => actualcalculateMetrics(...args))
const generatePredictions = (...args: Parameters<typeof actualgeneratePredictions>) =>
  inCanonicalFixture(() => actualgeneratePredictions(...args))
const detectMetricTrends = (...args: Parameters<typeof actualdetectMetricTrends>) =>
  inCanonicalFixture(() => actualdetectMetricTrends(...args))
const createKPI = (...args: Parameters<typeof actualcreateKPI>) =>
  inCanonicalFixture(() => actualcreateKPI(...args))
const getAnalyticsMetrics = (...args: Parameters<typeof actualgetAnalyticsMetrics>) =>
  inCanonicalFixture(() => actualgetAnalyticsMetrics(...args))

const baseMetric = (value: number) => ({
  periodStart: new Date('2024-01-01T00:00:00Z'),
  metricValue: String(value),
  metadata: {},
})

describe('analytics-actions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.UE_CANONICAL_BOOTSTRAP_V2 = '1'
    fixtureRole = UserRole.STEWARD
    mocks.auth.mockResolvedValue({ userId: 'user-1', orgId: ACTION_ORG })
    mocks.getOrganizationIdForUser.mockResolvedValue(ACTION_ORG)
    mocks.claimsFindMany.mockReturnValue([])
    mocks.membersFindMany.mockReturnValue([])
    mocks.membersFindFirst.mockReturnValue(undefined)
    mocks.metricsFindMany.mockReturnValue([])
    mocks.metricsFindFirst.mockReturnValue(undefined)
    mocks.insertReturning.mockReturnValue([{ id: 'row-1' }])
    mocks.audit.mockResolvedValue(undefined)
    mocks.execute.mockResolvedValue([{resolved_count:0,avg_days:null}])
  })

  describe('atomic audit', () => {
    it('calculateMetrics audits the stored metric on the same transaction and fails without the audit', async () => {
      const params = {
        metricType: 'claims_volume',
        metricName: 'Claims',
        periodType: 'monthly' as const,
        periodStart: new Date('2024-01-01'),
        periodEnd: new Date('2024-01-31'),
      }
      expect((await calculateMetrics(params)).success).toBe(true)
      expect(mocks.audit).toHaveBeenCalledWith(
        mocks.fakeDb,
        expect.objectContaining({
          organizationId: ACTION_ORG,
          userId: 'user-1',
          action: 'analytics.metric.calculate',
          resourceId: 'row-1',
        }),
      )

      mocks.audit.mockRejectedValueOnce(new Error('audit down'))
      const failed = await calculateMetrics(params)
      expect(failed.success).toBe(false)
      expect(failed.error).toMatch(
        /^Something went wrong\. Please try again\. \(reference [0-9a-f]{8}\)$/,
      )
      expect(failed.error).not.toContain('audit down')
      expect(mocks.loggerError).toHaveBeenCalled()
    })

    it('createKPI audits the stored configuration on the same transaction', async () => {
      await createKPI({
        name: 'K',
        metricType: 'claims_volume',
        dataSource: 'claims',
        calculation: {},
        visualizationType: 'line',
      })
      expect(mocks.audit).toHaveBeenCalledWith(
        mocks.fakeDb,
        expect.objectContaining({
          userId: 'user-1',
          action: 'analytics.kpi.create',
          resourceId: 'row-1',
        }),
      )
    })
  })

  describe('calculateMetrics', () => {
    const params = {
      metricType: 'claims_volume',
      metricName: 'Claims Volume',
      periodType: 'monthly' as const,
      periodStart: new Date('2024-02-01T00:00:00Z'),
      periodEnd: new Date('2024-02-28T00:00:00Z'),
    }

    it('calculates claims_volume metrics', async () => {
      mocks.claimsFindMany.mockReturnValue([{ claimId: 'c1', createdAt: new Date() }])
      const result = await calculateMetrics(params)
      expect(result).toMatchObject({ success: true })
    })

    it('detects an upward trend versus the previous period', async () => {
      mocks.claimsFindMany.mockReturnValue(
        Array.from({ length: 20 }, (_, i) => ({ claimId: `c${i}`, createdAt: new Date() })),
      )
      mocks.metricsFindFirst.mockReturnValue({ metricValue: '10' })
      const result = await calculateMetrics(params)
      expect(result.success).toBe(true)
    })

    it('detects a downward trend versus the previous period', async () => {
      mocks.claimsFindMany.mockReturnValue([{ claimId: 'c1', createdAt: new Date() }])
      mocks.metricsFindFirst.mockReturnValue({ metricValue: '100' })
      const result = await calculateMetrics(params)
      expect(result.success).toBe(true)
    })

    it('refuses to store an unmeasured resolution time as zero', async () => {
      const result = await calculateMetrics({ ...params, metricType: 'resolution_time' })
      expect(result).toMatchObject({success:false,error:expect.stringContaining('not measured')})
      expect(mocks.insertReturning).not.toHaveBeenCalled()
    })

    it('uses the actual final-closure aggregate for primary-origin matters', async () => {
      mocks.execute.mockResolvedValue([{resolved_count:2,avg_days:9}])
      const result = await calculateMetrics({ ...params, metricType:'resolution_time' })
      expect(result.success).toBe(true)
      expect(mocks.execute).toHaveBeenCalledOnce()
      expect(mocks.claimsFindMany).not.toHaveBeenCalled()
    })

    it('does not label a new closure basis stable against an old raw referral calculation', async () => {
      mocks.execute.mockResolvedValue([{resolved_count:2,avg_days:9}])
      mocks.metricsFindFirst.mockReturnValue({metricValue:'9',metadata:{}})
      expect((await calculateMetrics({...params,metricType:'resolution_time'})).success).toBe(true)
      expect(mocks.insertValues).toHaveBeenCalledWith(expect.objectContaining({comparisonValue:undefined,trend:null,metadata:{claimsResolved:2,caseMatterVersion:'ue-case-matter-v1',closureBasis:'actual_governed_matter_closure'}}))
    })

    it('compares actual closure metrics only when their calculation bases match', async () => {
      mocks.execute.mockResolvedValue([{resolved_count:2,avg_days:9}])
      mocks.metricsFindFirst.mockReturnValue({metricValue:'9',metadata:{caseMatterVersion:'ue-case-matter-v1',closureBasis:'actual_governed_matter_closure'}})
      expect((await calculateMetrics({...params,metricType:'resolution_time'})).success).toBe(true)
      expect(mocks.insertValues).toHaveBeenCalledWith(expect.objectContaining({comparisonValue:'9',trend:'stable'}))
    })

    it('handles member_growth metrics', async () => {
      mocks.membersFindMany.mockReturnValue([{ id: 'm1' }])
      const result = await calculateMetrics({ ...params, metricType: 'member_growth' })
      expect(result.success).toBe(true)
    })

    it('returns an error for an unsupported metric type', async () => {
      const result = await calculateMetrics({ ...params, metricType: 'nope' })
      expect(result).toMatchObject({ success: false })
    })

    it('refuses a missing canonical organization rather than selecting a metadata fallback', async () => {
      mocks.auth.mockResolvedValue({ userId: 'user-1', orgId: undefined })
      mocks.getOrganizationIdForUser.mockResolvedValueOnce('org-resolved')
      mocks.claimsFindMany.mockReturnValue([{ claimId: 'c1', createdAt: new Date() }])
      const result = await calculateMetrics(params)
      expect(result.success).toBe(false)
      expect(mocks.insertReturning).not.toHaveBeenCalled()
    })

    it('returns an error when unauthenticated', async () => {
      mocks.auth.mockResolvedValue({ userId: null, orgId: null })
      const result = await calculateMetrics(params)
      expect(result.success).toBe(false)
    })

    it('returns an error when the org id cannot be resolved', async () => {
      mocks.auth.mockResolvedValue({ userId: 'user-1', orgId: undefined })
      mocks.getOrganizationIdForUser.mockRejectedValueOnce(new Error('no verified organization'))
      const result = await calculateMetrics(params)
      expect(result.success).toBe(false)
    })
  })

  describe('generatePredictions', () => {
    const sevenMetrics = Array.from({ length: 7 }, (_, i) => baseMetric(i + 1))
    const prediction = {
      predictedValue: 5,
      confidenceInterval: { lower: 4, upper: 6 },
      confidenceScore: 0.9,
    }

    it('returns an error with insufficient history', async () => {
      mocks.metricsFindMany.mockReturnValue([baseMetric(1), baseMetric(2)])
      const result = await generatePredictions({ predictionType: 'claims_volume', periodsAhead: 3 })
      expect(result.success).toBe(false)
    })

    it('generates an ensemble forecast', async () => {
      mocks.metricsFindMany.mockReturnValue(sevenMetrics)
      mocks.generateEnsembleForecast.mockReturnValue([prediction])
      const result = await generatePredictions({ predictionType: 'claims_volume', periodsAhead: 1 })
      expect(result.success).toBe(true)
      expect(mocks.generateEnsembleForecast).toHaveBeenCalled()
    })

    it('generates a linear regression forecast', async () => {
      mocks.metricsFindMany.mockReturnValue(sevenMetrics)
      mocks.forecastLinearRegression.mockReturnValue([prediction])
      const result = await generatePredictions({
        predictionType: 'budget_forecast',
        periodsAhead: 1,
        modelName: 'linear_regression',
      })
      expect(result.success).toBe(true)
      expect(mocks.forecastLinearRegression).toHaveBeenCalled()
    })

    it('returns an error for an unsupported model', async () => {
      mocks.metricsFindMany.mockReturnValue(sevenMetrics)
      const result = await generatePredictions({
        predictionType: 'claims_volume',
        periodsAhead: 1,
        modelName: 'moving_average',
      })
      expect(result).toMatchObject({ success: false, error: 'Unsupported model' })
    })

    it('returns an error when unauthenticated', async () => {
      mocks.auth.mockResolvedValue({ userId: null })
      const result = await generatePredictions({ predictionType: 'claims_volume', periodsAhead: 1 })
      expect(result.success).toBe(false)
    })
  })

  describe('detectMetricTrends', () => {
    const sevenMetrics = Array.from({ length: 7 }, (_, i) => baseMetric(i + 1))

    it('returns an error with insufficient data', async () => {
      mocks.metricsFindMany.mockReturnValue([baseMetric(1)])
      const result = await detectMetricTrends({ metricType: 'claims_volume' })
      expect(result.success).toBe(false)
    })

    it('detects trends and generates insights/recommendations', async () => {
      mocks.metricsFindMany.mockReturnValue(sevenMetrics)
      mocks.detectTrend.mockReturnValue({
        detectedTrend: 'increasing',
        trendStrength: 0.8,
        anomalies: Array.from({ length: 6 }, () => ({ severity: 'critical' })),
        seasonalPattern: { period: 7, strength: 0.7 },
        correlations: [],
        confidence: 0.9,
      })
      const result = await detectMetricTrends({ metricType: 'claims_volume', daysBack: 60 })
      expect(result.success).toBe(true)
    })

    it('handles a stable trend with no anomalies or seasonality', async () => {
      mocks.metricsFindMany.mockReturnValue(sevenMetrics)
      mocks.detectTrend.mockReturnValue({
        detectedTrend: 'stable',
        trendStrength: 0.2,
        anomalies: [],
        seasonalPattern: null,
        correlations: [],
        confidence: 0.5,
      })
      const result = await detectMetricTrends({ metricType: 'claims_volume' })
      expect(result.success).toBe(true)
    })

    it('returns an error when unauthenticated', async () => {
      mocks.auth.mockResolvedValue({ userId: null })
      const result = await detectMetricTrends({ metricType: 'claims_volume' })
      expect(result.success).toBe(false)
    })
  })

  describe('createKPI', () => {
    const params = {
      name: 'My KPI',
      metricType: 'custom',
      dataSource: 'claims',
      calculation: {},
      visualizationType: 'line' as const,
    }

    it('creates a KPI with optional fields', async () => {
      const result = await createKPI({
        ...params,
        description: 'desc',
        targetValue: 10,
        warningThreshold: 5,
        criticalThreshold: 2,
        alertEnabled: true,
        alertRecipients: ['a@x.com'],
      })
      expect(result.success).toBe(true)
    })

    it('creates a KPI with defaults applied', async () => {
      const result = await createKPI(params)
      expect(result.success).toBe(true)
    })

    it('returns an error when unauthenticated', async () => {
      mocks.auth.mockResolvedValue({ userId: null })
      const result = await createKPI(params)
      expect(result.success).toBe(false)
    })
  })

  describe('getAnalyticsMetrics', () => {
    it('returns metrics applying all filters', async () => {
      mocks.metricsFindMany.mockReturnValue([baseMetric(1)])
      const result = await getAnalyticsMetrics({
        metricType: 'claims_volume',
        periodType: 'monthly',
        startDate: new Date('2024-01-01T00:00:00Z'),
        endDate: new Date('2024-02-01T00:00:00Z'),
        limit: 10,
      })
      expect(result.success).toBe(true)
    })

    it('redacts historical claim identifiers and arbitrary private metadata from member metric reads', async () => {
      mocks.metricsFindMany.mockReturnValue([
        {
          id: 'm1',
          metricType: 'claims_volume',
          metricValue: '3',
          metadata: { claimIds: ['case-secret'], note: 'private' },
        },
        {
          id: 'm2',
          metricType: 'resolution_time',
          metricValue: '5.0',
          metadata: { claimsResolved: 2, claimIds: ['other-secret'] },
        },
        {
          id: 'm3',
          metricType: 'custom',
          metricValue: '9',
          metadata: { memberEmail: 'private@example.invalid' },
        },
      ])
      const result = await getAnalyticsMetrics({})
      expect(result.success).toBe(true)
      const metrics = result.metrics ?? []
      expect(metrics.map((metric) => metric.metadata)).toEqual([
        { claimsCount: 3 },
        { claimsResolved: 2 },
        {},
      ])
      expect(JSON.stringify(metrics)).not.toContain('case-secret')
      expect(JSON.stringify(metrics)).not.toContain('other-secret')
      expect(JSON.stringify(metrics)).not.toContain('private@example.invalid')
    })

    it('returns metrics with no filters', async () => {
      const result = await getAnalyticsMetrics({})
      expect(result.success).toBe(true)
    })

    it('returns an error when unauthenticated', async () => {
      mocks.auth.mockResolvedValue({ userId: null, orgId: undefined })
      mocks.membersFindFirst.mockReturnValue(undefined)
      const result = await getAnalyticsMetrics({})
      expect(result.success).toBe(false)
    })
  })
})

afterEach(() => {
  delete process.env.UE_CANONICAL_BOOTSTRAP_V2
})

describe('analytics direct-action authority boundary', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    process.env.UE_CANONICAL_BOOTSTRAP_V2 = '1'
    fixtureRole = UserRole.MEMBER
    mocks.auth.mockResolvedValue({ userId: 'user-1', orgId: ACTION_ORG })
  })
  it('denies every direct analytics mutation for an ordinary member before queries or model calls', async () => {
    const results = await Promise.all([
      calculateMetrics({
        metricType: 'claims_volume',
        metricName: 'Claims',
        periodType: 'monthly',
        periodStart: new Date(),
        periodEnd: new Date(),
      }),
      generatePredictions({ predictionType: 'claims_volume' }),
      detectMetricTrends({ metricType: 'claims_volume' }),
      createKPI({
        name: 'Claims',
        metricType: 'claims_volume',
        dataSource: 'claims',
        calculation: {},
        visualizationType: 'line',
      }),
    ])
    expect(results.every((result) => !result.success)).toBe(true)
    expect(mocks.claimsFindMany).not.toHaveBeenCalled()
    expect(mocks.metricsFindMany).not.toHaveBeenCalled()
    expect(mocks.insertReturning).not.toHaveBeenCalled()
    expect(mocks.audit).not.toHaveBeenCalled()
    expect(mocks.forecastLinearRegression).not.toHaveBeenCalled()
  })
  it('refuses a caller-supplied foreign organization before analytics disclosure', async () => {
    expect(
      await getAnalyticsMetrics({ expectedOrganizationId: '22222222-2222-4222-8222-222222222222' }),
    ).toMatchObject({ success: false })
    expect(mocks.metricsFindMany).not.toHaveBeenCalled()
  })
})
