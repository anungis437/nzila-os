/**
 * GET /api/governed-matters/report?matterType=… — a de-identified report over the matters of one type the caller handles:
 * counts by state, last act and decided outcome. No identity, title, subject or content (e.g. accommodation medical detail).
 */
import { z } from 'zod'
import { withApi } from '@/lib/api/framework'
import { requireActor } from '@/lib/governance/authority-route-support'
import { MATTER_TYPE_KEYS } from '@/lib/governed-matters/definitions'
import { GOVERNED_MATTER_AUTH, runMatter } from '@/lib/governed-matters/http'
import { reportMattersIn } from '@/lib/governed-matters/store'

export const dynamic = 'force-dynamic'

const reportQuery = z.object({ matterType: z.enum(MATTER_TYPE_KEYS as [string, ...string[]]) }).strict()

export const GET = withApi(
  { auth: GOVERNED_MATTER_AUTH, rlsOrgContext: false, query: reportQuery, openapi: { tags: ['Governance'], summary: 'De-identified governed matter report' } },
  async ({ query, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runMatter(actor, (tx) => reportMattersIn(tx, actor, query.matterType))
  },
)
