/**
 * POST /api/governance/trusteeships/[id]/activate — put an approved trusteeship in force, inside its effective period.
 *
 * The approval bound to it must be satisfied (kernel `governance:approve`) by an approver who is still an active member and
 * is neither the trustee, the proposer nor a suspended officer. In ONE transaction the named officer mandates are suspended
 * (audited by the kernel's writer) and the trusteeship becomes active (audited).
 */
import { withApi } from '@/lib/api/framework'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { activateTrusteeship } from '@/lib/authority/store/trusteeship'
import { GOVERNANCE_AUTHORITY_AUTH, requireActor, requireRouteId, runAuthority } from '@/lib/governance/authority-route-support'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Activate an approved trusteeship' } },
  async ({ params, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const id = requireRouteId(params)
    return runAuthority(actor, (exec, tx) =>
      activateTrusteeship(exec, kernelDeps, { organizationId: actor.organizationId, actorUserId: actor.userId, trusteeshipId: id }, (entry) => persistAtomicAudit(tx, entry)))
  },
)
