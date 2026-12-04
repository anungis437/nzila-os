/**
 * POST /api/governance/authority/approvals/[id]/decisions — cast one vote on a governance approval request.
 *
 * The kernel's `governance:approve` decides: a named approver, or a live executive-office mandate carrying `approve`, or a
 * delegation of it. One person, one vote; the proposer, the subject's author, an adverse party and a recused principal
 * are refused. The stored vote is the kernel's authority line, never the caller's claim.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { recordApprovalDecision } from '@/lib/authority/store/mutations'
import { approvalDecisionBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Decide a governance approval request' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, approvalDecisionBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      recordApprovalDecision(exec, kernelDeps, { organizationId: actor.organizationId, approvalRequestId: id, approverUserId: actor.userId, ...parsed.data })
        .then(({ decisionId, kernel }) => ({ decisionId, approvalRequestId: id, decision: parsed.data.decision, authorityLineUserId: kernel.authorityLineUserId })), 201)
  },
)
