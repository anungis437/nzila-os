/**
 * POST /api/governance/authority/rules/[id]/adoption — pin the source instrument of a draft rule and open its adoption approval.
 *
 * Two or more named adopters, none the drafter or the requester, must then each vote in their own session
 * (POST /api/governance/authority/approvals/[id]/decisions).
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { requestRuleAdoption } from '@/lib/authority/store/lifecycle'
import { ruleAdoptionBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Request adoption of a draft issuance rule' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, ruleAdoptionBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      requestRuleAdoption(exec, kernelDeps, { organizationId: actor.organizationId, ruleId: id, actorUserId: actor.userId, ...parsed.data }).then((approvalRequestId) => ({ ruleId: id, approvalRequestId })), 201)
  },
)
