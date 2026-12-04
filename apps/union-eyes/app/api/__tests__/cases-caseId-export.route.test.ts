import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const m = vi.hoisted(() => ({
  canonical: false,
  auth: vi.fn(),
  getOrganizationIdForUser: vi.fn(),
  getUserRoleInOrganization: vi.fn(),
  requireEntitlement: vi.fn(),
  withRLSContext: vi.fn(),
  buildEvidencePackage: vi.fn(),
  buildEvidenceZip: vi.fn(),
  buildEvidencePdf: vi.fn(),
  auditCaseExport: vi.fn(),
  recordUnionEyesEvidenceExport: vi.fn(),
  db: { select: vi.fn(), execute: vi.fn() },
  findReadableCase: vi.fn(),
  decideCase: vi.fn(),
}));

const mockQuery = {
  from: vi.fn(() => mockQuery),
  where: vi.fn(() => mockQuery),
  limit: vi.fn(() => Promise.resolve([{ claimId: 'case-1' }])),
  orderBy: vi.fn(() => Promise.resolve([{ id: 'row-1' }])),
};

vi.mock('@nzila/platform-auth/entra/server', () => ({ auth: m.auth }));
vi.mock('@/lib/organization-utils', () => ({ getOrganizationIdForUser: m.getOrganizationIdForUser, getUserRoleInOrganization: m.getUserRoleInOrganization }));
vi.mock('@/services/platform-economics/entitlement-guard', () => ({ requireEntitlement: m.requireEntitlement }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.withRLSContext }));
vi.mock('@/lib/evidence-export', () => ({
  buildEvidencePackage: m.buildEvidencePackage,
  buildEvidenceZip: m.buildEvidenceZip,
  buildEvidencePdf: m.buildEvidencePdf,
}));
vi.mock('@/lib/audit-logger', () => ({auditLog:vi.fn().mockResolvedValue(undefined),AuditEventType:{AUTH_FAILED:'AUTH_FAILED'},AuditSeverity:{HIGH:'HIGH'}}));
vi.mock('@/lib/audited-case-mutations', () => ({ auditCaseExport: m.auditCaseExport }));
vi.mock('@/lib/pilot-metrics', () => ({ recordUnionEyesEvidenceExport: m.recordUnionEyesEvidenceExport }));
vi.mock('@/lib/auth/canonical-bootstrap', () => ({currentStateContextEnabled:()=>m.canonical}));
vi.mock('@/db', () => ({ db: m.db }));
vi.mock('@/db/schema', () => ({
  claims: { claimId: 'claimId' },
  claimUpdates: { claimId: 'claimId', createdAt: 'createdAt' },
  auditLogs: { resourceType: 'resourceType', resourceId: 'resourceId', createdAt: 'createdAt' },
}));
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return { ...actual, eq: vi.fn(), and: vi.fn(), desc: vi.fn() };
});


vi.mock('@/lib/authority/store/route-adapter', async (original) => ({
  ...(await original<typeof import('@/lib/authority/store/route-adapter')>()),
  decideCase: m.decideCase,
}));

vi.mock('@/lib/cases/case-authorization', async (original) => ({
  ...(await original<typeof import('@/lib/cases/case-authorization')>()),
  findReadableCase: m.findReadableCase,
}));

async function loadRoute() {
  return import('../cases/[caseId]/export/route');
}

