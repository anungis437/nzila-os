/**
 * GET /api/governance/authority/dormant?principalUserId=… — the authority a membership end left dormant for one principal.
 *
 * Reinstatement is refused while any remains (DORMANT_AUTHORITY_REQUIRES_DISPOSITION). This is the census that refusal
 * counts, describing only the instruments the caller could end now; each is ended through its own governed route, and
 * authority the institution wants to keep is issued afresh after reinstatement, under the rules then in force.
 */
import { z } from 'zod'
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { listDormantAuthority } from '@/lib/authority/store/governance-registry'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, runAuthority, zPrincipal } from '@/lib/governance/authority-route-support'

export const dynamic = 'force-dynamic'

const dormantQuery = z.object({ principalUserId: zPrincipal }).strict()

export const GET = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, query: dormantQuery, openapi: { tags: ['Governance'], summary: 'List dormant authority awaiting disposition' } },
  async ({ query, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runAuthority(actor, (exec) => listDormantAuthority(exec, kernelDeps, { ...actor, principalUserId: query.principalUserId }))
  },
)
