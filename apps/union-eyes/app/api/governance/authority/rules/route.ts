/**
 * GET  /api/governance/authority/rules — the organization's issuance rules (draft, active, retired) for an active member.
 * POST /api/governance/authority/rules — draft an issuance rule, or every default template, INACTIVE.
 *
 * A draft grants nothing. Only an active member with an adoption capacity may draft (lib/authority/store/lifecycle.ts), and a
 * rule becomes effective only through adoption by two independent adopters on a real source instrument.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { draftDefaultIssuanceRules, draftIssuanceRule } from '@/lib/authority/store/lifecycle'
import { listIssuanceRules } from '@/lib/authority/store/governance-registry'
import { draftRulesBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'List the organization issuance rules' } },
  async ({ organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runAuthority(actor, (exec) => listIssuanceRules(exec, kernelDeps, actor))
  },
)

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Draft an issuance rule (inactive)' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, draftRulesBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      'templates' in parsed.data
        ? draftDefaultIssuanceRules(exec, kernelDeps, actor.organizationId, actor.userId).then((ruleIds) => ({ ruleIds, status: 'draft' }))
        : draftIssuanceRule(exec, kernelDeps, { ...parsed.data, organizationId: actor.organizationId, draftedBy: actor.userId }).then((ruleId) => ({ ruleIds: [ruleId], status: 'draft' })), 201)
  },
)
