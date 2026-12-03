/**
 * POST /api/governance/trusteeships/[id]/end-request — open the governance approval request that ending an active
 * trusteeship needs (subject `trusteeship_end`). The trustee can never approve their own trusteeship's end.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { requestTrusteeshipEnd } from '@/lib/authority/store/trusteeship'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { trusteeshipEndRequestBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Request the end of a trusteeship' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, trusteeshipEndRequestBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      requestTrusteeshipEnd(exec, kernelDeps, { organizationId: actor.organizationId, actorUserId: actor.userId, trusteeshipId: id, namedApproverIds: parsed.data.namedApproverIds }), 201)
  },
)
