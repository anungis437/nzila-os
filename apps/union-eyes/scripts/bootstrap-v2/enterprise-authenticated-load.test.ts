import { describe, expect, it, vi } from 'vitest'
import { buildSyntheticDataset, NATIONAL_PROFILE } from '../provisioning/synthetic-dataset'
import { planEnterprisePrimaryClaims } from './enterprise-primary-fixture'
import { planEnterprisePrincipals } from './enterprise-principal-fixture'
import {
  assertEnterpriseBoundary,
  enterpriseArrivalExpired,
  chooseEnterpriseOperation,
  enterprisePrincipalRequirements,
  enterpriseRequest,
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
})

describe('real route workload contracts', () => {
  const person = planEnterprisePrincipals(dataset, 100).people[0]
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
