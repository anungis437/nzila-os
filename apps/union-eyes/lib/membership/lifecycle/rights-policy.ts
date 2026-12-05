/**
 * Member rights determination under the organization's ADOPTED rights policy.
 *
 * Membership facts are documentary (contract.ts): recording one never changes account, office, case or voting authority.
 * A rights determination is a separate, read-only evaluation of those facts against a versioned policy the organization
 * adopted through its own governance instrument (`policy` / `member-rights`, lib/authority/store/governance-instruments.ts).
 * It decides nothing in the authority kernel; eligibility readers (voter lists, election snapshots) consume it.
 *
 * Fail-closed rules that are product invariants, not institutional policy:
 *   - no adopted policy → every right is `no_adopted_policy` (never eligible by default);
 *   - a missing, `unknown` or `requires_review` fact → `requires_review`, never inferred either way;
 *   - an attestation the system does not hold (e.g. an information session) → `requires_review` (escalated, not inferred);
 *   - representation may never depend on good standing: a missing payroll deduction never removes representation rights,
 *     so a policy that conditions representation on `standing` is refused as invalid.
 */
import { z } from 'zod'
import { factKinds, factValues, type FactEvent, type FactKind } from './contract'

export const MEMBER_RIGHTS = ['representation', 'democratic_vote', 'office_candidacy', 'strike_ratification_vote'] as const
export type MemberRight = (typeof MEMBER_RIGHTS)[number]
export const RIGHTS_POLICY_KEY = 'member-rights'
export const RIGHTS_POLICY_SCHEMA = 'ue.member-rights.v1'

const factCondition = z
  .object({ kind: z.literal('fact'), facet: z.enum(factKinds as [FactKind, ...FactKind[]]), anyOf: z.array(z.string()).min(1).max(10) })
  .strict()
  .superRefine((v, c) => {
    for (const value of v.anyOf)
      if (!(factValues[v.facet] as readonly string[]).includes(value) || value === 'unknown')
        c.addIssue({ code: 'custom', message: `unsupported value ${value} for ${v.facet}` })
  })
/** In-scope bargaining-unit employment in an admitted status. By default only active employment; an adopted policy may also admit
 * workforce-adjusted (laid-off with recall) or on-leave members for an event. */
export const ADMISSIBLE_EMPLOYMENT_STATUSES = ['active', 'on_leave', 'layoff'] as const
const employmentCondition = z
  .object({ kind: z.literal('bargaining_unit_employment'), admitStatuses: z.array(z.enum(ADMISSIBLE_EMPLOYMENT_STATUSES)).min(1).max(3).optional() })
  .strict()
export const EMPLOYMENT_TYPES = ['full_time', 'part_time', 'casual', 'seasonal', 'temporary', 'contract', 'probationary'] as const
/** The employment types an adopted policy admits (e.g. term, casual or probationary members); evaluated on in-scope employment. */
const employmentTypeCondition = z.object({ kind: z.literal('employment_type'), anyOf: z.array(z.enum(EMPLOYMENT_TYPES)).min(1).max(7) }).strict()
const attestationCondition = z.object({ kind: z.literal('attestation'), name: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/) }).strict()
const condition = z.discriminatedUnion('kind', [factCondition, employmentCondition, employmentTypeCondition, attestationCondition])
export type RightsCondition = z.infer<typeof condition>

export const rightsPolicySchema = z
  .object({
    schema: z.literal(RIGHTS_POLICY_SCHEMA),
    rights: z.partialRecord(z.enum(MEMBER_RIGHTS), z.object({ allOf: z.array(condition).min(1).max(12) }).strict()),
  })
  .strict()
  .superRefine((v, c) => {
    if (v.rights.representation?.allOf.some((x) => x.kind === 'fact' && x.facet === 'standing'))
      c.addIssue({ code: 'custom', path: ['rights', 'representation'], message: 'representation may not depend on good standing' })
  })
export type RightsPolicy = z.infer<typeof rightsPolicySchema>

export interface AdoptedRightsPolicy {
  version: number
  versionId: string
  content: unknown
}
export interface EmploymentFact {
  bargainingUnitId: string | null
  employmentStatus: string
  employmentType?: string | null
}
export type RightOutcome = 'eligible' | 'not_eligible' | 'requires_review' | 'no_adopted_policy' | 'policy_invalid'
export interface RightDetermination {
  right: MemberRight
  outcome: RightOutcome
  reasons: string[]
  policyVersion: number | null
}

