import { withApi, ApiError, zUUID } from '@/lib/api/framework'
import { RATE_LIMITS } from '@/lib/rate-limiter'
import { downloadHandoffArchive } from '@/lib/representation-workflows/handoff-archive'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'
export const GET = withApi({ auth: { required: true }, entitlement: 'grievance_case_suite',
  rateLimit: RATE_LIMITS.EXPORTS, openapi: { tags: ['Grievances'], summary: 'Download an audited handoff document archive' } },
async ({ organizationId, userId, params }) => {
  if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
  if (!zUUID.safeParse(params.id).success || !zUUID.safeParse(params.packetId).success) throw ApiError.notFound('Handoff packet')
  const result = await downloadHandoffArchive({ organizationId, userId }, params.id, params.packetId)
  return new Response(new Uint8Array(result.bytes), { headers: {
    'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="handoff-${params.packetId}.zip"`,
    'Content-Length': String(result.bytes.length), 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
    'X-Handoff-Organization': organizationId, 'X-Handoff-Case': params.id, 'X-Handoff-Packet': params.packetId,
    'X-Handoff-Actor': encodeURIComponent(userId), 'X-Handoff-Source-Sha256': result.sourcePacketSha256, 'X-Handoff-Sha256': result.sha256,
    'X-Handoff-Seal-Verified': 'true',
  } })
})
