/**
 * POST /api/stewards/[id]/activate — make a proposed steward appointment effective.
 *
 * Only when the approval request bound to this exact appointment is satisfied (decided through the kernel's
 * `governance:approve`) by an approver who is still an active member and independent of the appointee and the proposer.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { activateStewardAppointment } from '@/lib/authority/store/steward-appointment'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Activate an approved steward appointment' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runAuthority(actor, (exec, tx) =>
      activateStewardAppointment(exec, kernelDeps, { organizationId: actor.organizationId, actorUserId: actor.userId, assignmentId: id }, (entry) => persistAtomicAudit(tx, entry)))
  },
)
