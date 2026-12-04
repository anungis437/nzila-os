/**
 * Voter eligibility snapshot for a DRAFT voting session, derived from the membership facts as they stood at a cut-off
 * instant, by bargaining unit, under the rights policy the organization had adopted at that instant
 * (lib/membership/lifecycle/rights-policy.ts). Replaces hand-loaded eligibility.
 *
 * Fail closed: no policy adopted at the cut-off refuses the snapshot; a member whose determination requires review is
 * recorded as undecided (is_eligible NULL, verification pending) for a person to resolve, never presumed either way; a
 * snapshot is taken once per session and, like every eligibility row, is locked once the session opens.
 * Employment is read as currently recorded (no employment history is kept); facts are read as recorded by the cut-off.
 */
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { determineMemberRights, RIGHTS_POLICY_KEY, type EmploymentFact } from '@/lib/membership/lifecycle/rights-policy'
import type { FactEvent } from '@/lib/membership/lifecycle/contract'

export const eligibilitySnapshotInput = z
  .object({
    cutoffAt: z.string().datetime({ offset: true }),
    right: z.enum(['democratic_vote', 'strike_ratification_vote', 'office_candidacy']),
    unitIds: z.array(z.guid()).max(50).optional(),
    excludeUnitIds: z.array(z.guid()).max(50).optional(),
  })
  .strict()
export type EligibilitySnapshotInput = z.infer<typeof eligibilitySnapshotInput>

