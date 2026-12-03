/**
 * POST /api/governance/authority/mandates/[id]/accept — the holder accepts a mandate (the database refuses anyone else).
 */
import { withApi } from '@/lib/api/framework'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { acceptInstrument } from '@/lib/authority/store/lifecycle'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Accept a mandate as its holder' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runAuthority(actor, (exec) =>
      acceptInstrument(exec, { organizationId: actor.organizationId, instrumentType: 'mandate', instrumentId: id, holderUserId: actor.userId }).then((acceptanceId) => ({ mandateId: id, acceptanceId })))
  },
)
