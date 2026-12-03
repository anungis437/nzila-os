/**
 * Enterprise concurrency profiles (SEC-08): 100, 500 and 1,000 concurrent authenticated users, against the synthetic national dataset
 * (scripts/provisioning/synthetic-dataset.ts, `national` profile: 12,500 members, 5,000 cases, 22 branches).
 *
 * These definitions and their SLO thresholds were written before any run. They extend the existing harness
 * (./authenticated-casework-load.ts), which covers one operation (case read) at concurrency 1 and 5, and reuse its owned-origin guard and
 * percentile. A profile may run only against an owned loopback origin backed by a disposable native clone; shared, staging and production
 * targets are refused, and there is no override. The thresholds are proposals awaiting approval; they are not measurements.
 *
 * Workload mix: a weighted set of operations that represents a working day in a national structure with many branches. Weights are
 * percent of requests and sum to exactly 100. Each operation names the route it exercises, its persona, whether it reads or writes, and its
 * own latency objective; writes carry audit and authority checks and get a looser objective than reads.
 *
 * A stage passes only if all of these hold: every operation with samples meets its p95 and p99; the overall error rate is within the
 * profile's limit; the scheduled-throughput ratio is met; and there are zero boundary violations (a response that names another tenant's,
 * branch's or member's resource fails the stage at any rate).
 */
import assert from 'node:assert/strict'
import { assertOwnedLocalOrigin, percentile } from './authenticated-casework-load'
import { assertObservedCapacity, type CapacityObservation } from './enterprise-load-observations'

export type LoadPersona = 'member' | 'steward' | 'branch_admin' | 'national_staff'
export type OperationGroup =
  | 'member_read'
  | 'member_intake'
  | 'steward_case_list'
  | 'steward_case_detail'
  | 'steward_case_update'
  | 'admin'
  | 'search'

export interface WorkloadOperation {
  id: string
  group: OperationGroup
  route: string
  method: 'GET' | 'POST' | 'PATCH'
  persona: LoadPersona
  kind: 'read' | 'write'
  /** Percent of all requests in a stage. */
  weight: number
  p95Ms: number
  p99Ms: number
}

export interface EnterpriseLoadProfile {
  id: 'enterprise-100' | 'enterprise-500' | 'enterprise-1000'
  concurrency: 100 | 500 | 1000
  rampSeconds: number
  steadySeconds: number
  /** Think time between one virtual user's requests, uniform within the range. */
  thinkTimeMs: readonly [number, number]
  datasetProfile: 'national'
  maxErrorRate: number
  minScheduledThroughputRatio: number
  maxBoundaryViolations: 0
  /** Where it may run. 100 fits an owned workstation; 500 and 1,000 need a sized disposable environment. */
  target: 'owned_workstation' | 'sized_disposable_environment'
}

export const WORKLOAD_MIX: readonly WorkloadOperation[] = Object.freeze([
  {
    id: 'member.own-case.read',
    group: 'member_read',
    route: '/api/cases/[caseId]',
    method: 'GET',
    persona: 'member',
    kind: 'read',
    weight: 18,
    p95Ms: 500,
    p99Ms: 1500,
  },
  {
    id: 'member.dashboard-stats.read',
    group: 'member_read',
    route: '/api/dashboard/stats',
    method: 'GET',
    persona: 'member',
    kind: 'read',
    weight: 12,
    p95Ms: 600,
    p99Ms: 1500,
  },
  {
    id: 'member.case-intake.write',
    group: 'member_intake',
    route: '/api/cases/intake',
    method: 'POST',
    persona: 'member',
    kind: 'write',
    weight: 3,
    p95Ms: 1200,
    p99Ms: 3000,
  },
  {
    id: 'steward.case-list.read',
    group: 'steward_case_list',
    route: '/api/cases',
    method: 'GET',
    persona: 'steward',
    kind: 'read',
    weight: 18,
    p95Ms: 800,
    p99Ms: 2000,
  },
  {
    id: 'steward.case-detail.read',
    group: 'steward_case_detail',
    route: '/api/cases/[caseId]',
    method: 'GET',
    persona: 'steward',
    kind: 'read',
    weight: 14,
    p95Ms: 500,
    p99Ms: 1500,
  },
  {
    id: 'steward.deadlines.read',
    group: 'steward_case_detail',
    route: '/api/deadlines/upcoming',
    method: 'GET',
    persona: 'steward',
    kind: 'read',
    weight: 6,
    p95Ms: 700,
    p99Ms: 2000,
  },
  {
    id: 'steward.case-note.write',
    group: 'steward_case_update',
    route: '/api/cases/[caseId]/notes',
    method: 'POST',
    persona: 'steward',
    kind: 'write',
    weight: 6,
    p95Ms: 1000,
    p99Ms: 2500,
  },
  {
    id: 'steward.case-update.write',
    group: 'steward_case_update',
    route: '/api/cases/[caseId]',
    method: 'PATCH',
    persona: 'steward',
    kind: 'write',
    weight: 4,
    p95Ms: 1000,
    p99Ms: 2500,
  },
  {
    id: 'branch-admin.member-roster.read',
    group: 'admin',
    route: '/api/members',
    method: 'GET',
    persona: 'branch_admin',
    kind: 'read',
    weight: 6,
    p95Ms: 900,
    p99Ms: 2500,
  },
  {
    id: 'national.organization-analytics.read',
    group: 'admin',
    route: '/api/organizations/[id]/analytics',
    method: 'GET',
    persona: 'national_staff',
    kind: 'read',
    weight: 2,
    p95Ms: 1200,
    p99Ms: 3000,
  },
  {
    id: 'national.branch-rollup.read',
    group: 'admin',
    route: '/api/organizations/[id]/children',
    method: 'GET',
    persona: 'national_staff',
    kind: 'read',
    weight: 3,
    p95Ms: 1200,
    p99Ms: 3000,
  },
  {
    id: 'steward.search.read',
    group: 'search',
    route: '/api/search/universal',
    method: 'GET',
    persona: 'steward',
    kind: 'read',
    weight: 8,
    p95Ms: 1000,
    p99Ms: 2500,
  },
])

