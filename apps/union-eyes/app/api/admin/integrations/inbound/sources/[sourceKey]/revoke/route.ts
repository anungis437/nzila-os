/**
 * API Route: revoke an inbound integration source
 * POST /api/admin/integrations/inbound/sources/[sourceKey]/revoke
 *
 * Revocation is terminal: the database refuses any new claim on the source. Cases, links and receipts it already produced
 * are kept. Audited in the same transaction.
 */
import { withApi, z, ApiError } from '@/lib/api/framework';
import { db } from '@/db/db';
import { revokeInboundSource } from '@/lib/integrations/inbound';

const bodySchema = z.object({ reason: z.string().trim().min(1).max(500) });

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: {
      tags: ['Admin', 'Integrations'],
      summary: 'Revoke an inbound integration source',
      description: 'Terminal revocation of a source; new deliveries are refused and imported history is kept.',
    },
  },
  async ({ body, params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required');
    const result = await revokeInboundSource(db, { organizationId, sourceKey: String(params.sourceKey ?? ''), actorId: userId, reason: body.reason });
    if (!result.revoked) throw ApiError.notFound('Active inbound source');
    return result;
  },
);
