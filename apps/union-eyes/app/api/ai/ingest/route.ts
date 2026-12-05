/**
 * AI Data Ingestion API Route
 * 
 * POST /api/ai/ingest
 * - Upload documents for AI processing
 * - Parse PDF, DOCX, CSV, TXT, JSON, Email
 * - Extract orgs and add to RAG
 * - Admitted only against a named case or agreement, on that target's document write authority (lib/ai/ingest-target.ts);
 *   the officer floor, the feature flag and the entitlement remain additional gates
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { withRoleAuth, BaseAuthContext } from '@/lib/api-auth-guard';
import { checkRateLimit, RATE_LIMITS } from '@/lib/rate-limiter';
import { guardAiFeature } from '@/lib/ai/ai-feature-guard';
import { AI_FEATURES } from '@/lib/services/feature-flags';
import { requireEntitlement } from '@/services/platform-economics/entitlement-guard';
import { enforceAISafety } from '@nzila/policies';
import { dataIngestion } from '@/lib/ai/data-ingestion';
import { entityExtraction, ExtractionResult } from '@/lib/ai/entity-extraction';
import { indexIngestedDocument, IngestTooLargeToIndexError, type DurableIndexResult } from '@/lib/ai/durable-ingest-index';
import { operationAuditResponse } from '@/lib/audit/operation-audit';
import { ApiError } from '@/lib/api/errors';
import { standardErrorResponse } from '@/lib/api/standardized-responses';
import { ingestTargetSchema, requireIngestTargetWrite, type IngestTarget } from '@/lib/ai/ingest-target';
import {
  IngestionCapacityError,
  IngestionTooLargeError,
  MAX_INGEST_BODY_BYTES,
  MAX_INGEST_FILE_BYTES,
  admissionWeight,
  readBoundedFormData,
  uploadBudget,
} from '@/lib/ai/ingestion-limits';

// Validation schema. The target is required: an ingest is admitted against a case or an agreement on that target's document write authority
// (lib/ai/ingest-target.ts), never against the organization alone.
const ingestSchema = z.object({
  source: z.string().min(1, 'Source is required'),
  target: ingestTargetSchema,
  jurisdiction: z.string().optional(),
  tags: z.array(z.string()).optional(),
  extractEntities: z.boolean().default(true),
  addToRAG: z.boolean().default(true),
  // A source enters retrieval only with its licence, approved purpose and attribution (SRC-03); nothing is presumed.
  sourceGovernance: z.object({
    licence: z.string().trim().min(2).max(200),
    approvedPurpose: z.string().trim().min(2).max(200),
    attribution: z.string().trim().min(2).max(400),
  }).strict().optional(),
}).refine((v) => !v.addToRAG || v.sourceGovernance, { path: ['sourceGovernance'], message: 'A document added to retrieval names its licence, approved purpose and attribution' });

// Fixed, non-sensitive bodies for resource-limit failures.
function limitResponse(error: unknown): NextResponse | null {
  if (error instanceof IngestionTooLargeError) {
    return NextResponse.json({ error: 'Document exceeds the maximum size of 50MB' }, { status: 413 });
  }
  if (error instanceof IngestionCapacityError) {
    return NextResponse.json(
      { error: 'Document ingestion is busy. Retry shortly.' },
      { status: 503, headers: { 'Retry-After': '5' } },
    );
  }
  return null;
}

/**
 * POST /api/ai/ingest
 * Upload and process document for AI ingestion
 */
