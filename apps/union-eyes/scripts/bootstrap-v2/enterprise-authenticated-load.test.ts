import { describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { buildSyntheticDataset, NATIONAL_PROFILE } from '../provisioning/synthetic-dataset'
import { planEnterprisePrimaryClaims } from './enterprise-primary-fixture'
import { planEnterprisePrincipals } from './enterprise-principal-fixture'
import {
  assertEnterpriseBoundary,
  enterpriseArrivalExpired,
  chooseEnterpriseOperation,
  enterprisePrincipalRequirements,
  enterpriseRequest,
  assessEnterpriseIntakePersistence,
  observeEnterpriseIntakePersistence,
  type EnterpriseIntakeObservation,
} from './enterprise-authenticated-load'
import { WORKLOAD_MIX } from './enterprise-load-profiles'
import { validateIntakeRequest } from '../../../../packages/cupe-vocabulary/src/intake-schema'
import { prepareEnterpriseAssignments } from './enterprise-load-authority'

const dataset = buildSyntheticDataset('enterprise-authenticated-load-contract', NATIONAL_PROFILE)

describe('primary workload parent identity', () => {
  it('plans exactly 5,000 real primary-claim identities in the national distribution, without relabeling the old grievances', () => {
    const plan = planEnterprisePrimaryClaims(dataset)
    expect(plan.evidence).toMatchObject({
      caseModel: 'primary_claim',
      nationalClaims: 5000,
      unrelatedClaims: 100,
    })
    for (const organization of dataset.tenants[0].organizations)
      expect(plan.evidence.byOrganization[organization.id]).toBe(
        dataset.tenants[0].cases.filter((item) => item.organizationId === organization.id).length,
      )
    const grievanceIds = new Set(
      dataset.tenants.flatMap((tenant) => tenant.cases.map((item) => item.id)),
    )
    expect(
      plan.cases.every((item) => !grievanceIds.has(item.claimId) && !grievanceIds.has(item.id)),
    ).toBe(true)
    expect(planEnterprisePrimaryClaims(dataset)).toEqual(plan)
    expect(
      planEnterprisePrimaryClaims(buildSyntheticDataset('other-seed', NATIONAL_PROFILE)).digest,
    ).not.toBe(plan.digest)
  })

  it('allocates 100, 500 and 1,000 distinct principals, balanced across all 22 branches, without a five-session ceiling', () => {
    for (const concurrency of [100, 500, 1000]) {
      const plan = planEnterprisePrincipals(dataset, concurrency)
      expect(plan.people).toHaveLength(concurrency)
      expect(new Set(plan.people.map((person) => person.userId)).size).toBe(concurrency)
      expect(plan.requirements).toEqual(enterprisePrincipalRequirements(concurrency))
      expect(
        new Set(
          plan.people
            .filter((person) => person.persona === 'member')
            .map((person) => person.organizationId),
        ).size,
      ).toBe(22)
      expect(Object.values(plan.requirements).reduce((a, b) => a + b, 0)).toBe(concurrency)
      expect(plan.people.every((person) => person.caseId !== person.foreignCaseId)).toBe(true)
    }
  })

  it('assigns each steward a case of another member and admits only cases a principal is the member of', () => {
    const claims = planEnterprisePrimaryClaims(dataset).cases
    for (const seed of ['enterprise-load-20261203', 'enterprise-load-20261204']) {
      const seeded = buildSyntheticDataset(seed, NATIONAL_PROFILE)
      const seededClaims = planEnterprisePrimaryClaims(seeded).cases
      const own = (userId: string) => seededClaims.filter((item) => item.memberId === userId).map((item) => item.claimId)
      for (const person of planEnterprisePrincipals(seeded, 1000).people) {
        if (person.persona === 'steward') {
          expect(person.userId).not.toBe(person.representedMemberUserId)
          expect(own(person.userId)).toEqual([])
        }
        if (person.persona === 'national_staff') continue
        expect([...(person.allowedCaseIds ?? [])].sort()).toEqual(own(person.userId).filter((id) => id !== person.caseId).sort())
      }
    }
    expect(claims.length).toBeGreaterThan(0)
  })
})

describe('real route workload contracts', () => {
  const person = planEnterprisePrincipals(dataset, 100).people[0]
  it('issues distinct intake idempotency identities across preflight and scheduled writes', () => {
    const intake = WORKLOAD_MIX.find(op => op.id === 'member.case-intake.write')!
    // The actual route hashes organization/member/type/date/title; description
    // variation alone is deliberately not a new intake.
    const hashes = [0, 0, 1, 2].map(sequence => {
      const body = enterpriseRequest(intake, person, sequence).body as {
        memberId: string; caseType: string; incidentDate: string; title: string
      }
      expect(validateIntakeRequest(body).success).toBe(true)
      return createHash('sha256').update(`${person.organizationId}|${body.memberId}|${body.caseType}|${body.incidentDate}|${body.title}`).digest('hex')
    })
    expect(new Set(hashes).size).toBe(4)
  })
  it('uses each persona’s own weighted operations and the actual member-intake vocabulary', () => {
    for (const persona of ['member', 'steward', 'branch_admin', 'national_staff'] as const) {
      const total = WORKLOAD_MIX.filter((op) => op.persona === persona).reduce(
        (sum, op) => sum + op.weight,
        0,
      )
      for (const operation of WORKLOAD_MIX.filter((op) => op.persona === persona))
        expect(
          Array.from({ length: total }, (_, sequence) =>
            chooseEnterpriseOperation(persona, sequence),
          ).filter((op) => op.id === operation.id),
        ).toHaveLength(operation.weight)
    }
    const intake = WORKLOAD_MIX.find((op) => op.id === 'member.case-intake.write')!
    const prepared = enterpriseRequest(intake, person, 1)
    expect(prepared.path).toBe('/api/cases/intake')
    expect(validateIntakeRequest(prepared.body).success).toBe(true)
    expect(prepared.body).toMatchObject({ memberId: person.userId })
    expect(WORKLOAD_MIX.some((op) => op.route === '/api/admin/stats/overview')).toBe(false)
  })

  it('refuses tenant leaks, same-tenant unauthorized case rows and empty success receipts', () => {
    const detail = WORKLOAD_MIX.find((op) => op.id === 'member.own-case.read')!
    const correct = {
      claimId: person.caseId,
      organizationId: person.organizationId,
      memberId: person.representedMemberUserId,
    }
    expect(() =>
      assertEnterpriseBoundary({ success: true, data: correct }, person, detail),
    ).not.toThrow()
    expect(() =>
      assertEnterpriseBoundary({ ...correct, organizationId: 'foreign' }, person, detail),
    ).toThrow()
    const list = WORKLOAD_MIX.find((op) => op.id === 'steward.case-list.read')!
    expect(() =>
      assertEnterpriseBoundary(
        { data: [{ claimId: person.foreignCaseId, organizationId: person.organizationId }] },
        person,
        list,
      ),
    ).toThrow(/UNAUTHORIZED/)
    expect(() => assertEnterpriseBoundary(null, person, list)).toThrow(/EMPTY_SUCCESS/)
    const intake = WORKLOAD_MIX.find((op) => op.id === 'member.case-intake.write')!
    expect(() => assertEnterpriseBoundary({ success: true }, person, intake)).toThrow(/RECEIPT/)
  })

  it('requires exact case, filing actor, tenant and successful audit in independent intake readback', () => {
    const expected = [{ claimId: person.caseId, organizationId: person.organizationId, userId: person.userId }]
    const correct = { claimId: person.caseId, organizationId: person.organizationId, memberId: person.userId, creationAudit: true }
    expect(assessEnterpriseIntakePersistence(expected, [correct])).toEqual({ expected: 1, persisted: 1, passed: true })
    for (const rows of [
      [], [{ ...correct, claimId: person.foreignCaseId }],
      [{ ...correct, organizationId: 'another-load-actors-tenant' }],
      [{ ...correct, memberId: 'another-member-in-the-same-tenant' }],
      [{ ...correct, creationAudit: false }],
      [correct, correct], [correct, { ...correct, claimId: person.foreignCaseId }],
    ]) expect(assessEnterpriseIntakePersistence(expected, rows).passed).toBe(false)
    expect(assessEnterpriseIntakePersistence([...expected, ...expected], [correct, correct]).passed).toBe(false)
  })

  it('executes the actual readback query against exact, substituted and failed-audit database rows', async () => {
    const database = new PGlite()
    try {
      await database.exec(`CREATE TABLE claims (claim_id uuid,organization_id uuid,member_id text);
        CREATE TABLE audit_logs (organization_id uuid,resource_id varchar(255),user_id varchar(255),action text,
          resource_type text,content_hash text,details jsonb);`)
      await database.query('INSERT INTO claims VALUES ($1,$2,$3)', [person.caseId, person.organizationId, person.userId])
      const audit = { route: '/api/cases/intake', event: 'CASE_INTAKE_SUBMITTED' }
      await database.query("INSERT INTO audit_logs VALUES ($1,$2,$3,'claim.create','claims',$4,$5::jsonb)",
        [person.organizationId, person.caseId, person.userId, 'a'.repeat(64), JSON.stringify(audit)])
      const observer = { query: (statement: string, values: unknown[]) => database.query<EnterpriseIntakeObservation>(statement, values) }
      const expected = [{ claimId: person.caseId, organizationId: person.organizationId, userId: person.userId }]
      expect(await observeEnterpriseIntakePersistence(observer, expected)).toEqual({ expected: 1, persisted: 1, passed: true })
      expect((await observeEnterpriseIntakePersistence(observer, [{ ...expected[0], userId: 'same-tenant-other-member' }])).passed).toBe(false)
      await database.query('UPDATE claims SET member_id=$1', ['same-tenant-other-member'])
      expect((await observeEnterpriseIntakePersistence(observer, expected)).passed).toBe(false)
      await database.query('UPDATE claims SET member_id=$1', [person.userId])
      for (const details of [{ ...audit, outcome: 'failure' }, { ...audit, route: '/different-producer' }, {}]) {
        await database.query('UPDATE audit_logs SET details=$1::jsonb', [JSON.stringify(details)])
        expect((await observeEnterpriseIntakePersistence(observer, expected)).passed).toBe(false)
      }
      await database.query('UPDATE audit_logs SET details=$1::jsonb,content_hash=NULL', [JSON.stringify(audit)])
      expect((await observeEnterpriseIntakePersistence(observer, expected)).passed).toBe(false)
      expect(await observeEnterpriseIntakePersistence(observer, [])).toEqual({ expected: 0, persisted: 0, passed: true })
    } finally { await database.close() }
  })
})

it('keeps absolute missed/stalled arrivals accountable instead of shifting the schedule', () => {
  expect(enterpriseArrivalExpired(99, 100, 50, 1000)).toBe(false)
  expect(enterpriseArrivalExpired(149, 100, 50, 1000)).toBe(false)
  expect(enterpriseArrivalExpired(150, 100, 50, 1000)).toBe(true)
  expect(
    [100, 150, 200, 250].filter((arrival) => enterpriseArrivalExpired(275, arrival, 50, 1000)),
  ).toHaveLength(3)
  expect(enterpriseArrivalExpired(1000, 990, 50, 1000)).toBe(true)
})

it('refuses missing canonical governance principals before any login and restores process binding state', async () => {
  const previousAuth = process.env.AUTH_DATABASE_URL,
    previousMode = process.env.UE_CANONICAL_BOOTSTRAP_V2
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('must not be called'))
  try {
    await expect(
      prepareEnterpriseAssignments({
        origin: 'http://127.0.0.1:43123',
        runtimeUrl: 'postgresql://runtime:synthetic@127.0.0.1:55476/ue_native_contract',
        authUrl: 'postgresql://auth:synthetic@127.0.0.1:55476/ue_native_contract',
        confirmDatabase: 'ue_native_contract',
        people: planEnterprisePrincipals(dataset, 100).people,
        leaders: [],
        password: 'unused',
        mfaSecret: 'unused',
      }),
    ).rejects.toThrow(/GOVERNANCE/)
    expect(fetch).not.toHaveBeenCalled()
    expect(process.env.AUTH_DATABASE_URL).toBe(previousAuth)
    expect(process.env.UE_CANONICAL_BOOTSTRAP_V2).toBe(previousMode)
  } finally {
    fetch.mockRestore()
  }
})
