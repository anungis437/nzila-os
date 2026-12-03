/**
 * POST /api/governance/authority/delegations — delegate named actions of an office for a bounded term.
 *
 * Needs an active delegation rule; the delegator must hold the office mandate the rule names. Non-delegable actions
 * (finance, privileged case material, review powers, supersession of a certified result) are refused by the kernel and the database.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { issueDelegation } from '@/lib/authority/store/lifecycle'
import { issueDelegationBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Delegate named office actions' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, issueDelegationBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      issueDelegation(exec, kernelDeps, { ...parsed.data, organizationId: actor.organizationId, delegatorUserId: actor.userId }), 201)
  },
)
