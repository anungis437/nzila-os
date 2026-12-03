import { withApi, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { transferRequestSchema } from '@/lib/membership/lifecycle/contract'
import {
  readMemberTransfersIn,
  requestMemberTransferIn,
} from '@/lib/membership/lifecycle/transfers'
import { lifecycleApiError } from '@/lib/membership/lifecycle/api'
export const dynamic = 'force-dynamic'
export const GET = withApi(
  { auth: { required: true, minRole: 'member' } },
  async ({ userId, organizationId, request }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    const raw = new URL(request.url).searchParams.get('page') ?? '1'
    if (!/^\d+$/.test(raw)) throw ApiError.badRequest('Invalid page')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        readMemberTransfersIn(tx, { organizationId, actorUserId: userId }, Number(raw)),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
export const POST = withApi(
  { auth: { required: true, minRole: 'member' }, body: transferRequestSchema },
  async ({ userId, organizationId, body }) => {
    if (!userId || !organizationId) throw ApiError.forbidden('Organization context required')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        requestMemberTransferIn(tx, { organizationId, actorUserId: userId }, body),
      )
    } catch (e) {
      return lifecycleApiError(e)
    }
  },
)
