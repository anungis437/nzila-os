/**
 * GET  /api/governed-matters — the governed matters the caller is a live party to (optionally of one type).
 * POST /api/governed-matters — open a matter: the caller becomes its first party (handler, or the member's own request).
 *
 * Governed matters are kept apart from employer grievances and never appear in grievance lists.
 */
import { withApi } from '@/lib/api/framework'
import { parseBody, requireActor } from '@/lib/governance/authority-route-support'
import { GOVERNED_MATTER_AUTH, listMattersQuery, openMatterBody, runMatter } from '@/lib/governed-matters/http'
import { listMattersIn, openMatterIn } from '@/lib/governed-matters/store'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: GOVERNED_MATTER_AUTH, rlsOrgContext: false, query: listMattersQuery, openapi: { tags: ['Governance'], summary: 'List governed matters' } },
  async ({ query, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runMatter(actor, (tx) => listMattersIn(tx, actor, query))
  },
)

export const POST = withApi(
  { auth: GOVERNED_MATTER_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Open a governed matter' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, openMatterBody)
    if (!parsed.ok) return parsed.response
    return runMatter(actor, (tx) => openMatterIn(tx, actor, parsed.data), 201)
  },
)
