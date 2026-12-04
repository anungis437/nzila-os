/**
 * GET /api/members/[id]/rights — the member's rights determination under the organization's adopted, versioned rights
 * policy (lib/membership/lifecycle/rights-policy.ts). Documentary facts are evaluated, never changed; with no adopted
 * policy every right reads `no_adopted_policy`. `?unit=<uuid>` (repeatable) narrows bargaining-unit employment.
 * The member or a current membership administrator may read it.
 */
import { withApi, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { lifecycleApiError } from '@/lib/membership/lifecycle/api'
import { readMemberRightsIn } from '@/lib/membership/lifecycle/rights'

export const dynamic = 'force-dynamic'

export const GET = withApi(
  { auth: { required: true, minRole: 'member' }, openapi: { tags: ['Members'], summary: 'Read a member rights determination' } },
  async ({ userId, organizationId, params, request }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    const units = new URL(request.url).searchParams.getAll('unit')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        readMemberRightsIn(tx, { organizationId, actorUserId: userId }, params.id, units.length ? units : undefined),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
