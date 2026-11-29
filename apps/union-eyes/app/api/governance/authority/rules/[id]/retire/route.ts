/**
 * POST /api/governance/authority/rules/[id]/retire — retire a rule. With no active rule for an act, that act fails closed.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { retireIssuanceRule } from '@/lib/authority/store/lifecycle'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Retire an issuance rule' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runAuthority(actor, (exec) =>
      retireIssuanceRule(exec, kernelDeps, actor.organizationId, id, actor.userId).then(() => ({ ruleId: id, status: 'retired' })))
  },
)