export const ENTERPRISE_LOAD_PROFILES: readonly EnterpriseLoadProfile[] = Object.freeze([
  {
    id: 'enterprise-100',
    concurrency: 100,
    rampSeconds: 60,
    steadySeconds: 600,
    thinkTimeMs: [1000, 5000],
    datasetProfile: 'national',
    maxErrorRate: 0.001,
    minScheduledThroughputRatio: 0.95,
    maxBoundaryViolations: 0,
    target: 'owned_workstation',
  },
  {
    id: 'enterprise-500',
    concurrency: 500,
    rampSeconds: 180,
    steadySeconds: 900,
    thinkTimeMs: [1000, 5000],
    datasetProfile: 'national',
    maxErrorRate: 0.005,
    minScheduledThroughputRatio: 0.95,
    maxBoundaryViolations: 0,
    target: 'sized_disposable_environment',
  },
  {
    id: 'enterprise-1000',
    concurrency: 1000,
    rampSeconds: 300,
    steadySeconds: 900,
    thinkTimeMs: [1000, 5000],
    datasetProfile: 'national',
    maxErrorRate: 0.01,
    minScheduledThroughputRatio: 0.9,
    maxBoundaryViolations: 0,
    target: 'sized_disposable_environment',
  },
])

export const REQUIRED_GROUPS: readonly OperationGroup[] = [
  'member_read',
  'member_intake',
  'steward_case_list',
  'steward_case_detail',
  'steward_case_update',
  'admin',
  'search',
]

/** Validates the definitions; a runner calls it before it starts. */
export function assertProfilesWellFormed(
  mix: readonly WorkloadOperation[] = WORKLOAD_MIX,
  profiles: readonly EnterpriseLoadProfile[] = ENTERPRISE_LOAD_PROFILES,
): void {
  assert.equal(
    mix.reduce((n, op) => n + op.weight, 0),
    100,
    'workload weights must sum to exactly 100',
  )
  assert.equal(new Set(mix.map((op) => op.id)).size, mix.length, 'operation ids must be unique')
  for (const group of REQUIRED_GROUPS)
    assert.ok(
      mix.some((op) => op.group === group),
      `the mix must include ${group}`,
    )
  for (const op of mix) {
    assert.ok(
      Number.isInteger(op.weight) && op.weight > 0,
      `${op.id}: weight must be a positive integer`,
    )
    assert.ok(op.p95Ms > 0 && op.p99Ms >= op.p95Ms, `${op.id}: p99 must be at least p95`)
    assert.equal(op.kind === 'write', op.method !== 'GET', `${op.id}: kind and method disagree`)
  }
  assert.deepEqual(
    profiles.map((p) => p.concurrency),
    [100, 500, 1000],
    'profiles must be 100, 500 and 1,000',
  )
  for (const p of profiles) {
    assert.equal(p.maxBoundaryViolations, 0)
    assert.ok(p.maxErrorRate > 0 && p.maxErrorRate <= 0.01, `${p.id}: error budget out of range`)
    assert.ok(
      p.minScheduledThroughputRatio >= 0.9 && p.minScheduledThroughputRatio <= 1,
      `${p.id}: throughput ratio out of range`,
    )
    assert.ok(p.steadySeconds >= 600, `${p.id}: steady state must last at least ten minutes`)
    assert.ok(
      p.thinkTimeMs[0] > 0 && p.thinkTimeMs[1] >= p.thinkTimeMs[0],
      `${p.id}: think time range invalid`,
    )
  }
}

