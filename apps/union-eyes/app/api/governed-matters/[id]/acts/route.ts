/**
 * POST /api/governed-matters/[id]/acts — record the next act of a matter (including roster changes) at the expected
 * revision. Decisions need the organization's adopted decision authority and the decider's own effective mandate.
 */
import { withApi } from '@/lib/api/framework'
import { parseBody, requireActor, requireRouteId } from '@/lib/governance/authority-route-support'
import { GOVERNED_MATTER_AUTH, recordActBody, runMatter } from '@/lib/governed-matters/http'
import { recordActIn } from '@/lib/governed-matters/store'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNED_MATTER_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Record a governed matter act' } },
  async ({ params, body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    const parsed = parseBody(body, recordActBody)
    if (!parsed.ok) return parsed.response
    return runMatter(actor, (tx) => recordActIn(tx, actor, id, parsed.data), 201)
  },
)
