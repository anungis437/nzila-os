/**
 * POST /api/governance/authority/recusals/[id]/lift — lift a recusal under the active lift rule; never by the recused person.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { liftRecusal } from '@/lib/authority/store/lifecycle'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Lift a recusal' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runAuthority(actor, (exec) =>
      liftRecusal(exec, kernelDeps, { organizationId: actor.organizationId, issuerUserId: actor.userId, recusalId: id }).then(() => ({ recusalId: id, status: 'lifted' })))
  },
)
