import { withApi, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { factCommandSchema } from '@/lib/membership/lifecycle/contract'
import { readMemberLifecycleIn, recordMemberFactIn } from '@/lib/membership/lifecycle/service'
import { lifecycleApiError } from '@/lib/membership/lifecycle/api'
export const dynamic = 'force-dynamic'
export const GET = withApi(
  { auth: { required: true, minRole: 'member' } },
  async ({ userId, organizationId, params, request }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    const raw = new URL(request.url).searchParams.get('page') ?? '1'
    if (!/^\d+$/.test(raw)) throw ApiError.badRequest('Invalid page')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        readMemberLifecycleIn(tx, { organizationId, actorUserId: userId }, params.id, Number(raw)),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
export const POST = withApi(
  { auth: { required: true, minRole: 'member' }, body: factCommandSchema },
  async ({ userId, organizationId, params, body }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        recordMemberFactIn(tx, { organizationId, actorUserId: userId }, params.id, body),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
