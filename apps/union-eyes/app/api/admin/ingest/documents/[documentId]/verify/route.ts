/**
 * API Route: verify an imported document's content
 * POST /api/admin/ingest/documents/[documentId]/verify
 *
 * The administrator supplies the bytes fetched from where the source holds the file. Their SHA-256 is compared, once,
 * with the digest the source declared at import: digest_verified or digest_mismatch. A document with no declared digest
 * cannot be verified. Malware scanning is not wired, so a verified document is still not available content.
 */
import { withApi, z, ApiError, zUUID } from '@/lib/api/framework';
import { verifyImportedDocumentContent } from '@/lib/ingestion/document-evidence';

const bodySchema = z.object({ content_base64: z.string().min(0).max(22_000_000) });

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    bodyLimitBytes: 24 * 1024 * 1024,
    openapi: {
      tags: ['Admin', 'Ingestion'],
      summary: 'Verify an imported document against its declared digest',
      description: 'Compares the SHA-256 of supplied bytes with the digest the source declared; records the result once.',
    },
  },
  async ({ body, params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required');
    const documentId = String(params.documentId ?? '');
    if (!zUUID.safeParse(documentId).success) throw ApiError.badRequest('Document ID must be a UUID');
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(body.content_base64) || body.content_base64.length % 4 !== 0) {
      throw ApiError.badRequest('content_base64 must be base64');
    }
    const bytes = new Uint8Array(Buffer.from(body.content_base64, 'base64'));
    const outcome = await verifyImportedDocumentContent({ organizationId, documentId, bytes, verifiedBy: userId });
    if (outcome.status === 'refused') {
      if (outcome.reason === 'NOT_AN_IMPORTED_DOCUMENT') throw ApiError.notFound('Imported document');
      throw ApiError.conflict(outcome.reason);
    }
    return outcome;
  },
);
