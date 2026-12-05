import { describe, expect, it } from 'vitest'
import { determineMemberRights, rightsPolicySchema, type RightsPolicy } from '../rights-policy'

const fact = (facet: string, value: string, reviewState: 'documented' | 'requires_review' = 'documented') => ({ facet, value, reviewState }) as never
const adopted = (content: unknown) => ({ version: 3, versionId: '00000000-0000-4000-8000-000000000003', content })
const policy: RightsPolicy = {
  schema: 'ue.member-rights.v1',
  rights: {
    representation: { allOf: [{ kind: 'fact', facet: 'represented_worker', anyOf: ['represented'] }] },
    democratic_vote: { allOf: [{ kind: 'fact', facet: 'membership_status', anyOf: ['active'] }, { kind: 'fact', facet: 'standing', anyOf: ['in_standing', 'exception_recorded'] }] },
    strike_ratification_vote: { allOf: [{ kind: 'bargaining_unit_employment' }] },
  },
}
const UNIT = '11111111-1111-4111-8111-111111111111'
const by = (r: ReturnType<typeof determineMemberRights>) => Object.fromEntries(r.map((d) => [d.right, d]))

describe('member rights determination', () => {
  it('presumes nothing without an adopted policy', () => {
    expect(determineMemberRights({ facts: [fact('represented_worker', 'represented')], employment: [], policy: null }).map((d) => d.outcome))
      .toEqual(['no_adopted_policy', 'no_adopted_policy', 'no_adopted_policy', 'no_adopted_policy'])
  })

  it('a missing payroll deduction (not in standing) never removes representation', () => {
    const r = by(determineMemberRights({ facts: [fact('represented_worker', 'represented'), fact('membership_status', 'active'), fact('standing', 'not_in_standing')], employment: [], policy: adopted(policy) }))
    expect(r.representation).toMatchObject({ outcome: 'eligible', policyVersion: 3 })
    expect(r.democratic_vote).toMatchObject({ outcome: 'not_eligible', reasons: ['FACT_NOT_SATISFIED:standing=not_in_standing'] })
  })

  it('refuses a policy that conditions representation on good standing', () => {
    const invalid = { schema: 'ue.member-rights.v1', rights: { representation: { allOf: [{ kind: 'fact', facet: 'standing', anyOf: ['in_standing'] }] } } }
    expect(rightsPolicySchema.safeParse(invalid).success).toBe(false)
    expect(new Set(determineMemberRights({ facts: [], employment: [], policy: adopted(invalid) }).map((d) => d.outcome))).toEqual(new Set(['policy_invalid']))
  })

  it('missing, unknown and under-review facts are escalated, never inferred', () => {
    const missing = by(determineMemberRights({ facts: [], employment: [], policy: adopted(policy) }))
    expect(missing.representation).toMatchObject({ outcome: 'requires_review', reasons: ['FACT_MISSING:represented_worker'] })
    const unknown = by(determineMemberRights({ facts: [fact('represented_worker', 'unknown')], employment: [], policy: adopted(policy) }))
    expect(unknown.representation.reasons).toEqual(['FACT_UNKNOWN:represented_worker'])
    const review = by(determineMemberRights({ facts: [fact('represented_worker', 'represented', 'requires_review')], employment: [], policy: adopted(policy) }))
    expect(review.representation.outcome).toBe('requires_review')
    // Two current, conflicting determinations of one fact are escalated as a conflict, never resolved by picking one.
    const conflicting = by(determineMemberRights({ facts: [fact('represented_worker', 'represented'), fact('represented_worker', 'not_represented')], employment: [], policy: adopted(policy) }))
    expect(conflicting.representation).toMatchObject({ outcome: 'requires_review', reasons: ['FACT_CONFLICT:represented_worker'] })
  })

  it('strike and ratification eligibility follows active bargaining-unit employment in the units of the matter', () => {
    const employment = [{ bargainingUnitId: UNIT, employmentStatus: 'active' }]
    expect(by(determineMemberRights({ facts: [], employment, policy: adopted(policy), unitIds: [UNIT] })).strike_ratification_vote.outcome).toBe('eligible')
    expect(by(determineMemberRights({ facts: [], employment, policy: adopted(policy), unitIds: ['22222222-2222-4222-8222-222222222222'] })).strike_ratification_vote.reasons).toEqual(['NO_BARGAINING_UNIT_EMPLOYMENT'])
    expect(by(determineMemberRights({ facts: [], employment: [{ bargainingUnitId: UNIT, employmentStatus: 'layoff' }], policy: adopted(policy) })).strike_ratification_vote.reasons).toEqual(['BARGAINING_UNIT_EMPLOYMENT_NOT_ACTIVE'])
  })

  it('an attestation the system does not hold is escalated; a definite failure still decides', () => {
    const withSession: RightsPolicy = { ...policy, rights: { ...policy.rights, strike_ratification_vote: { allOf: [{ kind: 'bargaining_unit_employment' }, { kind: 'attestation', name: 'information_session' }] } } }
    const held = by(determineMemberRights({ facts: [], employment: [{ bargainingUnitId: UNIT, employmentStatus: 'active' }], policy: adopted(withSession) }))
    expect(held.strike_ratification_vote).toMatchObject({ outcome: 'requires_review', reasons: ['ATTESTATION_REQUIRED:information_session'] })
    const none = by(determineMemberRights({ facts: [], employment: [], policy: adopted(withSession) }))
    expect(none.strike_ratification_vote).toMatchObject({ outcome: 'not_eligible', reasons: ['NO_BARGAINING_UNIT_EMPLOYMENT', 'ATTESTATION_REQUIRED:information_session'] })
  })

  it('a right the policy does not confer is not eligible', () => {
    expect(by(determineMemberRights({ facts: [], employment: [], policy: adopted(policy) })).office_candidacy).toMatchObject({ outcome: 'not_eligible', reasons: ['RIGHT_NOT_CONFERRED_BY_POLICY'] })
  })
})

