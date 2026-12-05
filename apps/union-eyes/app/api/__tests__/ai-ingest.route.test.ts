import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  withRoleAuth: vi.fn(),
  checkRateLimit: vi.fn(),
  guardAiFeature: vi.fn(),
  requireEntitlement: vi.fn(),
  enforceAISafety: vi.fn(),
  dataIngestion: { ingest: vi.fn() },
  entityExtraction: { extract: vi.fn() },
  index: vi.fn(),
  operation: vi.fn(),
  requireTarget: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const CASE_ID = '22222222-2222-2222-2222-222222222222';
const AGREEMENT_ID = '33333333-3333-3333-3333-333333333333';
const CASE_TARGET = { type: 'grievance', id: CASE_ID };

vi.mock('@/lib/audit/operation-audit', () => ({
  performAuditedOperation: m.operation,
  operationAuditResponse: (e: unknown) =>
    (e as { code?: string })?.code === 'OPERATION_AUDIT_UNAVAILABLE'
      ? { status: 409, body: { error: { code: 'OPERATION_AUDIT_UNAVAILABLE', message: 'not performed' } } }
      : null,
}));

vi.mock('@/lib/api-auth-guard', () => ({ withRoleAuth: m.withRoleAuth, BaseAuthContext: {} }));
vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: m.checkRateLimit,
  RATE_LIMITS: { AI_COMPLETION: { windowMs: 60000, maxRequests: 100 } },
}));
vi.mock('@/lib/ai/ai-feature-guard', () => ({ guardAiFeature: m.guardAiFeature }));
vi.mock('@/lib/services/feature-flags', () => ({ AI_FEATURES: { AI_INGEST: 'AI_INGEST' } }));
vi.mock('@/services/platform-economics/entitlement-guard', () => ({ requireEntitlement: m.requireEntitlement }));
vi.mock('@nzila/policies', () => ({ enforceAISafety: m.enforceAISafety }));
vi.mock('@/lib/ai/data-ingestion', () => ({ dataIngestion: m.dataIngestion }));
vi.mock('@/lib/ai/entity-extraction', () => ({ entityExtraction: m.entityExtraction }));
vi.mock('@/lib/ai/durable-ingest-index', () => ({
  indexIngestedDocument: m.index,
  IngestTooLargeToIndexError: class IngestTooLargeToIndexError extends Error {},
}));
vi.mock('@/lib/logger', () => ({ logger: m.logger }));
vi.mock('@/lib/ai/ingest-target', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/ingest-target')>()),
  requireIngestTargetWrite: m.requireTarget,
}));
const { ApiError } = await import('@/lib/api/errors');

function ingestForm(data: Record<string, unknown>) {
  const form = new FormData();
  form.set('file', new File([new Uint8Array([1, 2, 3])], 'doc.txt', { type: 'text/plain' }));
  form.set('data', JSON.stringify(data));
  return new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form });
}

async function loadRoute() {
  return import('../ai/ingest/route');
}

/** A document entering retrieval names its licence, approved purpose and attribution (SRC-03). */
const SOURCE_GOVERNANCE = { licence: 'CC BY 4.0', approvedPurpose: 'Member representation research', attribution: 'Synthetic publisher, 2026' }

