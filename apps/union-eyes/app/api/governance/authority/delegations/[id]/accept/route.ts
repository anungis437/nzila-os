/**
 * POST /api/governance/authority/delegations/[id]/accept — the delegate accepts a delegation (the database refuses anyone else).
 */
import { withApi } from '@/lib/api/framework'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { acceptInstrument } from '@/lib/authority/store/lifecycle'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Accept a delegation as its delegate' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runAuthority(actor, (exec) =>
      acceptInstrument(exec, { organizationId: actor.organizationId, instrumentType: 'delegation', instrumentId: id, holderUserId: actor.userId }).then((acceptanceId) => ({ delegationId: id, acceptanceId })))
  },
)
