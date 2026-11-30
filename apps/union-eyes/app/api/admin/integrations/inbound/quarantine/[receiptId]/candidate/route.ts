import { withApi, z, zUUID, ApiError } from '@/lib/api/framework'
import { db } from '@/db/db'
import { findQuarantineCandidate } from '@/lib/integrations/inbound/quarantine-resolution'

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: z.object({ source_record: z.record(z.string(), z.unknown()).optional() }).strict(),
  },
  async ({ organizationId, userId, params, body }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    const receiptId = String(params.receiptId ?? '')
    if (!zUUID.safeParse(receiptId).success) throw ApiError.badRequest('receiptId must be a UUID')
    const result = await findQuarantineCandidate(db, {
      organizationId,
      receiptId,
      reviewerId: userId,
      sourceRecord: body.source_record,
    })
    if (result.code) throw ApiError.conflict(result.code)
    return result
  },
)
