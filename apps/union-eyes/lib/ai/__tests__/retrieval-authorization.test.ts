import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  caseAccess: vi.fn(),
  authorizeDocs: vi.fn(),
  docRows: [] as Array<{ id: string; privacyLabel: string; linkedEntityType: string | null; linkedEntityId: string | null }>,
  rls: vi.fn(),
}));

vi.mock('@/lib/services/case-access-service', () => ({ getEffectiveCaseAccess: m.caseAccess }));
vi.mock('@/lib/services/document-authorization-service', () => ({ authorizeDocumentsForActor: m.authorizeDocs }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.rls }));
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { decideRetrievedKnowledge, filterRetrievedKnowledge } from '../retrieval-authorization';

const ORG = '11111111-1111-4111-8111-111111111111';
const CASE_A = '22222222-2222-4222-8222-222222222222';
const CASE_B = '33333333-3333-4333-8333-333333333333';
const DOC = '44444444-4444-4444-8444-444444444444';
const row = (id: string, sourceType: string | null, sourceId: string | null = null, organizationId = ORG) => ({ id, organizationId, sourceType, sourceId });

beforeEach(() => {
  vi.clearAllMocks();
  m.docRows = [];
  m.rls.mockImplementation(async (_scope: unknown, run: (tx: unknown) => Promise<unknown>) => {
    const chain = { select: () => chain, from: () => chain, leftJoin: () => chain, where: async () => m.docRows };
    return run(chain);
  });
  m.caseAccess.mockImplementation(async ({ grievanceId }: { grievanceId: string }) => ({ canViewCase: grievanceId === CASE_A }));
  m.authorizeDocs.mockImplementation(async ({ documents }: { documents: Array<{ id: string }> }) => documents.map((document) => ({ document, allowed: true, reason: 'case_access' })));
});

describe('decideRetrievedKnowledge', () => {
  it('releases organization reference material and consented interview knowledge without a resource lookup, but not rows ingested without an admitted target', async () => {
    const decisions = await decideRetrievedKnowledge({ organizationId: ORG, userId: 'u1', candidates: [row('a', 'cba'), row('b', 'policy'), row('c', 'exit_interview', 'iv-1'), row('d', 'ai_ingest', 'x')] });
    expect(decisions.map((d) => [d.item.id, d.allowed, d.reason])).toEqual([
      ['a', true, 'organization_reference'], ['b', true, 'organization_reference'], ['c', true, 'interview_consent_level'], ['d', false, 'source_type_unrecognized'],
    ]);
    expect(m.caseAccess).not.toHaveBeenCalled();
  });

  it('releases case knowledge only on the kernel case decision for this caller (a role title is not consulted)', async () => {
    const decisions = await decideRetrievedKnowledge({ organizationId: ORG, userId: 'steward-without-relationship', candidates: [row('own', 'grievance', CASE_A), row('other', 'case', CASE_B)] });
    expect(decisions.map((d) => [d.item.id, d.allowed, d.reason])).toEqual([['own', true, 'case_read_authorized'], ['other', false, 'case_read_denied']]);
    expect(m.caseAccess).toHaveBeenCalledWith({ organizationId: ORG, grievanceId: CASE_A, userId: 'steward-without-relationship' });
  });

  it('decides on every call: a relationship revoked between two searches excludes the record on the second', async () => {
    const candidates = [row('own', 'grievance', CASE_A)];
    expect((await filterRetrievedKnowledge({ organizationId: ORG, userId: 'u1', candidates })).map((c) => c.id)).toEqual(['own']);
    m.caseAccess.mockResolvedValueOnce({ canViewCase: false });
    expect(await filterRetrievedKnowledge({ organizationId: ORG, userId: 'u1', candidates })).toEqual([]);
  });

  it('excludes a row of another organization even when its source would be allowed', async () => {
    const [decision] = await decideRetrievedKnowledge({ organizationId: ORG, userId: 'u1', candidates: [row('x', 'policy', null, '99999999-9999-4999-8999-999999999999')] });
    expect(decision).toMatchObject({ allowed: false, reason: 'foreign_organization' });
  });

  it('excludes unrecognized source types, a missing or malformed source id, and a failed decision (fail closed)', async () => {
    m.caseAccess.mockRejectedValueOnce(new Error('kernel storage unavailable'));
    const decisions = await decideRetrievedKnowledge({
      organizationId: ORG, userId: 'u1',
      candidates: [row('e', 'grievance', CASE_A), row('f', 'kb'), row('g', null), row('h', 'grievance', null), row('i', 'document', 'not-a-uuid')],
    });
    expect(decisions.map((d) => [d.item.id, d.allowed, d.reason])).toEqual([
      ['e', false, 'case_read_denied'], ['f', false, 'source_type_unrecognized'], ['g', false, 'source_type_unrecognized'], ['h', false, 'source_missing'], ['i', false, 'source_missing'],
    ]);
  });

  it('releases document knowledge only on the document decision, and never for a document that is not found in the organization', async () => {
    m.docRows = [{ id: DOC, privacyLabel: 'team_confidential', linkedEntityType: 'grievance', linkedEntityId: CASE_B }];
    m.authorizeDocs.mockImplementationOnce(async ({ documents }: { documents: Array<{ id: string }> }) => documents.map((document) => ({ document, allowed: false, reason: 'document_not_authorized' })));
    const missing = '55555555-5555-4555-8555-555555555555';
    const decisions = await decideRetrievedKnowledge({ organizationId: ORG, userId: 'u1', candidates: [row('d1', 'document', DOC), row('d2', 'document', missing)] });
    expect(decisions.map((d) => [d.item.id, d.allowed, d.reason])).toEqual([['d1', false, 'document_denied'], ['d2', false, 'document_denied']]);
    expect(m.authorizeDocs).toHaveBeenCalledWith(expect.objectContaining({ organizationId: ORG, actor: { userId: 'u1' } }));
  });

  it('releases a document the caller may read, and withholds a document with several links if any link is denied', async () => {
    m.docRows = [
      { id: DOC, privacyLabel: 'team_confidential', linkedEntityType: 'grievance', linkedEntityId: CASE_A },
      { id: DOC, privacyLabel: 'team_confidential', linkedEntityType: 'grievance', linkedEntityId: CASE_B },
    ];
    m.authorizeDocs.mockImplementationOnce(async ({ documents }: { documents: Array<{ id: string; linkedEntityId: string }> }) =>
      documents.map((document) => ({ document, allowed: document.linkedEntityId === CASE_A, reason: 'x' })));
    const [multi] = await decideRetrievedKnowledge({ organizationId: ORG, userId: 'u1', candidates: [row('d', 'document', DOC)] });
    expect(multi.allowed).toBe(false);

    m.docRows = [{ id: DOC, privacyLabel: 'team_confidential', linkedEntityType: null, linkedEntityId: null }];
    const [single] = await decideRetrievedKnowledge({ organizationId: ORG, userId: 'u1', candidates: [row('d', 'document', DOC)] });
    expect(single).toMatchObject({ allowed: true, reason: 'document_authorized' });
  });
});
