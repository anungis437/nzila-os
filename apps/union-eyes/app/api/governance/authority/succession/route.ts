/**
 * POST /api/governance/authority/succession — office succession in ONE transaction.
 *
 * The outgoing holder's executive-office mandates and every delegation they issued are revoked, and the successor's
 * executive-office mandate is issued under the normal rule (including the independent approval bound to the new mandate
 * id). If any step is refused, none happens.
 */
import { withApi } from '@/lib/api/framework'
import { kernelDeps } from '@/lib/authority/store/route-adapter'
import { GOVERNANCE_AUTHORITY_AUTH, parseBody, requireActor, runAuthority } from '@/lib/governance/authority-route-support'
import { succeedOffice } from '@/lib/authority/store/lifecycle'
import { successionBody } from '@/lib/governance/authority-route-schemas'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  { auth: GOVERNANCE_AUTHORITY_AUTH, rlsOrgContext: false, openapi: { tags: ['Governance'], summary: 'Install a successor in an office' } },
  async ({ body, organizationId, userId }) => {
    const actor = requireActor({ organizationId, userId })
    const parsed = parseBody(body, successionBody)
    if (!parsed.ok) return parsed.response
    return runAuthority(actor, (exec) =>
      succeedOffice(exec, kernelDeps, { organizationId: actor.organizationId, issuerUserId: actor.userId, outgoingUserId: parsed.data.outgoingUserId, incoming: parsed.data.incoming }), 201)
  },
)
