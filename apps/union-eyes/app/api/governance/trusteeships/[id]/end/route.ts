/**
 * POST /api/governance/trusteeships/[id]/end — end an active trusteeship on its satisfied end approval.
 *
 * Every officer mandate the trusteeship suspended must be named exactly once: restored (resumed) or revoked. Nothing is
 * restored or ended silently; the database refuses an incomplete disposition. Mandate changes, the ending and their audit
 * records commit together.
 */
import { withApi } from '@/lib/api/framework'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { endTrusteeship } from '@/lib/authority/store/trusteeship'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'
import { endTrusteeshipBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'End a trusteeship' } },
  async ({ body, params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, endTrusteeshipBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec, tx) =>
      endTrusteeship(exec, kernelDeps, { organizationId: actor.organizationId, actorUserId: actor.userId, trusteeshipId: id, ...parsed.data }, (entry) => persistAtomicAudit(tx, entry)))
  },
)
