/**
 * POST /api/admin/integrations/inbound/credentials/[keyId]/revoke — revoke a signing credential (terminal).
 * Requests signed with it are refused from then on. Audited in the same tenant transaction.
 */
import { withApi, ApiError } from '@/lib/api/framework'
import { db } from '@/db/db'
import { revokeSourceCredential } from '@/lib/integrations/inbound'

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    openapi: { tags: ['Admin', 'Integrations'], summary: 'Revoke an inbound signing credential', description: 'Terminal revocation of a key id.' },
  },
  async ({ params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    const result = await revokeSourceCredential(db, { organizationId, keyId: String(params.keyId ?? ''), actorId: userId })
    if (!result.revoked) throw ApiError.notFound('Active inbound credential')
    return result
  },
)