describe('employment type admission', () => {
  const typed: RightsPolicy = { schema: 'ue.member-rights.v1', rights: { strike_ratification_vote: { allOf: [{ kind: 'bargaining_unit_employment' }, { kind: 'employment_type', anyOf: ['full_time', 'part_time'] }] } } }
  it('admits only the employment types the adopted policy names, and escalates an unrecorded type', () => {
    const run = (employmentType: string | null) => by(determineMemberRights({ facts: [], employment: [{ bargainingUnitId: UNIT, employmentStatus: 'active', employmentType }], policy: adopted(typed) })).strike_ratification_vote
    expect(run('part_time').outcome).toBe('eligible')
    expect(run('casual')).toMatchObject({ outcome: 'not_eligible', reasons: ['EMPLOYMENT_TYPE_NOT_ADMITTED:casual'] })
    expect(run(null)).toMatchObject({ outcome: 'requires_review', reasons: ['EMPLOYMENT_TYPE_UNKNOWN'] })
  })
})

describe('employment status admission for an event', () => {
  const run = (policy: RightsPolicy, employmentStatus: string) =>
    by(determineMemberRights({ facts: [], employment: [{ bargainingUnitId: UNIT, employmentStatus, employmentType: 'full_time' }], policy: adopted(policy) })).democratic_vote
  const activeOnly: RightsPolicy = { schema: 'ue.member-rights.v1', rights: { democratic_vote: { allOf: [{ kind: 'bargaining_unit_employment' }] } } }
  const adjusted: RightsPolicy = { schema: 'ue.member-rights.v1', rights: { democratic_vote: { allOf: [{ kind: 'bargaining_unit_employment', admitStatuses: ['active', 'layoff'] }] } } }
  it('admits workforce-adjusted members only when the adopted policy names that status', () => {
    expect(run(activeOnly, 'layoff')).toMatchObject({ outcome: 'not_eligible', reasons: ['BARGAINING_UNIT_EMPLOYMENT_NOT_ACTIVE'] })
    expect(run(adjusted, 'layoff').outcome).toBe('eligible')
    expect(run(adjusted, 'terminated')).toMatchObject({ outcome: 'not_eligible', reasons: ['EMPLOYMENT_STATUS_NOT_ADMITTED:terminated'] })
  })
  it('refuses a policy that admits a status outside the admissible set', () => {
    const bad = { schema: 'ue.member-rights.v1', rights: { democratic_vote: { allOf: [{ kind: 'bargaining_unit_employment', admitStatuses: ['terminated'] }] } } }
    expect(by(determineMemberRights({ facts: [], employment: [], policy: adopted(bad as unknown as RightsPolicy) })).democratic_vote.outcome).toBe('policy_invalid')
  })
})
