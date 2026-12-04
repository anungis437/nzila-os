import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ calls: [] as unknown[][], answer: null as unknown, fail: null as Error | null }));
vi.mock('@/lib/api/framework', async () => (await import('@/app/api/__tests__/support/with-api-stub')).frameworkModule);
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (_context: unknown, work: (tx: unknown) => Promise<unknown>) => work({ tx: true }),
}));
vi.mock('@/lib/cases/deadline-window', () => ({
  listAuthorizedDeadlineWindow: async (...args: unknown[]) => {
    state.calls.push(args);
    if (state.fail) throw state.fail;
    return state.answer;
  },
}));

const stub = await import('@/app/api/__tests__/support/with-api-stub');
const request = (query = '') => new Request(`http://localhost/api/deadlines/upcoming${query}`);

beforeEach(() => {
  stub.resetCaller();
  state.calls.length = 0;
  state.fail = null;
  state.answer = { data: [{ id: 'd1' }], pagination: { page: 1, limit: 50, total: 1, totalPages: 1 }, truncated: false };
});

describe('GET /api/deadlines/upcoming', () => {
  it('answers the case-authorized window for the caller, in the list envelope the priorities screen reads', async () => {
    const { GET } = await import('../route');
    // The handler returns the plain window; the real wrapper sends it as { success, data } (the stub hands it back as is).
    expect(await GET(request('?page=2&limit=10'))).toEqual(state.answer);
    expect(state.calls).toEqual([[{ tx: true }, { organizationId: 'org_1', userId: 'u1' }, 'upcoming', { page: 2, limit: 10, offset: 10 }]]);
  });

  it('declares the member floor and the case-suite entitlement', async () => {
    await import('../route');
    expect(stub.declared.at(-1)).toMatchObject({ auth: { required: true, minRole: 'member' }, entitlement: 'grievance_case_suite' });
  });

  it('refuses an unauthenticated caller and malformed pagination before reading anything', async () => {
    const { GET } = await import('../route');
    stub.caller.userId = null;
    expect((await GET(request())).status).toBe(401);
    stub.resetCaller();
    expect((await GET(request('?limit=1000'))).status).toBe(400);
    expect(state.calls).toEqual([]);
  });

  it('does not turn a failed read into an empty list', async () => {
    state.fail = new Error('database unavailable');
    const { GET } = await import('../route');
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('"data":[]');
  });

  it('exports only GET: creating a deadline is POST /api/deadlines', async () => {
    const route = await import('../route');
    expect(Object.keys(route).filter((key) => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(key))).toEqual(['GET']);
  });
});
