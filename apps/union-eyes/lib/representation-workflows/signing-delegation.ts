/**
 * A union signature on a grievance (the final-level handoff) is given under an explicit signing delegation, never by
 * role title alone: the signatory names a live delegation they have accepted they hold for `case:sign_on_behalf` on cases, from
 * a delegator who still holds an effective executive-office mandate. A revoked, expired, unaccepted or foreign
 * delegation, or one whose source office has lapsed, signs nothing.
 */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { loadHolderMandates, mapDelegation } from '@/lib/authority/store/facts'
import { assessDelegation, assessMandate } from '@/lib/authority/common'

export const SIGNING_ACTION = 'case:sign_on_behalf'

export type SigningRefusal = 'signing_delegation_required' | 'signing_delegation_invalid'

export async function signingDelegationRefusalIn(
  tx: RLSTx,
  actor: { organizationId: string; userId: string },
  delegationId: unknown,
  now = new Date(),
): Promise<SigningRefusal | null> {
  if (typeof delegationId !== 'string' || !/^[0-9a-f-]{36}$/i.test(delegationId)) return 'signing_delegation_required'
  const result = await tx.execute(sql`SELECT d.*, (SELECT a.accepted_at FROM public.ue_authority_acceptances a
      WHERE a.organization_id = d.organization_id AND a.instrument_type = 'delegation' AND a.instrument_id = d.id) AS accepted_at
    FROM public.ue_authority_delegations d WHERE d.organization_id = ${actor.organizationId}::uuid AND d.id = ${delegationId}::uuid`)
  const rows = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as Record<string, unknown>[]
  if (rows.length !== 1) return 'signing_delegation_invalid'
  const delegation = mapDelegation(rows[0])
  if (delegation.delegateUserId !== actor.userId || delegation.status !== 'active' || delegation.revokedAt || !delegation.acceptedAt
    || !delegation.actions.includes(SIGNING_ACTION) || !delegation.resourceTypes.includes('case')
    || !assessDelegation(delegation, actor.organizationId, now).effective)
    return 'signing_delegation_invalid'
  const sourceMandates = await loadHolderMandates(drizzleExecutor(tx), actor.organizationId, delegation.delegatorUserId)
  return sourceMandates.some((m) => m.kind === 'executive_office' && assessMandate(m, actor.organizationId, now).effective)
    ? null : 'signing_delegation_invalid'
}
