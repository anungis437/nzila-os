/**
 * POST /api/admin/integrations/inbound/sources/[sourceKey]/mappings/[version]/adopt — adopt a published mapping version.
 * Only an adopted version runs; publishing alone changes nothing. Audited in the same tenant transaction.
 */
import { withApi, ApiError } from '@/lib/api/framework'
import { db } from '@/db/db'
import { adoptMappingVersion } from '@/lib/integrations/inbound'

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    openapi: { tags: ['Admin', 'Integrations'], summary: 'Adopt an inbound mapping version', description: 'Makes a published version eligible to run.' },
  },
  async ({ params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    const version = Number(params.version)
    if (!Number.isInteger(version) || version < 1) throw ApiError.badRequest('version must be a positive integer')
    const result = await adoptMappingVersion(db, { organizationId, sourceKey: String(params.sourceKey ?? ''), version, actorId: userId })
    if (!result.adopted) throw ApiError.conflict('No unadopted published version with this number on an active source')
    return result
  },
)
