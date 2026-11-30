/**
 * API Route: submit an inbound case delivery
 * POST /api/admin/integrations/inbound/sources/[sourceKey]/deliveries
 *
 * An organization administrator submits one event received from an authorized source (for example, a file the source
 * produced). It runs the durable executor (lib/integrations/inbound): claim on the unique (organization, source,
 * idempotency key), pinned mapping, explicit case contract, identity reconciliation, and one transaction holding the
 * case, its identity link, the mandatory audit, the receipt and the outbox event. The answer is the persisted receipt:
 * a replay returns the stored status, never a success that was not recorded. Machine-to-machine delivery (source
 * credentials and signatures) is not part of this route.
 */
import { withApi, z, ApiError } from '@/lib/api/framework';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { DurableInboundCaseExecutor, type InTenantTx } from '@/lib/integrations/inbound';

const bodySchema = z.object({
  idempotency_key: z.string().trim().min(1).max(255),
  source_schema_version: z.string().trim().min(1).max(50),
  payload: z.record(z.string(), z.unknown()),
  expected_mapping_version: z.number().int().positive().optional(),
});

export const POST = withApi(
  {
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: {
      tags: ['Admin', 'Integrations'],
      summary: 'Submit an inbound case delivery',
      description: 'Executes one delivery durably and returns its persisted receipt.',
    },
  },
  async ({ body, params, organizationId }) => {
    if (!organizationId) throw ApiError.badRequest('Organization context required');
    // Each step is its own transaction in the caller's organization, so a claim commits before the work that it guards.
    const inTenantTx: InTenantTx = (org, work) => {
      if (org !== organizationId) throw ApiError.forbidden('A delivery runs only in the caller\'s organization');
      return withRLSContext({ organizationId: org }, work);
    };
    const outcome = await new DurableInboundCaseExecutor({ inTenantTx }).execute({
      organizationId,
      sourceKey: String(params.sourceKey ?? ''),
      idempotencyKey: body.idempotency_key,
      sourceSchemaVersion: body.source_schema_version,
      payload: body.payload,
      ...(body.expected_mapping_version === undefined ? {} : { expectedMappingVersion: body.expected_mapping_version }),
    });
    if (outcome.kind === 'denied') {
      if (outcome.code === 'INVALID_DELIVERY') throw ApiError.badRequest(outcome.code);
      if (outcome.code === 'SOURCE_NOT_AUTHORIZED') throw ApiError.notFound('Inbound source');
      throw ApiError.conflict(outcome.code);
    }
    if (outcome.kind === 'conflict') throw ApiError.conflict(outcome.code);
    return outcome;
  },
);
