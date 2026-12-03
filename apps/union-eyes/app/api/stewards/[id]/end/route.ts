/**
 * POST /api/stewards/[id]/end — end an active steward appointment, or withdraw a pending one.
 *
 * The appointee may surrender their own appointment; anyone else needs a live executive-office mandate carrying `approve`.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { endStewardAppointment } from '@/lib/authority/store/steward-appointment'
import { endStewardBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'End or withdraw a steward appointment' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, endStewardBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec, tx) =>
      endStewardAppointment(exec, kernelDeps, { organizationId: actor.organizationId, actorUserId: actor.userId, assignmentId: id, reason: parsed.data.reason }, (entry) => persistAtomicAudit(tx, entry)))
  },
)
