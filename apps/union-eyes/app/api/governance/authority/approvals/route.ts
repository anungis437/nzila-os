/**
 * GET /api/governance/authority/approvals — the open approval requests the caller proposed, is named on, or could decide,
 * each with the kernel's current `governance:approve` verdict for the caller. Reading decides nothing; the decision route
 * (approvals/[id]/decisions) decides again.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { listApprovalQueue } from '@/lib/authority/store/governance-registry'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'List the caller governance approval queue' } },
  async ({ organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    return runAuthority(actor, (exec) => listApprovalQueue(exec, kernelDeps, actor))
  },
)