describe('cases/[caseId]/export route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.canonical = false;
    m.findReadableCase.mockImplementation(async () => { const rows = await m.db.select().from({}).where({}).limit(1); return rows[0] ? { ...rows[0], visibility: 'internal' } : null });
    m.auth.mockResolvedValue({ userId: 'user-1' });
    m.getOrganizationIdForUser.mockResolvedValue('org-1');
    m.getUserRoleInOrganization.mockResolvedValue('officer');
    m.requireEntitlement.mockResolvedValue(undefined);
    m.withRLSContext.mockImplementation(async (fn: any) => fn(m.db));
    m.buildEvidencePackage.mockReturnValue({
      pack: { caseId: 'case-1' },
      manifest: { version: 1 },
      verification: { hash: 'abc' },
    });
    m.buildEvidenceZip.mockResolvedValue(Uint8Array.from([1, 2, 3]));
    m.buildEvidencePdf.mockResolvedValue(Uint8Array.from([4, 5, 6]));
    m.auditCaseExport.mockResolvedValue(undefined);
    m.recordUnionEyesEvidenceExport.mockReturnValue(Promise.resolve(undefined));
    m.db.select.mockReturnValue(mockQuery);
    m.decideCase.mockResolvedValue({ effect: 'allow' });
  });

  it('returns 401 when the user is not authenticated', async () => {
    const { GET } = await loadRoute();
    m.auth.mockResolvedValueOnce({ userId: '' });

    const response = await GET(new Request('http://localhost/api/cases/case-1/export'), { params: Promise.resolve({ caseId: 'case-1' }) });

    expect(response.status).toBe(401);
  });

  it('returns 404 when the case is missing', async () => {
    const { GET } = await loadRoute();
    m.withRLSContext.mockImplementationOnce(async (fn: any) => fn(m.db));
    const emptyQuery: any = {
      from: vi.fn(() => emptyQuery),
      where: vi.fn(() => emptyQuery),
      limit: vi.fn(() => Promise.resolve([])),
      orderBy: vi.fn(() => Promise.resolve([])),
    };
    m.db.select.mockReturnValueOnce(emptyQuery);

    const response = await GET(new Request('http://localhost/api/cases/case-1/export'), { params: Promise.resolve({ caseId: 'case-1' }) });

    expect(response.status).toBe(404);
  });

  it('returns 400 for an unsupported format', async () => {
    const { GET } = await loadRoute();

    const response = await GET(new Request('http://localhost/api/cases/case-1/export?format=csv'), { params: Promise.resolve({ caseId: 'case-1' }) });

    expect(response.status).toBe(400);
  });

  it('returns the evidence envelope when requested', async () => {
    const { GET } = await loadRoute();

    const response = await GET(new Request('http://localhost/api/cases/case-1/export?envelope=true'), { params: Promise.resolve({ caseId: 'case-1' }) });
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(payload).toMatchObject({ manifest: { version: 1 }, pack: { caseId: 'case-1' }, verification: { hash: 'abc' } });
    expect(m.auditCaseExport).toHaveBeenCalledWith(expect.objectContaining({ format: 'json' }));
  });

  it('returns zip exports when requested', async () => {
    const { GET } = await loadRoute();

    const response = await GET(new Request('http://localhost/api/cases/case-1/export?format=zip'), { params: Promise.resolve({ caseId: 'case-1' }) });

    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/zip');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(m.buildEvidenceZip).toHaveBeenCalled();
  });
  it('withholds the prepared pack when its mandatory export audit fails', async () => {
    const { GET } = await loadRoute();
    m.auditCaseExport.mockRejectedValueOnce(new Error('Synthetic audit failure'));
    const response = await GET(new Request('http://localhost/api/cases/case-1/export?envelope=true'), { params: Promise.resolve({ caseId: 'case-1' }) });
    expect(response.status).toBe(500);
    expect(response.headers.has('Content-Disposition')).toBe(false);
    expect(await response.json()).not.toHaveProperty('pack');
  });
  it('binds the PDF digest, server seal, actor, case, organization and selected language to the actual response', async () => {
    const { GET } = await loadRoute();
    const bytes = Buffer.from('%PDF-1.7\nSynthetic PDF fixture\n%%EOF');
    m.buildEvidencePackage.mockReturnValueOnce({ pack: { caseId: 'case-1', seal: 'b'.repeat(64) }, verification: { sealValid: true }, manifest: {} });
    m.buildEvidencePdf.mockResolvedValueOnce(bytes);
    const response = await GET(new Request('http://localhost/api/cases/case-1/export?format=pdf&locale=fr-CA'), { params: Promise.resolve({ caseId: 'case-1' }) });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/pdf');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response.headers.get('Content-Digest')).toBe(`sha-256=:${createHash('sha256').update(bytes).digest('base64')}:`);
    for (const [name, value] of Object.entries({ 'X-Evidence-Case-Id': 'case-1', 'X-Evidence-Organization-Id': 'org-1', 'X-Evidence-Actor-Id': 'user-1', 'X-Evidence-Locale': 'fr-CA', 'X-Evidence-Seal-Verified': 'true', 'X-Evidence-Seal': 'b'.repeat(64) })) expect(response.headers.get(name)).toBe(value);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    expect(m.buildEvidencePdf).toHaveBeenCalledWith(expect.anything(), 'fr-CA');
    expect(m.buildEvidencePdf.mock.invocationCallOrder[0]).toBeLessThan(m.auditCaseExport.mock.invocationCallOrder[0]);
  });
  it('does not record a successful export preparation when PDF generation fails', async () => {
    const { GET } = await loadRoute(); m.buildEvidencePdf.mockRejectedValueOnce(new Error('Synthetic renderer failure'));
    const response = await GET(new Request('http://localhost/api/cases/case-1/export?format=pdf'), { params: Promise.resolve({ caseId: 'case-1' }) });
    expect(response.status).toBe(500); expect(m.auditCaseExport).not.toHaveBeenCalled(); expect(response.headers.has('Content-Disposition')).toBe(false);
  });
  it('denies member export on the kernel decision before reading any case or audit data', async () => {
    const { GET } = await loadRoute();
    const { ApiError } = await import('@/lib/api/errors');
    m.findReadableCase.mockRejectedValueOnce(ApiError.forbidden('This action is not permitted for this case.'));
    const response = await GET(new Request('http://localhost/api/cases/case-1/export'), { params: Promise.resolve({caseId:'case-1'}) });
    expect(response.status).toBe(403);
    expect(m.findReadableCase).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: 'user-1' }), 'case-1', false, 'case:export_sealed_evidence');
    expect(m.db.select).not.toHaveBeenCalled();
    expect(m.buildEvidencePackage).not.toHaveBeenCalled();
    expect(m.auditCaseExport).not.toHaveBeenCalled();
  });
  it('reads canonical audit evidence through the bound transaction without querying legacy audit storage', async () => {
    const { GET } = await loadRoute();
    m.canonical = true;
    const canonicalRecord = {auditId:'proof',contentHash:'hash',previousHash:'predecessor',details:{narRecord:{id:'nar'}}};
    m.db.execute.mockResolvedValueOnce([canonicalRecord]);
    const response = await GET(new Request('http://localhost/api/cases/case-1/export'), {params:Promise.resolve({caseId:'case-1'})});
    expect(response.status).toBe(200);
    expect(m.db.select).toHaveBeenCalledTimes(3);
    expect(m.db.execute).toHaveBeenCalledTimes(1);
    expect(m.buildEvidencePackage).toHaveBeenCalledWith(expect.objectContaining({auditTrail:[canonicalRecord],organizationId:'org-1',caseId:'case-1'}));
  });

  describe('classified case documents', () => {
    const restricted = '66666666-6666-4666-8666-666666666666';
    const working = '77777777-7777-4777-8777-777777777777';
    const restrictedAttachment = { documentId: restricted, fileName: 'Restricted medical evaluation.pdf', url: `/api/documents/${restricted}/download` };
    const workingAttachment = { documentId: working, fileName: 'Working file.pdf', url: `/api/documents/${working}/download` };
    const legacyAttachment = { fileName: 'legacy-scan.pdf', url: 'https://blob.example/legacy-scan.pdf' };
    async function exportWith(deniedAction: string | null) {
      m.findReadableCase.mockResolvedValueOnce({ claimId: 'case-1', visibility: 'internal' });
      mockQuery.limit.mockResolvedValueOnce([{ claimId: 'case-1', attachments: [restrictedAttachment, workingAttachment, legacyAttachment] }] as any);
      m.db.execute.mockResolvedValueOnce([
        { id: restricted, uploaded_by: 'member-9', privacy_label: 'team_confidential', contains_legal_privilege: false, third_party_sensitive: true },
        { id: working, uploaded_by: 'staff-2', privacy_label: 'team_confidential', contains_legal_privilege: false, third_party_sensitive: false },
      ]);
      m.decideCase.mockImplementation(async (_tx: unknown, input: { action: string }) => ({ effect: input.action === deniedAction ? 'deny' : 'allow' }));
      const { GET } = await loadRoute();
      const response = await GET(new Request('http://localhost/api/cases/case-1/export?envelope=true'), { params: Promise.resolve({ caseId: 'case-1' }) });
      expect(response.status).toBe(200);
      return m.buildEvidencePackage.mock.calls[0][0];
    }

    it('withholds a medical-flagged document from an exporter without class authority and records it by id, class and reason only', async () => {
      const input = await exportWith('case:read_third_party_restricted');
      expect(m.decideCase).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ caseId: 'case-1', userId: 'user-1', action: 'case:read_third_party_restricted' }));
      expect(input.caseRecord.attachments).toEqual([workingAttachment, legacyAttachment]);
      expect(input.classWithholding).toEqual({
        documentClassPolicy: { version: 'ue-document-class/provisional-1', approvedBy: null },
        included: [{ documentId: working, class: 'union_working' }, { documentId: 'legacy-attachment:2', class: 'union_working' }],
        withheld: [{ documentId: restricted, class: 'third_party_restricted', reason: 'recipient_lacks_class_authority', requiredAuthority: 'case:read_third_party_restricted' }],
      });
      expect(JSON.stringify(input)).not.toContain('Restricted medical evaluation');
    });

    it('includes the same document for an exporter who holds the class authority', async () => {
      const input = await exportWith(null);
      expect(input.caseRecord.attachments).toEqual([restrictedAttachment, workingAttachment, legacyAttachment]);
      expect(input.classWithholding.withheld).toEqual([]);
      expect(input.classWithholding.included).toContainEqual({ documentId: restricted, class: 'third_party_restricted' });
    });
  });
});
