/**
 * Reads a member's rights determination: the current documentary facts, bargaining-unit employment and the organization's
 * currently approved `policy/member-rights` instrument, evaluated by rights-policy.ts. The member themself or a current
 * membership administrator may read it (memberAuthorityIn). Reading decides and writes nothing.
 */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { readInstrumentHistory } from '@/lib/authority/store/governance-instruments'
import { readMemberLifecycleIn, resultRows, type MemberActor } from './service'
import { MemberLifecycleError } from './errors'
import { determineMemberRights, RIGHTS_POLICY_KEY, type RightDetermination } from './rights-policy'

export interface MemberRightsView {
  organizationId: string
  memberId: string
  memberUserId: string
  policy: { version: number; versionId: string; sourceInstrument: string | null; approvedAt: string | null } | null
  unitIds: string[] | null
  determinations: RightDetermination[]
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function readMemberRightsIn(tx: RLSTx, actor: MemberActor, memberId: string, unitIds?: string[]): Promise<MemberRightsView> {
  if (unitIds && (unitIds.length > 50 || unitIds.some((u) => !UUID.test(u)))) throw new MemberLifecycleError(400, 'Invalid bargaining unit filter')
  const view = await readMemberLifecycleIn(tx, actor, memberId, 1)
  const employment = resultRows<{ bargainingUnitId: string | null; employmentStatus: string; employmentType: string | null }>(
    await tx.execute(sql`SELECT bargaining_unit_id::text AS "bargainingUnitId", employment_status::text AS "employmentStatus", employment_type::text AS "employmentType"
      FROM public.member_employment WHERE organization_id=${actor.organizationId}::uuid AND member_id=${memberId}::uuid LIMIT 50`),
  )
  const history = await readInstrumentHistory(drizzleExecutor(tx), { organizationId: actor.organizationId, kind: 'policy', key: RIGHTS_POLICY_KEY })
  const current = history.current
  return {
    organizationId: actor.organizationId,
    memberId,
    memberUserId: view.memberUserId,
    policy: current ? { version: current.version, versionId: current.id, sourceInstrument: current.sourceInstrument, approvedAt: current.approvedAt } : null,
    unitIds: unitIds ?? null,
    determinations: determineMemberRights({
      facts: view.current,
      employment,
      policy: current ? { version: current.version, versionId: current.id, content: current.content } : null,
      unitIds,
    }),
  }
}
