/**
 * GET  /api/governance/authority/mandates — the caller's own mandates and delegations (held or issued), with the kernel's current verdict.
 * POST /api/governance/authority/mandates — issue a mandate under the organization's ACTIVE issuance rule.
 *
 * The issuer's capacity, any issuer mandate the rule requires, the holder's eligibility, the rule's power and term ceilings,
 * segregation of duties, recusal and any independent approval bound to this exact instrument are all decided by the kernel
 * (lib/authority/issuance.ts); with no active rule nothing is issued. A mandate expires at its own `expiresAt` and is not
 * effective before the holder accepts it when the rule requires acceptance.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { issueMandate } from '@/lib/authority/store/lifecycle'
import { listOwnInstruments } from '@/lib/authority/store/instrument-listing'
import { issueMandateBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'List own authority instruments' } },
  async ({ organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runAuthority(actor, (exec) => listOwnInstruments(exec, kernelDeps, actor))
  },
)

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Issue a mandate under an active issuance rule' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, issueMandateBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      issueMandate(exec, kernelDeps, { ...parsed.data, organizationId: actor.organizationId, issuerUserId: actor.userId })
        .then(({ mandateId, decision }) => ({ mandateId, ruleId: decision.ruleId, ruleVersion: decision.ruleVersion, requiresAcceptance: decision.requiresAcceptance })), 201)
  },
)
