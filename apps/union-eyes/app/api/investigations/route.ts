/**
 * GET  /api/investigations — the restricted disciplinary investigations the caller is a live party to.
 * POST /api/investigations — open one: the caller becomes its designated handler; the member it concerns becomes a party.
 *
 * An investigation is a governed matter of type `restricted_investigation` (lib/governed-matters): kept apart from
 * grievances, visible only to its roster, with classified material recorded only by a designated handler.
 */
import { z } from 'zod'
import { withApi } from '@/lib/api/framework'
import { parseBody, requireActor } from '@/lib/governance/authority-route-support'
import { GOVERNED_MATTER_AUTH, openMatterBody, runMatter } from '@/lib/governed-matters/http'
import { listMattersIn, openMatterIn } from '@/lib/governed-matters/store'

export const dynamic = 'force-dynamic'

const openInvestigationBody = openMatterBody.omit({ matterType: true })

export const GET = withApi(
  { auth: GOVERNED_MATTER_AUTH, rlsOrgContext: false, query: z.object({}).strict(), openapi: { tags: ['Governance'], summary: 'List restricted investigations' } },
  async ({ organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runMatter(actor, (tx) => listMattersIn(tx, actor, { matterType: 'restricted_investigation' }))
  },
)

export const POST = withApi(
  { auth: GOVERNED_MATTER_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Open a restricted investigation' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, openInvestigationBody)
    if (!parsed.ok) return parsed.response
    return runMatter(actor, (tx) => openMatterIn(tx, actor, { ...parsed.data, matterType: 'restricted_investigation' }), 201)
  },
)
