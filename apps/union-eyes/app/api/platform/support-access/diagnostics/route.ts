import { z } from 'zod'
import { withApi } from '@/lib/api/framework'
import { readSupportDiagnostics } from '@/lib/support-access/support-diagnostics'
export const dynamic = 'force-dynamic'
export const GET = withApi(
  {
    auth: { required: true, minRole: 'platform_lead' },
    query: z.object({ organizationId: z.guid(), grantId: z.guid() }).strict(),
    openapi: {
      tags: ['Operations'],
      summary: 'Purpose-granted read-only support diagnostics without case content',
    },
  },
  async ({ userId, organizationId, query }) =>
    readSupportDiagnostics(
      { userId: userId!, organizationId: organizationId! },
      query.organizationId,
      query.grantId,
    ),
)
