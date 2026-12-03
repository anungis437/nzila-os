import { withApi, ApiError, zUUID } from '@/lib/api/framework'
export const dynamic = 'force-dynamic'
const parameters = (caseId: string, packetId: string) => {
  if (!zUUID.safeParse(caseId).success || !zUUID.safeParse(packetId).success) throw ApiError.notFound('Handoff packet')
}
import { readPacketLifecycle } from '@/lib/representation-workflows/packet-lifecycle'

export const GET = withApi({ auth: { required: true }, entitlement: 'grievance_case_suite', openapi: { tags: ['Grievances'], summary: 'Read exact packet sign-off and recipient acknowledgement' } },
async ({ organizationId, userId, params }) => {
  if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
  parameters(params.id, params.packetId)
  return { data: await readPacketLifecycle({ organizationId, userId }, params.id, params.packetId) }
})