/** Splits a stage's request total over operations by largest remainder, so the parts sum exactly. */
export function requestsPerOperation(
  totalRequests: number,
  mix: readonly WorkloadOperation[] = WORKLOAD_MIX,
): Record<string, number> {
  assert.ok(
    Number.isInteger(totalRequests) && totalRequests >= 0,
    'total must be a non-negative integer',
  )
  const exact = mix.map((op) => (totalRequests * op.weight) / 100)
  const parts = exact.map(Math.floor)
  let remaining = totalRequests - parts.reduce((a, b) => a + b, 0)
  const order = exact
    .map((v, i) => ({ i, r: v - Math.floor(v) }))
    .sort((a, b) => b.r - a.r || a.i - b.i)
  for (let k = 0; remaining > 0; k++, remaining--) parts[order[k].i]++
  return Object.fromEntries(mix.map((op, i) => [op.id, parts[i]]))
}

export interface OperationSamples {
  latenciesMs: readonly number[]
  errors: number
}

export interface EnterpriseStageAssessment {
  profile: EnterpriseLoadProfile['id']
  passed: boolean
  errorRate: number
  scheduledThroughputRatio: number
  boundaryViolations: number
  operations: Record<
    string,
    { requests: number; p95Ms: number; p99Ms: number; withinObjective: boolean }
  >
  failures: string[]
}

/** Applies a profile's SLOs to measured samples. The thresholds come only from the definitions above; nothing relaxes them. */
export function assessEnterpriseStage(
  profile: EnterpriseLoadProfile,
  samples: Readonly<Record<string, OperationSamples>>,
  scheduledRequests: number,
  boundaryViolations: number,
  mix: readonly WorkloadOperation[] = WORKLOAD_MIX,
): EnterpriseStageAssessment {
  const failures: string[] = []
  const operations: EnterpriseStageAssessment['operations'] = {}
  let requests = 0
  let errors = 0
  for (const op of mix) {
    const s = samples[op.id] ?? { latenciesMs: [], errors: 0 }
    const sorted = [...s.latenciesMs].sort((a, b) => a - b)
    const p95Ms = percentile(sorted, 0.95)
    const p99Ms = percentile(sorted, 0.99)
    const withinObjective = sorted.length > 0 && p95Ms <= op.p95Ms && p99Ms <= op.p99Ms
    if (!sorted.length) failures.push(`${op.id}: no samples`)
    else if (!withinObjective)
      failures.push(
        `${op.id}: p95 ${Math.round(p95Ms)} ms / p99 ${Math.round(p99Ms)} ms exceeds ${op.p95Ms}/${op.p99Ms} ms`,
      )
    operations[op.id] = { requests: sorted.length, p95Ms, p99Ms, withinObjective }
    requests += sorted.length
    errors += s.errors
  }
  const errorRate = requests ? errors / requests : 1
  const scheduledThroughputRatio = scheduledRequests > 0 ? requests / scheduledRequests : 0
  if (errorRate > profile.maxErrorRate)
    failures.push(`error rate ${errorRate} exceeds ${profile.maxErrorRate}`)
  if (scheduledThroughputRatio < profile.minScheduledThroughputRatio)
    failures.push(
      `scheduled throughput ratio ${scheduledThroughputRatio.toFixed(3)} below ${profile.minScheduledThroughputRatio}`,
    )
  if (boundaryViolations > profile.maxBoundaryViolations)
    failures.push(`${boundaryViolations} boundary violation(s)`)
  return {
    profile: profile.id,
    passed: failures.length === 0,
    errorRate,
    scheduledThroughputRatio,
    boundaryViolations,
    operations,
    failures,
  }
}

/** The runner collects current host/Next/database observations itself. An environment label cannot authorize a stage. */
export function assertProfileTarget(
  profile: EnterpriseLoadProfile,
  origin: string,
  capacity: CapacityObservation,
): string {
  const base = assertOwnedLocalOrigin(origin)
  assertObservedCapacity(profile.concurrency, capacity)
  return base
}
