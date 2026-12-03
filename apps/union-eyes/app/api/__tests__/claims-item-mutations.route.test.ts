import { beforeEach, describe, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({
  actor: vi.fn(), readable: vi.fn(), parent: vi.fn(), audit: vi.fn(), tx: vi.fn(), update: vi.fn(),
  row: { priority: 'medium', description: 'Recorded original' } as Record<string, unknown>,
}));
vi.mock('@/lib/api/with-api', () => ({ withApi: (_options: unknown, handler: (ctx: unknown) => unknown) => handler }));
vi.mock('@/lib/cases/case-authorization', () => ({ getCaseActor: h.actor, findReadableCase: h.readable, redactCaseRow: (row: unknown) => row }));
vi.mock('@/lib/procedural-rules/case-source', () => ({ loadProcedureParentIn: h.parent }));
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: h.audit }));
vi.mock('@/lib/cases/claim-detail-query', () => ({ claimDetailQuery: vi.fn() }));
vi.mock('@/lib/cases/claim-identity', () => ({ claimIdentitySelect: vi.fn() }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: h.tx }));
import { PATCH, DELETE } from '../claims/[id]/route';
import { PATCH as canonicalPatch } from '../cases/[caseId]/route';
const id = '11111111-1111-4111-8111-111111111111';
const handler = PATCH as unknown as (context: { params: Record<string, string>; body: unknown }) => Promise<unknown>;
const actor = { userId: 'governed-handler', organizationId: '22222222-2222-4222-8222-222222222222', role: 'steward' };
beforeEach(() => {
  vi.clearAllMocks(); h.row = { priority: 'medium', description: 'Recorded original' };
  h.actor.mockResolvedValue(actor); h.readable.mockResolvedValue({ claimId: id }); h.parent.mockResolvedValue({ governedFormalMirror: false }); h.audit.mockResolvedValue(undefined);
  h.update.mockImplementation((fields: Record<string, unknown>) => Object.assign(h.row, fields));
  h.tx.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
    const before = { ...h.row };
    try { return await fn({ update: () => ({ set: (fields: Record<string, unknown>) => ({ where: async () => { h.update(fields); } }) }) }); }
    catch (error) { h.row = before; throw error; }
  });
});
describe('legacy claim mutation alias uses the canonical case command', () => {
  it('exports the exact same handler and supports both server-owned public-id parameter names', async () => {
    expect(PATCH).toBe(canonicalPatch);
    for (const params of [{ id }, { caseId: id }]) {
      await expect(handler({ params, body: { priority: 'critical', description: 'Reviewed correction' } })).resolves.toMatchObject({ updated: true, claimId: id });
      expect(h.readable).toHaveBeenLastCalledWith(expect.anything(), actor, id, true, 'case:transition');
    }
    expect(h.audit).toHaveBeenCalledTimes(2);
  });
  it.each(['incidentDate', 'claimType', 'isAnonymous', 'status', 'assignedTo', 'memberId', 'organizationId', 'metadata', 'attachments', 'calculationProvenance'])('rejects mixed permitted+%s payloads before opening a write transaction', async field => {
    await expect(handler({ params: { id }, body: { priority: 'high', [field]: 'forbidden' } })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(h.tx).not.toHaveBeenCalled(); expect(h.row.priority).toBe('medium');
  });
  it.each(['CASE-20261129-0001', 'not-a-uuid', ''])('refuses business reference %s before a database lookup', async reference => {
    await expect(handler({ params: { id: reference }, body: { priority: 'high' } })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    expect(h.readable).not.toHaveBeenCalled(); expect(h.tx).not.toHaveBeenCalled();
  });
  it.each([{}, { priority: 'urgent' }, { description: '' }, { location: null }])('refuses an empty or invalid edit body', async body => {
    await expect(handler({ params: { id }, body })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' }); expect(h.tx).not.toHaveBeenCalled();
  });
  it('does not turn a staff title into case authority', async () => {
    h.readable.mockResolvedValue(null);
    await expect(handler({ params: { id }, body: { priority: 'high' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(h.update).not.toHaveBeenCalled(); expect(h.audit).not.toHaveBeenCalled();
  });
  it('refuses correction of an archived original after governed formal continuation', async () => {
    h.parent.mockResolvedValue({ governedFormalMirror: true });
    await expect(handler({ params: { id }, body: { priority: 'high' } })).rejects.toMatchObject({ code: 'CONFLICT' }); expect(h.update).not.toHaveBeenCalled();
  });
  it('rolls back a permitted edit when the mandatory audit cannot commit', async () => {
    h.audit.mockRejectedValue(new Error('controlled case correction audit failure'));
    await expect(handler({ params: { id }, body: { priority: 'high' } })).rejects.toThrow('controlled case correction audit failure');
    expect(h.row.priority).toBe('medium');
  });
  it('retains records and refuses generic deletion without touching any case', async () => {
    await expect((DELETE as unknown as (context: unknown) => Promise<unknown>)({ params: { id } })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(h.tx).not.toHaveBeenCalled(); expect(h.update).not.toHaveBeenCalled();
  });
});
