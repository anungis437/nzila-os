import { withApi, ApiError, zUUID } from '@/lib/api/framework'
import { receivedHandoffArchives } from '@/lib/representation-workflows/handoff-archive'
export const dynamic = 'force-dynamic'
export const GET = withApi({ auth: { required: true }, entitlement: 'grievance_case_suite',
  openapi: { tags: ['Grievances'], summary: 'Read your own handoff archive references' } },
async ({ organizationId, userId, params }) => {
  if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
  if (!zUUID.safeParse(params.id).success) throw ApiError.notFound('Grievance')
  return { data: await receivedHandoffArchives({ organizationId, userId }, params.id) }
})
