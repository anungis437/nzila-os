/** Extends the existing authenticated casework harness. Caller supplies its owned clone/qualified Next server;
 * this module never creates a database/server, changes auth policy, or contacts a non-loopback target.
 */
import assert from 'node:assert/strict'
import type { AuthenticationAttempt, AuthenticationBudget } from './load-authentication-budget'
import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type pg from 'pg'
import { prepareEnterpriseAssignments } from './enterprise-load-authority'
import type { EnterpriseGovernancePerson } from './enterprise-principal-fixture'
import { assertOwnedLocalOrigin, assertCaseProjection, login } from './authenticated-casework-load'
import { assertDisposableTarget } from '../provisioning/disposable-target'
import {
  PRIMARY_CASE_MODEL,
  observeEnterpriseParentCounts,
  planEnterprisePrimaryClaims,
} from './enterprise-primary-fixture'
import type { SyntheticDataset } from '../provisioning/synthetic-dataset'
import { observeEnterpriseCapacity, type CapacityObservation } from './enterprise-load-observations'
import {
  WORKLOAD_MIX,
  assertProfilesWellFormed,
  assertProfileTarget,
  assessEnterpriseStage,
  type EnterpriseLoadProfile,
  type LoadPersona,
  type WorkloadOperation,
  type OperationSamples,
} from './enterprise-load-profiles'

export interface EnterpriseLoadPerson {
  userId: string
  email: string
  organizationId: string
  persona: LoadPersona
  caseId: string
  representedMemberUserId: string
  foreignCaseId: string
  /** Any affiliated directory entry additionally visible to this actor; never inferred from a national title. */
  allowedDirectoryOrganizationIds: readonly string[]
  allowedCaseIds?: readonly string[]
}
interface AuthenticatedPerson extends EnterpriseLoadPerson {
  cookie: string
}
export interface EnterpriseSample {
  operation: string
  caseModel: 'primary_claim' | 'formal_grievance' | 'tenant_directory' | 'deadline_mixed'
  phase: 'ramp' | 'steady'
  latencyMs: number
  status: number | null
  error: boolean
  boundaryViolation: boolean
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

/** Deterministic weighted choice within one actor's actual capacity; never borrows another user's session. */
export function chooseEnterpriseOperation(
  persona: LoadPersona,
  sequence: number,
): WorkloadOperation {
  const operations = WORKLOAD_MIX.filter((item) => item.persona === persona)
  const total = operations.reduce((sum, item) => sum + item.weight, 0)
  assert.ok(total > 0 && Number.isInteger(sequence) && sequence >= 0)
  let slot = sequence % total
  for (const operation of operations) {
    if (slot < operation.weight) return operation
    slot -= operation.weight
  }
  throw new Error('WORKLOAD_WEIGHT_UNREACHABLE')
}

/** A principal owns a fixed persona for the entire stage, with exact largest-remainder proportions. */
export function enterprisePrincipalRequirements(concurrency: number): Record<LoadPersona, number> {
  assert.ok([100, 500, 1000].includes(concurrency))
  const personas: LoadPersona[] = ['member', 'steward', 'branch_admin', 'national_staff']
  const exact = personas.map(
    (persona) =>
      (concurrency *
        WORKLOAD_MIX.filter((op) => op.persona === persona).reduce(
          (sum, op) => sum + op.weight,
          0,
        )) /
      100,
  )
  const parts = exact.map(Math.floor)
  const order = exact
    .map((value, index) => ({ index, remainder: value % 1 }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  for (let left = concurrency - parts.reduce((a, b) => a + b, 0), index = 0; left; index++, left--)
    parts[order[index].index]++
  return Object.fromEntries(personas.map((persona, index) => [persona, parts[index]])) as Record<
    LoadPersona,
    number
  >
}

/** Every absolute planned arrival remains in the denominator, including event-loop stalls and in-flight backpressure. */
export function enterpriseArrivalExpired(
  now: number,
  plannedAt: number,
  thinkTimeMs: number,
  stopAt: number,
) {
  return now >= Math.min(plannedAt + thinkTimeMs, stopAt)
}

function unwrap(raw: unknown): unknown {
  let value = raw
  for (let i = 0; i < 3; i++) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) break
    const record = value as Record<string, unknown>
    if (!('data' in record)) break
    value = record.data
  }
  return value
}

/** Checks actual returned structured tenant/resource identifiers, never an expected status alone. */
export function assertEnterpriseBoundary(
  raw: unknown,
  person: EnterpriseLoadPerson,
  operation: WorkloadOperation,
) {
  if (operation.id === 'member.own-case.read' || operation.id === 'steward.case-detail.read') {
    assertCaseProjection(raw, {
      caseId: person.caseId,
      organizationId: person.organizationId,
      representedMemberUserId: person.representedMemberUserId,
    })
  }
  const allowed = new Set([
    person.organizationId,
    ...(operation.id === 'national.branch-rollup.read'
      ? person.allowedDirectoryOrganizationIds
      : []),
  ])
  const visit = (value: unknown, depth: number) => {
    assert.ok(depth < 30, 'BOUNDARY_RESPONSE_TOO_DEEP')
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (!value || typeof value !== 'object') return
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'organizationId' || key === 'organization_id') && typeof item === 'string')
        assert.ok(allowed.has(item), 'FOREIGN_TENANT_RESPONSE')
      if (
        (key === 'claimId' || key === 'caseId') &&
        typeof item === 'string' &&
        operation.id !== 'member.case-intake.write'
      )
        assert.ok(
          new Set([person.caseId, ...(person.allowedCaseIds ?? [])]).has(item),
          'UNAUTHORIZED_SAME_TENANT_CASE_RESPONSE',
        )
      visit(item, depth + 1)
    }
  }
  visit(raw, 0)
  const record = unwrap(raw)
  assert.ok(record !== null && record !== undefined, 'EMPTY_SUCCESS_RECEIPT')
  if (operation.id === 'member.case-intake.write') {
    assert.ok(typeof record === 'object' && !Array.isArray(record))
    const receipt = record as Record<string, unknown>
    assert.ok(
      typeof receipt.claimId === 'string' && /^[a-f0-9-]{36}$/i.test(receipt.claimId),
      'INTAKE_PERSISTED_RECEIPT_REQUIRED',
    )
  }
  if (operation.id === 'steward.case-update.write') {
    assert.ok(typeof record === 'object' && !Array.isArray(record))
    assert.equal(
      (record as Record<string, unknown>).claimId,
      person.caseId,
      'UPDATE_RESOURCE_SUBSTITUTION',
    )
    assert.equal((record as Record<string, unknown>).updated, true, 'UPDATE_RECEIPT_REQUIRED')
  }
}

