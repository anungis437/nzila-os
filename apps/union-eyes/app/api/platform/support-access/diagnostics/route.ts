import { z } from 'zod'
import { withApi } from '@/lib/api/framework'
import { readSupportDiagnostics } from '@/lib/support-access/support-diagnostics'
import { readSupportView, SUPPORT_VIEW_PROJECTION } from '@/lib/support-access/support-view'
export const dynamic = 'force-dynamic'
/**
 * Read-only support data for one organization under a live operational_diagnostics grant (OPS-02). Two projections, neither
 * with case content, member personal data or documents:
 *  - ingestion_state_counts (default): the platform-session-bound database reader's aggregate ingestion states;
 *  - organization_configuration_and_queue_metadata: the scoped support view (lib/support-access/support-view.ts).
 * Every read re-checks the grant on the database clock and is audited in the read's own transaction.
 */
export const GET = withApi(
  {
    auth: { required: true, minRole: 'platform_lead' },
    query: z
      .object({
        organizationId: z.guid(),
        grantId: z.guid(),
        projection: z.enum(['ingestion_state_counts', SUPPORT_VIEW_PROJECTION]).optional(),
      })
      .strict(),
    openapi: {
      tags: ['Operations'],
      summary: 'Purpose-granted read-only support diagnostics without case content',
    },
  },
  async ({ userId, organizationId, query }) => {
    const actor = { userId: userId!, organizationId: organizationId! }
    if (query.projection === SUPPORT_VIEW_PROJECTION)
      return readSupportView(actor, query.organizationId, query.grantId) as unknown as Record<string, unknown>
    return readSupportDiagnostics(actor, query.organizationId, query.grantId)
  },
)
