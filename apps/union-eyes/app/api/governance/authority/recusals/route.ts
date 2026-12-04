/**
 * GET  /api/governance/authority/recusals — the caller's own recusals, and the active recusals of others the caller may lift.
 * POST /api/governance/authority/recusals — the caller recuses THEMSELVES from one resource.
 *
 * A recusal only ever removes authority, so anyone may declare their own; it binds against every source of authority at once.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { listRecusals } from '@/lib/authority/store/governance-registry'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { declareOwnRecusal } from '@/lib/authority/store/lifecycle'
import { declareRecusalBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'List own and liftable recusals' } },
  async ({ organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runAuthority(actor, (exec) => listRecusals(exec, kernelDeps, actor))
  },
)

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Declare own recusal' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, declareRecusalBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      declareOwnRecusal(exec, { organizationId: actor.organizationId, principalUserId: actor.userId, ...parsed.data }).then((recusalId) => ({ recusalId })), 201)
  },
)