const rows = <T>(r: unknown): T[] => (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[]
const MAX_MEMBERS = 20_000
/** drizzle expands a JS array into a parameter list; bind validated UUIDs as one array literal instead. */
const uuidArray = (ids: readonly string[]) => `{${ids.join(',')}}`

export interface EligibilitySnapshot {
  sessionId: string
  cutoffAt: string
  right: EligibilitySnapshotInput['right']
  policyVersion: number
  eligible: number
  notEligible: number
  requiresReview: number
  escalations: Array<{ memberId: string; reasons: string[] }>
}

export async function deriveEligibilitySnapshotIn(
  tx: RLSTx,
  actor: { organizationId: string; userId: string },
  sessionId: string,
  input: EligibilitySnapshotInput,
): Promise<EligibilitySnapshot> {
  const cutoff = new Date(input.cutoffAt)
  const [session] = rows<{ status: string }>(
    await tx.execute(sql`SELECT status FROM public.voting_sessions WHERE id=${sessionId}::uuid AND organization_id=${actor.organizationId}::uuid FOR UPDATE`),
  )
  if (!session) throw ApiError.notFound('Voting session')
  if (session.status !== 'draft') throw ApiError.conflict('Eligibility cannot change once the session has opened.', { code: 'INSTRUMENT_LOCKED' })
  const [db] = rows<{ now: string }>(await tx.execute(sql`SELECT transaction_timestamp() AS now`))
  if (cutoff.getTime() > new Date(db.now).getTime()) throw ApiError.badRequest('The cut-off must not be in the future.')
  const [existing] = rows<{ n: number }>(await tx.execute(sql`SELECT count(*)::int AS n FROM public.voter_eligibility WHERE session_id=${sessionId}::uuid`))
  if (Number(existing.n) > 0) throw ApiError.conflict('This session already has an eligibility list.', { code: 'ELIGIBILITY_ALREADY_RECORDED' })

  const [policy] = rows<{ id: string; version: number; content: unknown }>(
    await tx.execute(sql`SELECT id::text, version, content FROM public.ue_governance_instrument_versions
      WHERE organization_id=${actor.organizationId}::uuid AND instrument_kind='policy' AND instrument_key=${RIGHTS_POLICY_KEY}
        AND approved_at IS NOT NULL AND approved_at <= ${cutoff.toISOString()}::timestamptz
      ORDER BY version DESC LIMIT 1`),
  )
  if (!policy) throw ApiError.conflict('No rights policy was adopted at the cut-off; eligibility cannot be derived.', { code: 'NO_ADOPTED_RIGHTS_POLICY' })

  const include = input.unitIds?.length ? input.unitIds : null
  const exclude = input.excludeUnitIds ?? []
  const members = rows<{ id: string; userId: string }>(
    await tx.execute(sql`SELECT m.id::text, m.user_id AS "userId" FROM public.organization_members m
      WHERE m.organization_id=${actor.organizationId}::uuid AND m.deleted_at IS NULL AND m.created_at <= ${cutoff.toISOString()}::timestamptz
        AND (${include === null} OR EXISTS (SELECT FROM public.member_employment e WHERE e.organization_id=m.organization_id AND e.member_id=m.id
              AND e.bargaining_unit_id = ANY(${uuidArray(include ?? [])}::uuid[])))
        AND NOT EXISTS (SELECT FROM public.member_employment e WHERE e.organization_id=m.organization_id AND e.member_id=m.id
              AND e.bargaining_unit_id = ANY(${uuidArray(exclude)}::uuid[]))
      ORDER BY m.id LIMIT ${MAX_MEMBERS + 1}`),
  )
  if (members.length > MAX_MEMBERS) throw ApiError.badRequest('The membership is too large for one snapshot; narrow it by bargaining unit.')

  const facts = rows<Pick<FactEvent, 'facet' | 'value' | 'reviewState'> & { memberUserId: string; until: string | null }>(
    await tx.execute(sql`SELECT * FROM (
        SELECT DISTINCT ON (member_user_id, facet) member_user_id AS "memberUserId", facet, value, review_state AS "reviewState", effective_until AS until
          FROM public.ue_member_lifecycle_events
         WHERE organization_id=${actor.organizationId}::uuid AND effective_from <= ${cutoff.toISOString()}::timestamptz
           AND recorded_at <= ${cutoff.toISOString()}::timestamptz
         ORDER BY member_user_id, facet, effective_from DESC, revision DESC) latest
      WHERE until IS NULL OR until > ${cutoff.toISOString()}::timestamptz`),
  )
  const employment = rows<EmploymentFact & { memberId: string }>(
    await tx.execute(sql`SELECT member_id::text AS "memberId", bargaining_unit_id::text AS "bargainingUnitId",
        employment_status::text AS "employmentStatus", employment_type::text AS "employmentType"
      FROM public.member_employment WHERE organization_id=${actor.organizationId}::uuid`),
  )
  const factsBy = new Map<string, typeof facts>()
  for (const f of facts) factsBy.set(f.memberUserId, [...(factsBy.get(f.memberUserId) ?? []), f])
  const employmentBy = new Map<string, EmploymentFact[]>()
  for (const e of employment) employmentBy.set(e.memberId, [...(employmentBy.get(e.memberId) ?? []), e])

  let eligible = 0, notEligible = 0, requiresReview = 0
  const escalations: EligibilitySnapshot['escalations'] = []
  const adopted = { version: policy.version, versionId: policy.id, content: policy.content }
  for (const member of members) {
    const determination = determineMemberRights({
      facts: factsBy.get(member.userId) ?? [],
      employment: employmentBy.get(member.id) ?? [],
      policy: adopted,
      unitIds: include ?? undefined,
    }).find((d) => d.right === input.right)!
    const outcome = determination.outcome === 'eligible' ? 'eligible' : determination.outcome === 'not_eligible' ? 'not_eligible' : 'requires_review'
    if (outcome === 'eligible') eligible++
    else if (outcome === 'not_eligible') notEligible++
    else {
      requiresReview++
      if (escalations.length < 200) escalations.push({ memberId: member.id, reasons: determination.reasons })
    }
    const snapshot = { cutoffAt: cutoff.toISOString(), right: input.right, policyVersion: policy.version, policyVersionId: policy.id, unitIds: include, excludedUnitIds: exclude, outcome, reasons: determination.reasons }
    await tx.execute(sql`INSERT INTO public.voter_eligibility (session_id, member_id, is_eligible, eligibility_reason, verification_status, voter_metadata)
      VALUES (${sessionId}::uuid, ${member.id}::uuid, ${outcome === 'eligible' ? true : outcome === 'not_eligible' ? false : null},
        ${`member-rights policy v${policy.version} at ${cutoff.toISOString()}: ${outcome}${determination.reasons.length ? ` (${determination.reasons.join(', ')})` : ''}`},
        ${outcome === 'eligible' ? 'verified' : outcome === 'not_eligible' ? 'rejected' : 'pending'}, ${JSON.stringify({ snapshot })}::jsonb)`)
  }
  await tx.execute(sql`UPDATE public.voting_sessions SET total_eligible_voters=${eligible}, updated_at=now() WHERE id=${sessionId}::uuid AND organization_id=${actor.organizationId}::uuid`)
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action: 'voting_session.eligibility_snapshot',
    resourceType: 'voting_sessions',
    resourceId: sessionId,
    details: { cutoffAt: cutoff.toISOString(), right: input.right, policyVersion: policy.version, unitIds: include, excludedUnitIds: exclude, eligible, notEligible, requiresReview },
  })
  return { sessionId, cutoffAt: cutoff.toISOString(), right: input.right, policyVersion: policy.version, eligible, notEligible, requiresReview, escalations }
}
