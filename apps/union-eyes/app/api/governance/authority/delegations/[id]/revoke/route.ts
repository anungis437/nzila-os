/**
 * POST /api/governance/authority/delegations/[id]/revoke — revoke a delegation at once under the active revoke rule.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { revokeDelegationGoverned } from '@/lib/authority/store/lifecycle'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Revoke a delegation' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runAuthority(actor, (exec) =>
      revokeDelegationGoverned(exec, kernelDeps, { organizationId: actor.organizationId, issuerUserId: actor.userId, delegationId: id }).then(() => ({ delegationId: id, status: 'revoked' })))
  },
)
