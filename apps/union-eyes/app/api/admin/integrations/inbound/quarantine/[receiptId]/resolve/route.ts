/**
 * POST /api/admin/integrations/inbound/quarantine/[receiptId]/resolve — record a reviewer's decision on a quarantined
 * receipt: reject, or approve by naming the existing case the source meant (the authority kernel must allow the reviewer
 * case:transition on it). The link, the decision and the audit commit together; nothing is relinked silently.
 */
import { withApi, z, ApiError, zUUID } from '@/lib/api/framework'
import { db } from '@/db/db'
import { resolveQuarantine } from '@/lib/integrations/inbound'

const bodySchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('rejected'), reason: z.string().trim().min(1).max(1000) }),
  z.object({ decision: z.literal('approved'), reason: z.string().trim().min(1).max(1000), target_case_id: zUUID, source_record: z.record(z.string(), z.unknown()).optional() }),
])

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: { tags: ['Admin', 'Integrations'], summary: 'Resolve a quarantined inbound receipt', description: 'Approve (link to an existing case) or reject, audited.' },
  },
  async ({ body, params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    const receiptId = String(params.receiptId ?? '')
    if (!zUUID.safeParse(receiptId).success) throw ApiError.badRequest('receiptId must be a UUID')
    const result = await resolveQuarantine(db, body.decision === 'approved'
      ? { organizationId, receiptId, reviewerId: userId, decision: 'approved', reason: body.reason, targetCaseId: body.target_case_id, sourceRecord: body.source_record }
      : { organizationId, receiptId, reviewerId: userId, decision: 'rejected', reason: body.reason })
    if (!result.resolved) {
      if (result.code === 'NOT_QUARANTINED') throw ApiError.notFound('Quarantined receipt')
      if (result.code === 'AUTHORITY_DENIED') throw ApiError.forbidden(result.code)
      throw ApiError.conflict(result.code)
    }
    return result
  },
)
