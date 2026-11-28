/**
 * API Route: declare an expected source manifest
 * POST /api/admin/ingest/manifests
 *
 * Before an import, the organization declares what the source holds: its case ids and how many documents. The declaration
 * is immutable and identified by its digest; an import names it (source_manifest_id) and verification reconciles the batch
 * against it. A batch without one cannot pass verification.
 */
import { withApi, z, ApiError } from '@/lib/api/framework';
import { declareSourceManifest } from '@/lib/ingestion/source-manifest';

const bodySchema = z.object({
  source_system: z.string().trim().min(1).max(100),
  case_ids: z.array(z.string().trim().min(1).max(255)).max(100_000),
  expected_document_count: z.number().int().min(0),
});

export const POST = withApi(
  {
    // ue_ingestion_source_manifests is a tenant table: the declaration runs in the caller's tenant transaction.
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    bodyLimitBytes: 16 * 1024 * 1024,
    openapi: {
      tags: ['Admin', 'Ingestion'],
      summary: 'Declare an expected source manifest',
      description: 'Records, immutably, the case ids and document count a source is expected to hold.',
    },
  },
  async ({ body, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required');
    try {
      return await declareSourceManifest({
        organizationId, sourceSystem: body.source_system, caseIds: body.case_ids,
        expectedDocumentCount: body.expected_document_count, declaredBy: userId,
      });
    } catch (error) {
      if (error instanceof Error && /^SOURCE_MANIFEST_(DUPLICATE_CASE_ID|BLANK_CASE_ID|SOURCE_REQUIRED|DOCUMENT_COUNT_INVALID)$/.test(error.message)) {
        throw ApiError.badRequest(error.message);
      }
      throw error;
    }
  },
);
