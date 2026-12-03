/**
 * API Route: publish a mapping version for an inbound source
 * POST /api/admin/integrations/inbound/sources/[sourceKey]/mappings
 *
 * A mapping version is immutable and numbered; a receipt pins the version it ran, so a change is a new version and earlier
 * receipts replay unchanged. Audited in the same transaction.
 */
import { withApi, z, ApiError } from '@/lib/api/framework';
import { db } from '@/db/db';
import { publishMappingVersion, SUPPORTED_OPERATIONS } from '@/lib/integrations/inbound';

const fieldSchema = z.object({
  sourceField: z.string().min(1).max(200),
  targetField: z.string().min(1).max(100),
  operation: z.enum(SUPPORTED_OPERATIONS),
  config: z.record(z.string(), z.unknown()),
  required: z.boolean(),
});

const bodySchema = z.object({
  source_schema_version: z.string().trim().min(1).max(50),
  rule: z.object({
    name: z.string().min(1).max(200),
    description: z.string().max(1000).optional(),
    sourceEntityType: z.string().min(1).max(100),
    targetEntityType: z.literal('case'),
    fields: z.array(fieldSchema).min(1).max(100),
  }),
});

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: {
      tags: ['Admin', 'Integrations'],
      summary: 'Publish an inbound mapping version',
      description: 'Adds the next immutable mapping version for an active source.',
    },
  },
  async ({ body, params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required');
    try {
      return await publishMappingVersion(db, {
        organizationId, sourceKey: String(params.sourceKey ?? ''), actorId: userId,
        sourceSchemaVersion: body.source_schema_version, rule: body.rule,
      });
    } catch (error) {
      if (error instanceof Error && error.message === 'INBOUND_SOURCE_NOT_AUTHORIZED') throw ApiError.notFound('Inbound source');
      if (error instanceof Error && error.message === 'INBOUND_SOURCE_REVOKED') throw ApiError.conflict('The source is revoked');
      throw error;
    }
  },
);
