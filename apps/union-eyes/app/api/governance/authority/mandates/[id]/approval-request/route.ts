/**
 * POST /api/governance/authority/mandates/[id]/approval-request — open the independent approval a rule requires, bound to the
 * exact mandate id that will later be issued (the path id). The issuance itself is decided again at issue time.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { requestIssuanceApproval } from '@/lib/authority/store/lifecycle'
import { mandateApprovalBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Open the approval a mandate issuance requires' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, mandateApprovalBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      requestIssuanceApproval(exec, kernelDeps, { ...parsed.data, organizationId: actor.organizationId, issuerUserId: actor.userId, instrumentId: id }).then((approvalRequestId) => ({ instrumentId: id, approvalRequestId })), 201)
  },
)
