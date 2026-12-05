/**
 * API Route: apply the payload retention rule to an inbound source
 * POST /api/admin/integrations/inbound/sources/[sourceKey]/retention
 *
 * Expires the original payload of every executed delivery older than the retention period (180 days after execution): the
 * payload becomes the empty object; its digest, receipt and the record of who expired it remain. Pending deliveries are never
 * touched and nothing is deleted. The storage guard enforces the same period. Audited in the same transaction.
 */
import { withApi, z, ApiError } from '@/lib/api/framework';
import { db } from '@/db/db';
import { expireRetainedInboundPayloads } from '@/lib/integrations/inbound';

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: z.object({}).strict(),
    openapi: {
      tags: ['Admin', 'Integrations'],
      summary: 'Expire inbound payloads past the retention period',
      description: 'Replaces the original payload of executed deliveries older than the retention period, keeping digest and receipt.',
    },
  },
  async ({ params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required');
    return expireRetainedInboundPayloads(db, { organizationId, sourceKey: String(params.sourceKey ?? ''), actorId: userId });
  },
);
