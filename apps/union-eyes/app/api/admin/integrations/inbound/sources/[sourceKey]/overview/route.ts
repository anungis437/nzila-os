import { withApi, z, ApiError } from '@/lib/api/framework'
import { db } from '@/db/db'
import {
  readInboundSource,
  InvalidReceiptCursor,
} from '@/lib/integrations/inbound/admin-read-model'

export const GET = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    query: z.object({
      limit: z.coerce.number().int().min(1).max(50).default(20),
      receipt_cursor: z.string().max(300).optional(),
      receipt_status: z
        .enum(['claimed', 'completed', 'rejected', 'quarantined', 'failed'])
        .optional(),
    }),
  },
  async ({ query, params, organizationId }) => {
    if (!organizationId) throw ApiError.badRequest('Organization context required')
    try {
      const result = await readInboundSource(db, {
        organizationId,
        sourceKey: String(params.sourceKey ?? ''),
        limit: query.limit,
        receiptCursor: query.receipt_cursor,
        receiptStatus: query.receipt_status,
      })
      if (!result) throw ApiError.notFound('Inbound source')
      return result
    } catch (error) {
      if (error instanceof InvalidReceiptCursor) throw ApiError.badRequest('Invalid receipt cursor')
      throw error
    }
  },
)
