import { withApi, ApiError, zUUID } from '@/lib/api/framework'
export const dynamic = 'force-dynamic'
const parameters = (caseId: string, packetId: string) => {
  if (!zUUID.safeParse(caseId).success || !zUUID.safeParse(packetId).success) throw ApiError.notFound('Handoff packet')
}
import { attestPacket } from '@/lib/representation-workflows/packet-lifecycle'
import { PacketAttestationCommandSchema } from '@/lib/representation-workflows/packet-lifecycle-contract'

export const POST = withApi({ auth: { required: true }, entitlement: 'grievance_case_suite', body: PacketAttestationCommandSchema, openapi: { tags: ['Grievances'], summary: 'Attest an exact immutable packet as its executive signatory' } },
async ({ organizationId, userId, params, body }) => {
  if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
  parameters(params.id, params.packetId)
  return { data: await attestPacket({ organizationId, userId }, params.id, params.packetId, body) }
})