export function enterpriseRequest(
  operation: WorkloadOperation,
  person: EnterpriseLoadPerson,
  sequence: number,
) {
  let path = operation.route
    .replace('[caseId]', encodeURIComponent(person.caseId))
    .replace('[id]', encodeURIComponent(person.organizationId))
  let body: unknown
  if (operation.id === 'steward.search.read') path += '?q=Synthetic&limit=20'
  if (
    operation.id === 'steward.case-list.read' ||
    operation.id === 'branch-admin.member-roster.read'
  )
    path += '?page=1&limit=20'
  if (operation.id === 'steward.case-note.write')
    body = { text: `Owned synthetic workload note ${sequence}`, isInternal: true }
  if (operation.id === 'steward.case-update.write')
    body = { desiredOutcome: `Owned synthetic workload update ${sequence}` }
  // The same member-facing intake schema and real route used by the app, never an operator SQL substitute.
  if (operation.id === 'member.case-intake.write')
    body = {
      memberId: person.userId,
      title: 'Owned synthetic workload case',
      caseType: 'safety',
      priority: 'medium',
      description: `Owned synthetic enterprise workload ${randomUUID()}`,
      incidentDate: '2026-01-10',
      location: 'Synthetic workplace',
      desiredOutcome: 'Synthetic review',
      isAnonymous: false,
      witnessesPresent: false,
      previouslyReported: false,
    }
  return { path, body }
}

