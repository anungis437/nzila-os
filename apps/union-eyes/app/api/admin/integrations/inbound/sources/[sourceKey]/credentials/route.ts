/**
 * POST /api/admin/integrations/inbound/sources/[sourceKey]/credentials — register a source's signing credential.
 *
 * The administrator gives a key id and a managed secret reference (env://UE_INTEGRATION_<NAME>); the secret itself is
 * never sent or stored. Audited in the same tenant transaction.
 */
import { withApi, z, ApiError } from '@/lib/api/framework'
import { db } from '@/db/db'
import { registerSourceCredential } from '@/lib/integrations/inbound'

const bodySchema = z.object({ key_id: z.string().min(8).max(100), secret_ref: z.string().min(1).max(300) })

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: { tags: ['Admin', 'Integrations'], summary: 'Register an inbound signing credential', description: 'Binds a key id and a managed secret reference to an active source.' },
  },
  async ({ body, params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    const result = await registerSourceCredential(db, {
      organizationId, sourceKey: String(params.sourceKey ?? ''), keyId: body.key_id, secretRef: body.secret_ref, actorId: userId,
    })
    if ('refused' in result) {
      if (result.refused === 'SOURCE_NOT_ACTIVE') throw ApiError.notFound('Active inbound source')
      throw ApiError.badRequest(result.refused)
    }
    return result
  },
)