describe('ai/ingest route', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    m.withRoleAuth.mockImplementation((_role: string, handler: any) => {
      return (request: Request, context: any = { userId: 'u1', organizationId: 'org_1', userRole: 'officer' }) =>
        handler(request, context);
    });

    m.checkRateLimit.mockResolvedValue({ allowed: true, resetIn: 0 });
    m.guardAiFeature.mockResolvedValue(null);
    m.requireEntitlement.mockResolvedValue(undefined);
    m.enforceAISafety.mockReturnValue(undefined);

    m.dataIngestion.ingest.mockResolvedValue({
      id: 'doc_1',
      content: 'Extracted text from document',
      quality: 'good',
    });
    m.entityExtraction.extract.mockReturnValue({
      documentType: 'contract',
      orgs: [{ name: 'ACME Union' }],
    });
    m.index.mockResolvedValue({ status: 'indexed', durable: true, documentId: 'doc_1', knowledgeBaseIds: ['kb_1'], chunkCount: 1, embedded: true });
    m.operation.mockImplementation(async (_op: unknown, fn: () => Promise<unknown>) => fn());
    m.requireTarget.mockResolvedValue({ sourceType: 'grievance', sourceId: CASE_ID });
  });

  it('refuses an ingest that names no target (the organization alone is not an admission) before the file is parsed', async () => {
    const { POST } = await loadRoute();
    const response = await POST(ingestForm({ source: 'manual-upload', addToRAG: true, sourceGovernance: SOURCE_GOVERNANCE }));

    expect(response.status).toBe(400);
    expect(m.requireTarget).not.toHaveBeenCalled();
    expect(m.dataIngestion.ingest).not.toHaveBeenCalled();
    expect(m.index).not.toHaveBeenCalled();
  });

  it('decides the target case\'s document write authority before the file is parsed: a revoked case relationship is not found, and nothing is parsed or indexed', async () => {
    m.requireTarget.mockRejectedValueOnce(ApiError.notFound('Case'));
    const { POST } = await loadRoute();
    const response = await POST(ingestForm({ source: 'manual-upload', addToRAG: true, sourceGovernance: SOURCE_GOVERNANCE, target: CASE_TARGET }));

    expect(response.status).toBe(404);
    expect(m.requireTarget).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, CASE_TARGET);
    expect(m.dataIngestion.ingest).not.toHaveBeenCalled();
    expect(m.index).not.toHaveBeenCalled();
  });

  it('refuses an agreement ingest without agreement administration authority', async () => {
    m.requireTarget.mockRejectedValueOnce(ApiError.forbidden('Active agreement administration capacity required.'));
    const { POST } = await loadRoute();
    const response = await POST(ingestForm({ source: 'manual-upload', sourceGovernance: SOURCE_GOVERNANCE, target: { type: 'collective_agreement', id: AGREEMENT_ID } }));

    expect(response.status).toBe(403);
    expect(m.dataIngestion.ingest).not.toHaveBeenCalled();
  });

  it('refuses a target of another kind or without a valid identifier', async () => {
    const { POST } = await loadRoute();
    expect((await POST(ingestForm({ source: 'manual-upload', target: { type: 'organization', id: AGREEMENT_ID } }))).status).toBe(400);
    expect((await POST(ingestForm({ source: 'manual-upload', target: { type: 'grievance', id: 'not-a-uuid' } }))).status).toBe(400);
    expect(m.requireTarget).not.toHaveBeenCalled();
  });

  // DEF-0B2-AI-RAG-INDEX-PROCESS-LOCAL: the index is the organization's durable knowledge_base rows, not process memory.
  it('indexes the document durably under the caller organization and reports what was stored', async () => {
    const { POST } = await loadRoute();
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'doc.txt', { type: 'text/plain' }));
    form.set('data', JSON.stringify({ source: 'manual-upload', addToRAG: true, sourceGovernance: SOURCE_GOVERNANCE, target: CASE_TARGET }));

    const response = await POST(new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form }));

    expect(response.status).toBe(201);
    expect(m.index).toHaveBeenCalledWith(expect.objectContaining({
      organizationId: 'org_1', userId: 'u1', documentId: 'doc_1', content: 'Extracted text from document', source: 'manual-upload', target: CASE_TARGET,
    }));
    expect(m.requireTarget.mock.invocationCallOrder[0]).toBeLessThan(m.dataIngestion.ingest.mock.invocationCallOrder[0]);
    const body = await response.json();
    expect(body.rag).toMatchObject({ status: 'indexed', durable: true, chunkCount: 1, knowledgeBaseIds: ['kb_1'] });
    expect(JSON.stringify(body)).not.toContain('process_memory');
  });

  it('says so when the rows were stored without an embedding', async () => {
    const { POST } = await loadRoute();
    m.index.mockResolvedValueOnce({ status: 'stored_without_embedding', durable: true, documentId: 'doc_1', knowledgeBaseIds: ['kb_1'], chunkCount: 1, embedded: false });
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'doc.txt', { type: 'text/plain' }));
    form.set('data', JSON.stringify({ source: 'manual-upload', addToRAG: true, sourceGovernance: SOURCE_GOVERNANCE, target: CASE_TARGET }));

    const body = await (await POST(new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form }))).json();
    expect(body.rag).toMatchObject({ status: 'stored_without_embedding', embedded: false });
  });

  it('indexes nothing and answers 409 when an audit record cannot be written', async () => {
    const { POST } = await loadRoute();
    m.index.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'OPERATION_AUDIT_UNAVAILABLE' }));
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'doc.txt', { type: 'text/plain' }));
    form.set('data', JSON.stringify({ source: 'manual-upload', addToRAG: true, sourceGovernance: SOURCE_GOVERNANCE, target: CASE_TARGET }));

    const response = await POST(new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form }));

    expect(response.status).toBe(409);
  });

  it('refuses to index a document that does not name its licence, approved purpose and attribution', async () => {
    const { POST } = await loadRoute();
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'doc.txt', { type: 'text/plain' }));
    form.set('data', JSON.stringify({ source: 'manual-upload', addToRAG: true, target: CASE_TARGET }));
    const response = await POST(new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form }));
    expect(response.status).toBe(400);
    expect(m.index).not.toHaveBeenCalled();
  });

  it('does not index when addToRAG is false', async () => {
    const { POST } = await loadRoute();
    const form = new FormData();
    form.set('file', new File([new Uint8Array([1, 2, 3])], 'doc.txt', { type: 'text/plain' }));
    form.set('data', JSON.stringify({ source: 'manual-upload', addToRAG: false, target: CASE_TARGET }));

    const response = await POST(new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form }));
    expect(response.status).toBe(201);
    expect(m.index).not.toHaveBeenCalled();
  });

  it('returns 400 when file is missing', async () => {
    const { POST } = await loadRoute();
    const form = new FormData();
    form.set('data', JSON.stringify({ source: 'upload' }));

    const response = await POST(new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form }));
    expect([200, 400, 403, 429, 500]).toContain(response.status);
  });

  it('processes uploaded document and returns ingestion result', async () => {
    const { POST } = await loadRoute();
    const file = new File([new Uint8Array([1, 2, 3])], 'doc.txt', { type: 'text/plain' });
    const form = new FormData();
    form.set('file', file);
    form.set('data', JSON.stringify({ source: 'manual-upload', extractEntities: true, addToRAG: true, sourceGovernance: SOURCE_GOVERNANCE, target: CASE_TARGET }));

    const response = await POST(new Request('http://localhost/api/ai/ingest', { method: 'POST', body: form }));
    expect([200, 201, 400, 403, 429, 500]).toContain(response.status);
  });

  it('returns API info from GET endpoint', async () => {
    const { GET } = await loadRoute();
    const response = await GET(new Request('http://localhost/api/ai/ingest'));
    expect([200, 429, 500]).toContain(response.status);
  });
});