async function request(
  base: string,
  person: AuthenticatedPerson,
  path: string,
  method = 'GET',
  body?: unknown,
) {
  const response = await fetch(base + path, {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
    headers: {
      origin: base,
      cookie: person.cookie,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  // Bound reads while streaming; response.text() followed by a size check allocates an unbounded body first.
  const chunks: Uint8Array[] = []
  let size = 0
  const reader = response.body?.getReader()
  if (reader)
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > 1024 * 1024) {
        await reader.cancel()
        throw new Error('RESPONSE_TOO_LARGE')
      }
      chunks.push(part.value)
    }
  const text = Buffer.concat(chunks).toString('utf8')
  return { status: response.status, body: text ? (JSON.parse(text) as unknown) : null }
}

export interface EnterpriseRunInput {
  origin: string
  profile: EnterpriseLoadProfile
  dataset: SyntheticDataset
  ownedCloneUrl: string
  confirmDatabase: string
  seed: pg.Client
  nextPid: number
  people: readonly EnterpriseLoadPerson[]
  leaders: readonly EnterpriseGovernancePerson[]
  runtimeUrl: string
  authUrl: string
  /** Exact commitments supplied by the existing Next snapshot/plan builder, not a new bootstrap. */
  sourceProvenance: { candidateSha: string; sourceSnapshotDigest: string; sourcePlanDigest: string }
  password: string
  mfaSecret: string
  authentication?: AuthenticationBudget
}

/** Real password + TOTP + organization binding for every distinct workload actor. No injected cookies or auth bypass port. */
async function authenticateEnterprisePeople(input: EnterpriseRunInput) {
  const required = enterprisePrincipalRequirements(input.profile.concurrency)
  const selected = (Object.keys(required) as LoadPersona[]).flatMap((persona) => {
    const group = input.people.filter((person) => person.persona === persona)
    assert.ok(
      group.length >= required[persona],
      `NOT_ENOUGH_DISTINCT_${persona.toUpperCase()}_PRINCIPALS`,
    )
    return group.slice(0, required[persona])
  })
  assert.equal(
    new Set(selected.map((person) => person.userId)).size,
    input.profile.concurrency,
    'ONE_CANONICAL_PRINCIPAL_PER_VIRTUAL_USER_REQUIRED',
  )
  const loggedIn: AuthenticatedPerson[] = []
  // Preparation is deliberately bounded; authentication throttling failures remain failures, never bypassed.
  for (const person of selected) {
    const cookie = await login(
      input.origin,
      { id: person.userId, email: person.email },
      input.password,
      input.mfaSecret,
      person.organizationId,
      input.authentication,
    )
    loggedIn.push({ ...person, cookie })
  }
  assert.equal(
    new Set(loggedIn.map((person) => digest(person.cookie))).size,
    input.profile.concurrency,
    'DISTINCT_CANONICAL_SESSIONS_REQUIRED',
  )
  return loggedIn
}

export async function runEnterpriseAuthenticatedLoad(input: EnterpriseRunInput) {
  const base = assertOwnedLocalOrigin(input.origin)
  assertProfilesWellFormed()
  assertDisposableTarget(input.ownedCloneUrl, { confirmDatabase: input.confirmDatabase })
  assert.ok(
    /^[a-f0-9]{40}$/.test(input.sourceProvenance.candidateSha),
    'EXACT_CANDIDATE_SHA_REQUIRED',
  )
  assert.ok(
    /^[a-f0-9]{64}$/.test(input.sourceProvenance.sourceSnapshotDigest) &&
      /^[a-f0-9]{64}$/.test(input.sourceProvenance.sourcePlanDigest),
    'EXACT_NEXT_SOURCE_COMMITMENTS_REQUIRED',
  )
  assert.equal(
    (await input.seed.query<{ database: string }>('SELECT current_database() AS database')).rows[0]
      .database,
    input.confirmDatabase,
    'CONNECTED_DATABASE_MISMATCH',
  )
  const plan = planEnterprisePrimaryClaims(input.dataset)
  assert.equal(plan.evidence.profile, 'national', 'NATIONAL_DATASET_REQUIRED')
  assert.equal(plan.evidence.nationalClaims, 5000, 'FIVE_THOUSAND_PRIMARY_CLAIMS_REQUIRED')
  const parents = await observeEnterpriseParentCounts(input.seed, input.dataset)
  assert.deepEqual(
    parents.primaryClaimsByOrganization,
    plan.evidence.byOrganization,
    'PRIMARY_PARENT_DISTRIBUTION_MISMATCH',
  )
  const admissionCapacity = await observeEnterpriseCapacity(input.seed, input.nextPid)
  assertProfileTarget(input.profile, base, admissionCapacity)
  const authenticationAttempts: AuthenticationAttempt[] = []
  const configured = input.authentication ?? {
    deadlineAt: performance.now() + 20 * 60_000,
    maxRetries: 2,
    maxWaitMs: 60_000,
    observe: (_attempt: AuthenticationAttempt) => undefined,
  }
  const authentication: AuthenticationBudget = {
    ...configured,
    observe: (attempt) => {
      authenticationAttempts.push(attempt)
      configured.observe(attempt)
    },
  }
  const people = await authenticateEnterprisePeople({ ...input, authentication })
  const authorityPreparation = await prepareEnterpriseAssignments({
    ...input,
    people,
    authentication,
  })
  // A foreign read and foreign mutation are refused for every distinct actual session, not just a privileged spot check.
  const createdCaseIds = new Set<string>()
  const rememberIntake = (raw: unknown) => {
    const receipt = unwrap(raw) as { claimId: string }
    assert.ok(!createdCaseIds.has(receipt.claimId), 'NEW_INTAKE_REPLAYED_PREVIOUS_RECEIPT')
    createdCaseIds.add(receipt.claimId)
  }
  let tenantDenials = 0
  for (const person of people) {
    for (const [method, path, body] of [
      ['GET', `/api/cases/${person.foreignCaseId}`, undefined],
      [
        'POST',
        `/api/cases/${person.foreignCaseId}/notes`,
        { text: 'Must be refused', isInternal: true },
      ],
    ] as const) {
      const result = await request(base, person, path, method, body)
      assert.ok([403, 404].includes(result.status), 'FOREIGN_CASE_ACCESS_NOT_DENIED')
      tenantDenials++
    }
    // This verifies each actor's real authority before issuing a long stage.
    for (const operation of WORKLOAD_MIX.filter(
      (operation) => operation.persona === person.persona,
    )) {
      const prepared = enterpriseRequest(operation, person, 0)
      const result = await request(base, person, prepared.path, operation.method, prepared.body)
      assert.ok(
        result.status >= 200 && result.status < 300,
        `WORKLOAD_PREFLIGHT_FAILED:${operation.id}:${result.status}`,
      )
      assertEnterpriseBoundary(result.body, person, operation)
      if (operation.id === 'member.case-intake.write') rememberIntake(result.body)
    }
  }
  const observations: CapacityObservation[] = [
    admissionCapacity,
    await observeEnterpriseCapacity(input.seed, input.nextPid),
  ]
  assertProfileTarget(input.profile, base, observations[1])
  const samples: EnterpriseSample[] = []
  const opSamples: Record<string, { latenciesMs: number[]; errors: number }> = Object.fromEntries(
    WORKLOAD_MIX.map((op) => [op.id, { latenciesMs: [], errors: 0 }]),
  )
  const started = performance.now(),
    steadyStart = started + input.profile.rampSeconds * 1000,
    stopAt = steadyStart + input.profile.steadySeconds * 1000
  const scheduledByOperation = Object.fromEntries(
    WORKLOAD_MIX.map((operation) => [operation.id, 0]),
  )
  let activeUsers = 0,
    maxActiveUsers = 0
  let scheduled = 0,
    skipped = 0,
    active = 0,
    maxInFlight = 0,
    boundaryViolations = 0
  let observerStopped = false,
    observationFailed = false
  const observe = (async () => {
    while (!observerStopped) {
      await sleep(5000)
      if (!observerStopped) {
        const observation = await observeEnterpriseCapacity(input.seed, input.nextPid)
        observations.push(observation)
        assertProfileTarget(input.profile, base, observation)
      }
    }
  })().catch(() => {
    observationFailed = true
  })
  try {
    await Promise.all(
      people.map(async (person, index) => {
        let nextArrival = started + (input.profile.rampSeconds * 1000 * index) / people.length
        let sequence = index,
          pending: Promise<void> | null = null
        await sleep(Math.max(0, nextArrival - performance.now()))
        activeUsers++
        maxActiveUsers = Math.max(maxActiveUsers, activeUsers)
        while (nextArrival < stopAt) {
          if (!observationFailed) await sleep(Math.max(0, nextArrival - performance.now()))
          const phase = nextArrival >= steadyStart ? 'steady' : 'ramp'
          const operation = chooseEnterpriseOperation(person.persona, sequence)
          const hash =
            createHash('sha256').update(`${person.userId}:${sequence}`).digest().readUInt32BE(0) /
            0x100000000
          const thinkTime =
            input.profile.thinkTimeMs[0] +
            hash * (input.profile.thinkTimeMs[1] - input.profile.thinkTimeMs[0])
          const arrivalExpired = enterpriseArrivalExpired(
            performance.now(),
            nextArrival,
            thinkTime,
            stopAt,
          )
          if (phase === 'steady') {
            scheduled++
            scheduledByOperation[operation.id]++
          }
          if (pending || arrivalExpired || observationFailed) {
            if (phase === 'steady') skipped++
          } else {
            const prepared = enterpriseRequest(operation, person, sequence)
            active++
            maxInFlight = Math.max(maxInFlight, active)
            const requestStart = performance.now()
            pending = (async () => {
              let status: number | null = null,
                error = false,
                boundaryViolation = false
              try {
                const result = await request(
                  base,
                  person,
                  prepared.path,
                  operation.method,
                  prepared.body,
                )
                status = result.status
                error = status < 200 || status >= 300
                if (!error)
                  try {
                    assertEnterpriseBoundary(result.body, person, operation)
                    if (operation.id === 'member.case-intake.write') rememberIntake(result.body)
                  } catch {
                    error = true
                    boundaryViolation = true
                  }
              } catch {
                error = true
              }
              const latencyMs = performance.now() - requestStart
              samples.push({
                operation: operation.id,
                caseModel:
                  operation.id === 'steward.search.read' ||
                  operation.id === 'national.organization-analytics.read'
                    ? 'formal_grievance'
                    : operation.id === 'steward.deadlines.read'
                      ? 'deadline_mixed'
                      : operation.group === 'admin'
                        ? 'tenant_directory'
                        : 'primary_claim',
                phase,
                latencyMs,
                status,
                error,
                boundaryViolation,
              })
              if (phase === 'steady') {
                opSamples[operation.id].latenciesMs.push(latencyMs)
                if (error) opSamples[operation.id].errors++
                if (boundaryViolation) boundaryViolations++
              }
            })().finally(() => {
              active--
              pending = null
            })
          }
          nextArrival += thinkTime
          sequence++
        }
        await pending
        activeUsers--
      }),
    )
  } finally {
    observerStopped = true
    await observe
  }
  try {
    observations.push(await observeEnterpriseCapacity(input.seed, input.nextPid))
  } catch {
    observationFailed = true
  }
  const assessment = assessEnterpriseStage(
    input.profile,
    opSamples satisfies Record<string, OperationSamples>,
    scheduled,
    boundaryViolations,
  )
  for (const operation of WORKLOAD_MIX) {
    const planned = scheduledByOperation[operation.id]
    const ratio = planned ? opSamples[operation.id].latenciesMs.length / planned : 0
    if (ratio < input.profile.minScheduledThroughputRatio) {
      assessment.passed = false
      assessment.failures.push(
        `${operation.id}: scheduled arrival ratio ${ratio.toFixed(3)} below ${input.profile.minScheduledThroughputRatio}`,
      )
    }
  }
  if (maxActiveUsers !== input.profile.concurrency) {
    assessment.passed = false
    assessment.failures.push('Not every canonical virtual user became active')
  }
  if (observationFailed) {
    assessment.passed = false
    assessment.failures.push('Resource/database/worker-lag observation failed; stage terminated')
  }
  const persistedIntakes = (
    await input.seed.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.claims c
    WHERE c.claim_id=ANY($1::uuid[]) AND c.organization_id=ANY($2::uuid[])
      AND EXISTS (SELECT 1 FROM public.audit_logs a WHERE a.organization_id=c.organization_id AND a.resource_id=c.claim_id AND a.action='claim.create')`,
      [[...createdCaseIds], people.map((person) => person.organizationId)],
    )
  ).rows[0].n
  if (persistedIntakes !== createdCaseIds.size) {
    assessment.passed = false
    assessment.failures.push(
      'A successful HTTP intake lacks its persisted primary case and mandatory creation audit',
    )
  }
  const parentCountsAfter = await observeEnterpriseParentCounts(input.seed, input.dataset)
  return {
    caseModel: PRIMARY_CASE_MODEL,
    persistedIntakes,
    parentCountsAfter,
    sourceProvenance: input.sourceProvenance,
    authorityPreparation,
    authenticationPreparation: {
      attempts: authenticationAttempts,
      throttledResponses: authenticationAttempts.filter((attempt) => attempt.status === 429).length,
      retryRequests: authenticationAttempts.filter((attempt) => attempt.attempt > 1).length,
      workloadMetricsExcludePreparation: true,
    },
    primaryDatasetDigest: plan.digest,
    sourceDatasetDigest: plan.evidence.sourceDatasetDigest,
    parentCounts: parents,
    profile: input.profile.id,
    engineeringTargetsOnly: true,
    canonicalPrincipals: people.length,
    principalDigest: digest(
      people.map(({ userId, organizationId, persona }) => ({ userId, organizationId, persona })),
    ),
    tenantDenials,
    scheduledRequests: scheduled,
    scheduledByOperation,
    maxObservedActiveUsers: maxActiveUsers,
    skippedRequests: skipped,
    maxObservedInFlight: maxInFlight,
    actualSeconds: (performance.now() - started) / 1000,
    requestsPerSecond:
      samples.filter((sample) => sample.phase === 'steady').length / input.profile.steadySeconds,
    assessment,
    observations,
    samples,
    sampleDigest: digest(samples),
    workerDeliveryClaim: 'queue state and lag measured; no provider delivery inferred',
  }
}