export const POST = withRoleAuth('officer', async (request: NextRequest, context: BaseAuthContext) => {
  // 1. Rate limit
  const rl = await checkRateLimit(`ai-ingest:${context.userId}`, RATE_LIMITS.AI_COMPLETION);
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }
  // 2. Feature flag
  const blocked = await guardAiFeature(AI_FEATURES.AI_INGEST, {
    userId: context.userId,
    organizationId: context.organizationId,
  });
  if (blocked) return blocked;
  // 3. Entitlement
  await requireEntitlement(context.organizationId!, 'ai_advanced_insights', context.userId);
  // 4. AI safety policy
  enforceAISafety({
    origin: 'ingest',
    action: 'POST',
    organizationId: context.organizationId,
    userId: context.userId,
    userRole: String(context.userRole ?? 'officer'),
    dataClass: 'internal',
  });
  // 5. Admission. Reserve upload memory before the body is read; shed load instead of queueing sockets.
  let releaseUpload: (() => void) | null = null;
  try {
    releaseUpload = await uploadBudget.acquire(admissionWeight(request, MAX_INGEST_BODY_BYTES));
  } catch (error) {
    return limitResponse(error) ?? NextResponse.json({ error: 'Failed to process document' }, { status: 500 });
  }
  try {
    // Parse multipart form data, aborting once the body exceeds the ceiling
    const formData = await readBoundedFormData(request, MAX_INGEST_BODY_BYTES);
    const file = formData.get('file') as File | null;
    const bodyStr = formData.get('data') as string | null;

    // Validate file
    if (!file) {
      return NextResponse.json(
        { error: 'No file provided' },
        { status: 400 }
      );
    }

    // Parse metadata
    let metadata: {
      source: string;
      target?: IngestTarget;
      jurisdiction?: string;
      tags?: string[];
      extractEntities?: boolean;
      addToRAG?: boolean;
      sourceGovernance?: { licence: string; approvedPurpose: string; attribution: string };
    } = {
      source: 'manual-upload',
    };

    if (bodyStr) {
      try {
        const parsed = JSON.parse(bodyStr);
        metadata = { ...metadata, ...parsed };
      } catch {
        logger.warn('Failed to parse metadata JSON');
      }
    }

    // Validate metadata
    const validation = ingestSchema.safeParse(metadata);
    if (!validation.success) {
      return NextResponse.json(
        { error: 'Invalid metadata', details: validation.error.issues },
        { status: 400 }
      );
    }
    const target = validation.data.target;

    // Enforce the advertised ceiling before the file is copied into memory
    if (file.size > MAX_INGEST_FILE_BYTES) {
      return limitResponse(new IngestionTooLargeError())!;
    }

    // AuthUser has typed `id` and `organizationId` properties
    const userId = context.userId;
    const orgId = context.organizationId;

    if (!orgId || !userId) {
      return NextResponse.json(
        { error: 'Organization context required for document ingestion' },
        { status: 403 }
      );
    }

    // The target's write authority is decided before the file is copied or parsed (and again where the rows are written).
    await requireIngestTargetWrite({ organizationId: orgId, userId }, target);

    // Convert file to buffer
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Determine content type
    const contentType = file.type || 'application/octet-stream';
    const filename = file.name || 'unknown';

    logger.info('Processing document for AI ingestion', {
      filename,
      contentType,
      size: buffer.length,
      userId,
      source: metadata.source,
    });

    // Parse document
    const document = await dataIngestion.ingest(buffer, contentType, filename, {
      source: metadata.source,
      uploadedBy: userId,
      organizationId: orgId,
      jurisdiction: metadata.jurisdiction,
      tags: metadata.tags,
    });

    // Extract orgs if requested
    let extraction: ExtractionResult | null = null;
    if (metadata.extractEntities) {
      extraction = entityExtraction.extract(document.content, {
        jurisdiction: metadata.jurisdiction,
      });

      logger.info('Entities extracted', {
        documentId: document.id,
        entityCount: extraction.orgs.length,
        documentType: extraction.documentType,
      });
    }

    // Add to the retrieval index if requested. The index is durable and tenant-scoped: the organization's own knowledge_base rows (with
    // their embeddings where pgvector is installed), recorded atomically. Nothing is kept in process memory.
    let ragResult: DurableIndexResult | null = null;
    if (metadata.addToRAG) {
      ragResult = await indexIngestedDocument({
        organizationId: orgId,
        userId,
        documentId: document.id,
        title: filename,
        content: document.content,
        source: metadata.source,
        tags: metadata.tags,
        target,
        sourceGovernance: validation.data.sourceGovernance!,
      });

      logger.info('Document added to the knowledge index', {
        documentId: document.id,
        userId,
        status: ragResult.status,
      });
    }

    // Return success
    return NextResponse.json({
      success: true,
      document: {
        id: document.id,
        filename: filename,
        contentLength: document.content.length,
        quality: document.quality,
      },
      extraction: extraction ? {
        documentType: extraction.documentType,
        entityCount: extraction.orgs.length,
        orgs: extraction.orgs.slice(0, 10), // Return first 10
      } : null,
      rag: ragResult,
    }, { status: 201 });

  } catch (error) {
    if (error instanceof ApiError) return standardErrorResponse(error.code, error.message);
    const limited = limitResponse(error);
    if (limited) return limited;
    if (error instanceof IngestTooLargeToIndexError) {
      return NextResponse.json({ error: error.message }, { status: 413 });
    }
    const refused = operationAuditResponse(error);
    if (refused) return NextResponse.json(refused.body, { status: refused.status });
    logger.error('AI ingestion error', { error });

    return NextResponse.json(
      { error: 'Failed to process document' },
      { status: 500 }
    );
  } finally {
    releaseUpload?.();
  }
});

/**
 * GET /api/ai/ingest
 * Get ingestion status or list recent ingestions
 */
export const GET = withRoleAuth('officer', async (_request: NextRequest, context: BaseAuthContext) => {
  // 1. Rate limit
  const rl2 = await checkRateLimit(`ai-ingest-get:${context.userId}`, RATE_LIMITS.AI_COMPLETION);
  if (!rl2.allowed) {
    return NextResponse.json({ error: 'Rate limit exceeded' }, { status: 429 });
  }
  // 2. Feature flag
  const blocked2 = await guardAiFeature(AI_FEATURES.AI_INGEST, {
    userId: context.userId,
    organizationId: context.organizationId,
  });
  if (blocked2) return blocked2;
  return NextResponse.json({
      name: 'AI Data Ingestion API',
      version: '1.0.0',
      supportedFormats: ['pdf', 'docx', 'xlsx', 'csv', 'txt', 'json', 'html', 'eml'],
      maxFileSize: '50MB',
      endpoints: {
        POST: {
          description: 'Upload and process document',
          body: {
            file: 'File (required)',
            data: 'JSON string with metadata (required): { source, target: { type: "case" | "grievance" | "collective_agreement", id } }',
          },
        },
        GET: {
          description: 'Get API info or document status',
          params: {
            action: 'stats | status',
            documentId: 'Specific document ID',
          },
        },
      },
    });
});