/** Evaluate every right; `unitIds` narrows bargaining-unit employment to the units of the matter at hand. */
export function determineMemberRights(input: {
  facts: readonly Pick<FactEvent, 'facet' | 'value' | 'reviewState'>[]
  employment: readonly EmploymentFact[]
  policy: AdoptedRightsPolicy | null
  unitIds?: readonly string[]
}): RightDetermination[] {
  if (!input.policy) return MEMBER_RIGHTS.map((right) => ({ right, outcome: 'no_adopted_policy', reasons: ['NO_ADOPTED_RIGHTS_POLICY'], policyVersion: null }))
  const parsed = rightsPolicySchema.safeParse(input.policy.content)
  const version = input.policy.version
  if (!parsed.success)
    return MEMBER_RIGHTS.map((right) => ({ right, outcome: 'policy_invalid', reasons: ['ADOPTED_RIGHTS_POLICY_INVALID'], policyVersion: version }))
  const current = new Map<string, Pick<FactEvent, 'facet' | 'value' | 'reviewState'>[]>()
  for (const f of input.facts) current.set(f.facet, [...(current.get(f.facet) ?? []), f])
  return MEMBER_RIGHTS.map((right) => {
    const rule = parsed.data.rights[right]
    if (!rule) return { right, outcome: 'not_eligible' as const, reasons: ['RIGHT_NOT_CONFERRED_BY_POLICY'], policyVersion: version }
    const failed: string[] = []
    const review: string[] = []
    for (const c of rule.allOf) {
      if (c.kind === 'fact') {
        const facts = current.get(c.facet) ?? []
        if (facts.length !== 1) review.push(facts.length === 0 ? `FACT_MISSING:${c.facet}` : `FACT_CONFLICT:${c.facet}`)
        else if (facts[0].value === 'unknown') review.push(`FACT_UNKNOWN:${c.facet}`)
        else if (facts[0].reviewState === 'requires_review') review.push(`FACT_REQUIRES_REVIEW:${c.facet}`)
        else if (!c.anyOf.includes(facts[0].value)) failed.push(`FACT_NOT_SATISFIED:${c.facet}=${facts[0].value}`)
      } else if (c.kind === 'bargaining_unit_employment') {
        const units = input.unitIds ? new Set(input.unitIds) : null
        const inScope = input.employment.filter((e) => e.bargainingUnitId && (!units || units.has(e.bargainingUnitId)))
        const admitted: readonly string[] = c.admitStatuses ?? ['active']
        if (inScope.length === 0) failed.push('NO_BARGAINING_UNIT_EMPLOYMENT')
        else if (inScope.some((e) => !e.employmentStatus)) review.push('EMPLOYMENT_STATUS_UNKNOWN')
        else if (!inScope.some((e) => admitted.includes(String(e.employmentStatus))))
          failed.push(admitted.length === 1 ? 'BARGAINING_UNIT_EMPLOYMENT_NOT_ACTIVE' : `EMPLOYMENT_STATUS_NOT_ADMITTED:${inScope.map((e) => e.employmentStatus).join('|')}`)
      } else if (c.kind === 'employment_type') {
        const units = input.unitIds ? new Set(input.unitIds) : null
        const active = input.employment.filter((e) => e.employmentStatus === 'active' && (!units || (e.bargainingUnitId && units.has(e.bargainingUnitId))))
        if (active.length === 0) failed.push('NO_ACTIVE_EMPLOYMENT_FOR_TYPE')
        else if (active.some((e) => !e.employmentType)) review.push('EMPLOYMENT_TYPE_UNKNOWN')
        else if (!active.some((e) => (c.anyOf as readonly string[]).includes(String(e.employmentType)))) failed.push(`EMPLOYMENT_TYPE_NOT_ADMITTED:${active.map((e) => e.employmentType).join('|')}`)
      } else {
        review.push(`ATTESTATION_REQUIRED:${c.name}`)
      }
    }
    const outcome: RightOutcome = failed.length ? 'not_eligible' : review.length ? 'requires_review' : 'eligible'
    return { right, outcome, reasons: [...failed, ...review], policyVersion: version }
  })
}
