/**
 * API Route: authorize an inbound integration source
 * POST /api/admin/integrations/inbound/sources
 *
 * An organization administrator authorizes one external source to deliver cases into the organization. The source is
 * tenant-bound (ue_integration_sources) and the authorization is audited in the same transaction.
 */
import { withApi, z, ApiError } from '@/lib/api/framework';
import { db } from '@/db/db';
import { authorizeInboundSource } from '@/lib/integrations/inbound';
import { listInboundSources } from '@/lib/integrations/inbound/admin-read-model';

export const GET = withApi({ rlsOrgContext: true, auth: { minRole: 'admin' },
  query: z.object({ after: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/).optional(), limit: z.coerce.number().int().min(1).max(50).default(20) }),
}, async ({ query, organizationId }) => {
  if (!organizationId) throw ApiError.badRequest('Organization context required');
  return listInboundSources(db, { organizationId, after: query.after, limit: query.limit });
});

const bodySchema = z.object({
  source_key: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/),
});

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: {
      tags: ['Admin', 'Integrations'],
      summary: 'Authorize an inbound integration source',
      description: 'Records an organization administrator\'s authorization of one external source, with its audit, in one transaction.',
    },
  },
  async ({ body, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required');
    return authorizeInboundSource(db, { organizationId, sourceKey: body.source_key, actorId: userId });
  },
);
