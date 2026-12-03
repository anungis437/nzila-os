/**
 * POST /api/governance/authority/rules/[id]/activate — activate a draft rule on its satisfied adoption approval.
 *
 * The approvers are the recorded votes, never a list from the caller; the database re-checks the same provenance.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { activateIssuanceRule } from '@/lib/authority/store/lifecycle'
import { ruleActivationBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Activate an adopted issuance rule' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, ruleActivationBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      activateIssuanceRule(exec, kernelDeps, { organizationId: actor.organizationId, ruleId: id, actorUserId: actor.userId, approvalRequestId: parsed.data.approvalRequestId }).then(() => ({ ruleId: id, status: 'active' })))
  },
)
