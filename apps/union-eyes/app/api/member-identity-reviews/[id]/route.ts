import { withApi, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { isUuid } from '@/lib/authority/store/executor'
import { identityReviewDecisionSchema } from '@/lib/membership/lifecycle/contract'
import { decideMemberIdentityReviewIn } from '@/lib/membership/lifecycle/identity-reviews'
import { lifecycleApiError } from '@/lib/membership/lifecycle/api'
export const dynamic = 'force-dynamic'
export const POST = withApi(
  { auth: { required: true, minRole: 'member' }, body: identityReviewDecisionSchema },
  async ({ userId, organizationId, body, params }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    if (!isUuid(params.id)) throw ApiError.badRequest('Invalid review')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        decideMemberIdentityReviewIn(tx, { organizationId, actorUserId: userId }, params.id, body),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
