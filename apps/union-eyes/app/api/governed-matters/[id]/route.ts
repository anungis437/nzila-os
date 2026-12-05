/** GET /api/governed-matters/[id] — one matter, its act log and roster, for a live party only (404 otherwise). */
import { withApi } from '@/lib/api/framework'
import { requireActor, requireRouteId } from '@/lib/governance/authority-route-support'
import { GOVERNED_MATTER_AUTH, runMatter } from '@/lib/governed-matters/http'
import { readMatterIn } from '@/lib/governed-matters/store'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: GOVERNED_MATTER_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Read a governed matter' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runMatter(actor, (tx) => readMatterIn(tx, actor, id))
  },
)
