import { withApi, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { identityReviewRequestSchema } from '@/lib/membership/lifecycle/contract'
import {
  openMemberIdentityReviewIn,
  readMemberIdentityReviewsIn,
} from '@/lib/membership/lifecycle/identity-reviews'
import { lifecycleApiError } from '@/lib/membership/lifecycle/api'
export const dynamic = 'force-dynamic'
export const GET = withApi(
  { auth: { required: true, minRole: 'member' } },
  async ({ userId, organizationId, request }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    const page = new URL(request.url).searchParams.get('page') ?? '1'
    if (!/^\d+$/.test(page)) throw ApiError.badRequest('Invalid page')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        readMemberIdentityReviewsIn(tx, { organizationId, actorUserId: userId }, Number(page)),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
export const POST = withApi(
  { auth: { required: true, minRole: 'member' }, body: identityReviewRequestSchema },
  async ({ userId, organizationId, body }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        openMemberIdentityReviewIn(tx, { organizationId, actorUserId: userId }, body),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
