/**
 * GET  /api/governance/trusteeships — the organization's trusteeships, with the kernel's reading of each (in force,
 *      not yet effective, expired, ended).
 * POST /api/governance/trusteeships — PROPOSE a trusteeship: trustee, scope, source instrument, reason, effective period
 *      and the officer mandates it will suspend. Proposing changes nothing; a governance approval request is opened,
 *      decided through the kernel's `governance:approve`, and applied with .../[id]/activate.
 * See lib/authority/store/trusteeship.ts.
 */
import { withApi } from '@/lib/api/framework'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { listTrusteeships, proposeTrusteeship } from '@/lib/authority/store/trusteeship'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { proposeTrusteeshipBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'List trusteeships' } },
  async ({ organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runAuthority(actor, (exec) => listTrusteeships(exec, kernelDeps, actor))
  },
)

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Propose a trusteeship for kernel approval' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, proposeTrusteeshipBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec, tx) =>
      proposeTrusteeship(exec, kernelDeps, { ...parsed.data, organizationId: actor.organizationId, proposerUserId: actor.userId }, (entry) => persistAtomicAudit(tx, entry)), 201)
  },
)
