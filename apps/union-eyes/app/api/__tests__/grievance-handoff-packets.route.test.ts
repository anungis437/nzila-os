/**
 * Handoff packet route: what it asks of the wrapper (membership and the case-suite entitlement; the kernel decides per
 * grievance in the service), body validation before any service call, the caller's own organization only, and the service
 * refusals answered as 404 (another organization, a title-only caller who cannot read the case) and 403 (recipient without
 * authority, assembler without export authority). Redaction and revoked grants are proven against real SQL in
 * lib/representation-workflows/__tests__/handoff-packet.pglite.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ assembleHandoffPacket: vi.fn(), listHandoffPackets: vi.fn() }));

vi.mock('@/lib/api/framework', async () => (await import('./support/with-api-stub')).frameworkModule);
vi.mock('@/lib/representation-workflows/handoff-packet', async () => {
  const actual = await vi.importActual<typeof import('@/lib/representation-workflows/handoff-packet')>('@/lib/representation-workflows/handoff-packet');
  return { ...actual, ...m };
});

const { caller, declared, resetCaller } = await import('./support/with-api-stub');
const { ApiError } = await import('@/lib/api/errors');
const GRIEVANCE = '44444444-4444-4444-8444-444444444444';
const st = (r: unknown) => (r instanceof Response ? r.status : 200);
const req = (method: string, body?: unknown) =>
  new Request('http://localhost/api/x', { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const who = { organizationId: 'org_1', userId: 'u1' };

beforeEach(() => {
  vi.clearAllMocks();
  resetCaller();
  caller.params = { id: GRIEVANCE };
  m.assembleHandoffPacket.mockResolvedValue({ packetId: 'p', manifest: {} });
  m.listHandoffPackets.mockResolvedValue([]);
});

describe('grievances/[id]/handoff-packets', () => {
  it('declares membership and the entitlement, no role floor', async () => {
    await import('../grievances/[id]/handoff-packets/route');
    const mine = declared.filter((d) => /handoff packet/i.test(d.openapi?.summary ?? ''));
    expect(mine).toHaveLength(2);
    for (const d of mine) {
      expect(d.auth).toEqual({ required: true });
      expect(d.entitlement).toBe('grievance_case_suite');
    }
  });

  it('assembles for the named recipient with the caller organization', async () => {
    const { POST } = await import('../grievances/[id]/handoff-packets/route');
    expect(st(await POST(req('POST', { recipientUserId: 'national-1' })))).toBe(200);
    expect(m.assembleHandoffPacket).toHaveBeenCalledWith(who, GRIEVANCE, { recipientUserId: 'national-1', handoffRecordId: null });
  });

  it('refuses before the service: no recipient, an organization in the body, a non-uuid grievance, an unauthenticated caller', async () => {
    const { POST } = await import('../grievances/[id]/handoff-packets/route');
    expect(st(await POST(req('POST', {})))).toBe(400);
    expect(st(await POST(req('POST', { recipientUserId: 'r', organizationId: 'org_2' })))).toBe(400);
    caller.params = { id: 'nope' };
    expect(st(await POST(req('POST', { recipientUserId: 'r' })))).toBe(404);
    caller.params = { id: GRIEVANCE };
    caller.userId = null;
    expect(st(await POST(req('POST', { recipientUserId: 'r' })))).toBe(401);
    expect(m.assembleHandoffPacket).not.toHaveBeenCalled();
  });

  it("answers another organization's grievance or a title-only caller 404, and a recipient without authority 403", async () => {
    const { POST, GET } = await import('../grievances/[id]/handoff-packets/route');
    m.assembleHandoffPacket.mockRejectedValueOnce(ApiError.notFound('Grievance'));
    expect(st(await POST(req('POST', { recipientUserId: 'r' })))).toBe(404);
    m.assembleHandoffPacket.mockRejectedValueOnce(ApiError.forbidden('The recipient has no authority to receive this grievance.'));
    expect(st(await POST(req('POST', { recipientUserId: 'r' })))).toBe(403);
    m.listHandoffPackets.mockRejectedValueOnce(ApiError.notFound('Grievance'));
    expect(st(await GET(req('GET')))).toBe(404);
  });
});
