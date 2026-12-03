/**
 * POST /api/governance/authority/mandates/[id]/state — revoke, suspend or resume a mandate under the active rule for that act.
 *
 * Revocation is immediate and terminal; a holder may always surrender (revoke) their own mandate.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { changeMandate } from '@/lib/authority/store/lifecycle'
import { mandateStateBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Revoke, suspend or resume a mandate' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, mandateStateBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      changeMandate(exec, kernelDeps, { organizationId: actor.organizationId, issuerUserId: actor.userId, mandateId: id, change: parsed.data.change })
        .then((decision) => ({ mandateId: id, change: parsed.data.change, ruleId: decision.ruleId })))
  },
)
