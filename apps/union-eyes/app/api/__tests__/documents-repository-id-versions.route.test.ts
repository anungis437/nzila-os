/** Handler boundary tests. Authority, storage and scanner are explicit ports; actual restricted-login proof is separate. */
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { caller, declared, resetCaller } from './support/with-api-stub';
const DOC = '11111111-1111-4111-8111-111111111111', INTAKE = '22222222-2222-4222-8222-222222222222';
const VERSION = '33333333-3333-4333-8333-333333333333';
const bytes = Buffer.from('Synthetic next document version');
const hash = createHash('sha256').update(bytes).digest('hex');
const m = vi.hoisted(() => ({
  selectQueue: [] as unknown[][], insert: vi.fn(), update: vi.fn(), audit: vi.fn(), requireWrite: vi.fn(),
  check: vi.fn(), bind: vi.fn(), read: vi.fn(), scan: vi.fn(), block: vi.fn(), imported: vi.fn(), commitImported: vi.fn(), links: vi.fn(),
}));
const tx = {
  select: vi.fn(() => {
    const rows = m.selectQueue.shift() ?? [];
    const chain = { from: () => chain, where: () => chain, orderBy: () => chain,
      limit: () => chain, for: () => chain, then: (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows).then(resolve) };
    return chain;
  }),
  insert: m.insert, update: m.update,
};
vi.mock('@/lib/api/framework', async () => (await import('./support/with-api-stub')).frameworkModule);
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (_scope: unknown, fn: (value: typeof tx) => unknown) => fn(tx) }));
vi.mock('@/lib/documents/case-document-write', () => ({ requireExistingCaseDocumentWriteIn: m.requireWrite }));
vi.mock('@/lib/documents/intake-lifecycle', async original => ({ ...(await original<typeof import('@/lib/documents/intake-lifecycle')>()), checkIntakeForAcceptance: m.check, bindIntakeInTx: m.bind }));
vi.mock('@/lib/documents/intake-storage', () => ({ blobIntakeStorage: { read: m.read } }));
vi.mock('@/lib/security/clamav', () => ({ scanBufferWithClamAV: m.scan }));
vi.mock('@/lib/documents/case-submission-source', () => ({ loadCaseSubmissionSource: async () => null }));
vi.mock('@/lib/documents/document-links', async original => ({ ...(await original<typeof import('@/lib/documents/document-links')>()), readDocumentLinks: m.links }));
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.audit }));
vi.mock('@/lib/services/document-retention-guard', () => ({ getDocumentMutabilityBlockReason: m.block }));
vi.mock('@/lib/ingestion/document-admission', async original => ({ ...(await original<typeof import('@/lib/ingestion/document-admission')>()), prepareImportedVersionAdmission: m.imported, commitImportedVersionAdmission: m.commitImported }));
const intake = () => ({ id: INTAKE, acceptedDocumentId: DOC, acceptedVersionId: VERSION, storageKey: 'private-server-issued-key', contentHash: hash, sizeBytes: bytes.length, mimeType: 'text/plain' });
const doc = () => ({ id: DOC, metadata: {}, uploadedBy: 'u1', importBatchId: null });
async function post(body: unknown = { intakeId: INTAKE }, id = DOC) {
  const { POST } = await import('../documents/repository/[id]/versions/route');
  return POST(new Request(`https://example.test/api/documents/repository/${id}/versions`, { method: 'POST', body: JSON.stringify(body) }), { params: { id } });
}
beforeEach(() => {
  vi.clearAllMocks(); resetCaller(); caller.userId = 'u1'; caller.organizationId = 'org_1';
  m.selectQueue = [[doc()], [doc()], [{ versionNo: 1 }], []];
  m.requireWrite.mockResolvedValue(null); m.block.mockReturnValue(null);
  m.links.mockResolvedValue([{ linkedEntityType: null, linkedEntityId: null }]);
  m.check.mockResolvedValue({ ok: true, replay: false, intake: intake() }); m.read.mockResolvedValue(bytes);
  m.scan.mockResolvedValue({ status: 'clean', engine: 'clamav', scannedAt: '2026-11-30T03:00:00.000Z' });
  m.audit.mockResolvedValue(undefined); m.bind.mockResolvedValue(undefined);
  m.insert.mockReturnValue({ values: vi.fn(() => ({ returning: vi.fn(async () => [{ id: VERSION, documentId: DOC, versionNo: 2, contentHash: hash, uploadedAt: '2026-11-30', storageKey: 'private-server-issued-key' }]) })) });
  m.update.mockReturnValue({ set: vi.fn(() => ({ where: vi.fn(async () => undefined) })) });
});
describe('version intake handler', () => {
  it('declares authenticated per-document authority and owns its short transactions', async () => {
    await post(); const config = declared.at(-1)!;
    expect(config.auth).toEqual({ required: true }); expect(config.rlsOrgContext).toBe(false);
    expect(config.entitlement).toBe('grievance_case_suite');
  });
  it.each([{ blobPath: 'someone-elses-object' }, { fileUrl: 'https://storage.example/owned.pdf' }, { intakeId: INTAKE, fileUrl: 'https://storage.example/owned.pdf' }, { intakeId: 'bad' }])('rejects unissued/mixed file references before accessing storage: %j', async body => {
    expect((await post(body)).status).toBe(400); expect(m.read).not.toHaveBeenCalled(); expect(m.requireWrite).not.toHaveBeenCalled();
  });
  it('rejects malformed document identifiers before any reads', async () => {
    expect((await post({ intakeId: INTAKE }, 'legacy-id')).status).toBe(400); expect(tx.select).not.toHaveBeenCalled();
  });
  it('checks authority twice, scans the exact received bytes, binds and audits; receipt excludes object keys', async () => {
    const response = await post({ intakeId: INTAKE, expectedVersionNo: 1 }); expect(response.status).toBe(200);
    expect(m.requireWrite).toHaveBeenCalledTimes(2); expect(m.requireWrite).toHaveBeenLastCalledWith(tx, { organizationId: 'org_1', userId: 'u1' }, DOC);
    expect(m.scan).toHaveBeenCalledWith(bytes); expect(m.bind).toHaveBeenCalledWith(tx, expect.objectContaining({ intakeId: INTAKE, documentId: DOC, versionId: VERSION }));
    expect(m.audit).toHaveBeenCalledWith(tx, expect.objectContaining({ action: 'document.version_append' }));
    const result = await response.json(); expect(result.data).toMatchObject({ id: VERSION, documentId: DOC, versionNo: 2 });
    expect(JSON.stringify(result)).not.toContain('private-server-issued-key');
  });
  it('denies another uploader before storage verification', async () => {
    m.selectQueue = [[{ ...doc(), uploadedBy: 'someone-else' }]];
    expect((await post()).status).toBe(404); expect(m.check).not.toHaveBeenCalled();
  });
  it('rechecks revoked authority in the final transaction and makes no write', async () => {
    const { ApiError } = await import('@/lib/api/errors');
    m.requireWrite.mockResolvedValueOnce(null).mockRejectedValueOnce(ApiError.notFound('Case'));
    expect((await post()).status).toBe(404); expect(m.insert).not.toHaveBeenCalled(); expect(m.audit).not.toHaveBeenCalled();
  });
  it.each(['infected', 'unavailable'])('does not commit when scanner reports %s', async status => {
    m.scan.mockResolvedValue({ status }); expect((await post()).status).toBe(status === 'infected' ? 400 : 503);
    expect(m.insert).not.toHaveBeenCalled(); expect(m.bind).not.toHaveBeenCalled();
  });
  it('rejects changed bytes and forged checksums', async () => {
    m.read.mockResolvedValue(Buffer.from('Changed'));
    expect((await post()).status).toBe(409); expect(m.scan).not.toHaveBeenCalled();
    m.read.mockResolvedValue(bytes); expect((await post({ intakeId: INTAKE, contentHash: 'f'.repeat(64) })).status).toBe(409);
    expect(m.insert).not.toHaveBeenCalled();
  });
  it('rejects a stale base without acceptance', async () => {
    expect((await post({ intakeId: INTAKE, expectedVersionNo: 2 })).status).toBe(409);
    expect(m.insert).not.toHaveBeenCalled(); expect(m.bind).not.toHaveBeenCalled();
  });
  it('rejects a key already attached elsewhere', async () => {
    m.selectQueue = [[doc()], [doc()], [{ versionNo: 1 }], [{ id: 'other-version' }]];
    expect((await post()).status).toBe(409); expect(m.insert).not.toHaveBeenCalled();
  });
  it('rechecks retention under the document row lock', async () => {
    m.block.mockReturnValueOnce(null).mockReturnValueOnce('LEGAL_HOLD');
    expect((await post()).status).toBe(409); expect(m.insert).not.toHaveBeenCalled();
  });
  it('replays only the actual accepted version after current authority verification, without another scan or audit', async () => {
    m.check.mockResolvedValue({ ok: true, replay: true, intake: intake() });
    m.selectQueue = [[doc()], [doc()], [{ id: VERSION, documentId: DOC, versionNo: 2, contentHash: hash, storageKey: 'private-server-issued-key' }]];
    const response = await post(); expect(response.status).toBe(200); expect((await response.json()).data.replay).toBe(true);
    expect(m.requireWrite).toHaveBeenCalledTimes(2); expect(m.read).not.toHaveBeenCalled(); expect(m.scan).not.toHaveBeenCalled(); expect(m.audit).not.toHaveBeenCalled();
  });
  it('refuses an unreconciled accepted receipt', async () => {
    m.check.mockResolvedValue({ ok: true, replay: true, intake: { ...intake(), acceptedDocumentId: VERSION } });
    expect((await post()).status).toBe(409); expect(m.insert).not.toHaveBeenCalled();
  });
  it.each([['case', null], ['grievance', null], ['unknown', DOC], [null, DOC]])('never treats a malformed %s/%s link as an unlinked document', async (linkedEntityType, linkedEntityId) => {
    m.links.mockResolvedValue([{ linkedEntityType, linkedEntityId }]);
    expect((await post()).status).toBe(404);
    expect(m.check).not.toHaveBeenCalled(); expect(m.read).not.toHaveBeenCalled(); expect(m.insert).not.toHaveBeenCalled(); expect(m.audit).not.toHaveBeenCalled();
  });
  it.each(['case', 'grievance'])('lets only the typed case kernel decide a %s-linked append, before storage and again in the write', async linkType => {
    m.links.mockResolvedValue([{ linkedEntityType: linkType, linkedEntityId: DOC }]);
    m.requireWrite.mockResolvedValue({ kind: linkType === 'case' ? 'claim' : 'grievance', id: DOC });
    m.selectQueue = [[{ ...doc(), uploadedBy: 'someone-else' }], [{ ...doc(), uploadedBy: 'someone-else' }], [{ versionNo: 1 }], []];
    expect((await post()).status).toBe(200); expect(m.requireWrite).toHaveBeenCalledTimes(2);
    const { ApiError } = await import('@/lib/api/errors');
    m.requireWrite.mockReset().mockRejectedValue(ApiError.notFound('Case')); m.insert.mockClear(); m.read.mockClear();
    m.selectQueue = [[doc()]];
    expect((await post()).status).toBe(404); expect(m.read).not.toHaveBeenCalled(); expect(m.insert).not.toHaveBeenCalled();
  });
  it('propagates mandatory audit failure and withholds success', async () => {
    m.audit.mockRejectedValueOnce(new Error('Controlled audit fault'));
    expect((await post()).status).toBe(500);
  });
  it.each(['case', 'grievance'])('reauthorizes %s document modification after storage, refusing a grant revoked during storage I/O before any write', async (linkType) => {
    const { ApiError } = await import('@/lib/api/errors');
    m.links.mockResolvedValue([{ linkedEntityType: linkType, linkedEntityId: DOC }]);
    m.requireWrite.mockResolvedValue({ kind: 'grievance', id: DOC });
    m.read.mockImplementationOnce(async () => { m.requireWrite.mockRejectedValue(ApiError.notFound('Case')); return bytes; });
    expect((await post()).status).toBe(404);
    expect(m.read).toHaveBeenCalledOnce(); expect(m.requireWrite).toHaveBeenCalledTimes(2);
    expect(m.insert).not.toHaveBeenCalled(); expect(m.update).not.toHaveBeenCalled(); expect(m.audit).not.toHaveBeenCalled();
  });
  it.each(['case', 'grievance'])('rereads the actual %s document link after storage instead of reusing the first case decision', async (linkType) => {
    const { ApiError } = await import('@/lib/api/errors');
    let linked = 'first-case';
    m.links.mockImplementation(async () => [{ linkedEntityType: linkType, linkedEntityId: linked }]);
    m.requireWrite.mockImplementation(async () => { if (linked !== 'first-case') throw ApiError.notFound('Case'); return { kind: 'grievance', id: linked }; });
    m.read.mockImplementationOnce(async () => { linked = 'different-case'; return bytes; });
    expect((await post()).status).toBe(404);
    expect(m.insert).not.toHaveBeenCalled(); expect(m.update).not.toHaveBeenCalled(); expect(m.audit).not.toHaveBeenCalled();
  });
});
