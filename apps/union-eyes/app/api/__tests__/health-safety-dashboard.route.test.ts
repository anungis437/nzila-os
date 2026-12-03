import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  withApi: vi.fn(),
  db: { execute: vi.fn<(query?:unknown)=>Promise<Array<Record<string,unknown>>>>(async () => [{ cnt: 0, training_due: 0, last_dt: null }]) },
  withRLSContext: vi.fn(),
  sqlCalls: [] as Array<{ strings: TemplateStringsArray; values: unknown[] }>,
}));

vi.mock('@/lib/api/framework', async () => ({withApi:m.withApi,ApiError:(await import('@/lib/api/errors')).ApiError,z:await import('zod')}));
vi.mock('@/lib/authority/store/route-adapter',()=>({decideCase:vi.fn()}));
vi.mock('@/lib/health-safety/incident-authority',async()=>({...await vi.importActual<typeof import('@/lib/health-safety/incident-authority')>('@/lib/health-safety/incident-authority'),requireIncidentProgram:vi.fn(async()=>undefined)}));
vi.mock('@/lib/audit/atomic-audit',()=>({persistAtomicAudit:vi.fn(async()=>undefined)}));
vi.mock('@/db/db', () => ({ db: m.db }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.withRLSContext }));
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => {
    m.sqlCalls.push({ strings, values });
    return { strings, values };
  };
  return { ...actual, sql: Object.assign(sql, { mapWith: vi.fn() }) };
});

async function loadRoute() {
  // This unit mock returns the handler transport; actual HTTP/native service proof is separate.
  return {GET:(await import('../health-safety/dashboard/route')).GET as unknown as (context:{request:{url:string};organizationId:string|null})=>Promise<{metrics:Record<string,unknown>}>};
}

describe('health-safety/dashboard route (PR #752 round 17)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.sqlCalls.length = 0;
    m.withApi.mockImplementation((_cfg: unknown, handler: (ctx: any) => Promise<unknown>) => (ctx: any) => handler({...ctx,userId:'hs-reader',request:new Request(ctx.request.url)}));
    m.withRLSContext.mockImplementation(async (_scope: unknown, fn: (tx: typeof m.db) => Promise<unknown>) => fn(m.db));
    m.db.execute.mockImplementation(async () => [{ cnt: 0, training_due: 0, last_dt: null }]);
  });

  it('refuses a stale client organization before any query or audit',async()=>{
    const {GET}=await loadRoute();await expect(GET({request:{url:'http://localhost/api/health-safety/dashboard?organizationId=foreign'},organizationId:'org-authenticated'})).rejects.toMatchObject({code:'CONFLICT'});
    expect(m.db.execute).not.toHaveBeenCalled();expect(m.withRLSContext).not.toHaveBeenCalled();
  });
  it('scopes every incident metric to current restricted-case authority and the verified actor organization',async()=>{
    const {GET}=await loadRoute();const result=await GET({request:{url:'http://localhost/api/health-safety/dashboard?period=30d'},organizationId:'org-context-resolved'}) as {metrics:Record<string,unknown>};
    const orgFilters=m.sqlCalls.filter(call=>call.strings[0]==='organization_id = ');expect(orgFilters.length).toBeGreaterThan(0);for(const call of orgFilters)expect(call.values).toEqual(['org-context-resolved']);
    expect(m.sqlCalls.some(call=>call.strings.join('').includes("public.ue_hs_incident_authorized(organization_id,id,'case:read_third_party_restricted')"))).toBe(true);
    expect(m.withRLSContext).toHaveBeenCalledWith({organizationId:'org-context-resolved',userId:'hs-reader'},expect.any(Function));expect(result.metrics.incidentScope).toBe('current_restricted_case_authority');
  });

  // DEF-0B8-HS-DASHBOARD-TRAINING-COMPLIANCE-IS-A-CONSTANT
  it('refuses a request with no organization context instead of reading every organization', async () => {
    const { GET } = await loadRoute();
    await expect(GET({ request: { url: 'http://localhost/api/health-safety/dashboard' }, organizationId: null })).rejects.toThrow('Organization context required');
    expect(m.db.execute).not.toHaveBeenCalled();
  });

  it('reports training compliance as not measured, never as a constant', async () => {
    m.db.execute.mockImplementation(async () => [{ cnt: 7, last_dt: null }]);
    const { GET } = await loadRoute();
    const result = (await GET({ request: { url: 'http://localhost/api/health-safety/dashboard' }, organizationId: 'org-1' })) as { metrics: Record<string, unknown> };
    expect(result.metrics.trainingCompliance).toBeNull();
    expect(result.metrics.trainingCompliance).not.toBe(92);
  });

  it('reports no measurement, not an invented 100% or 90 days, when there are no inspections or incidents', async () => {
    m.db.execute.mockImplementation(async () => [{ cnt: 0, last_dt: null }]);
    const { GET } = await loadRoute();
    const result = (await GET({ request: { url: 'http://localhost/api/health-safety/dashboard' }, organizationId: 'org-1' })) as { metrics: Record<string, unknown> };
    expect(result.metrics.inspectionComplianceRate).toBeNull();
    expect(result.metrics.daysWithoutIncident).toBeNull();
  });

  describe('incident change against the previous period', () => {
    // The first two queries count the incidents of this period and of the one before it.
    async function changeFor(current: number, previous: number) {
      m.db.execute
        .mockImplementationOnce(async () => [{ cnt: current, training_due: 0, last_dt: null }])
        .mockImplementationOnce(async () => [{ cnt: previous, training_due: 0, last_dt: null }]);
      const { GET } = await loadRoute();
      const result = (await GET({ request: { url: 'http://localhost/api/health-safety/dashboard' }, organizationId: 'org-1' })) as { metrics: Record<string, unknown> };
      return result.metrics;
    }

    it('gives no percentage, not 0%, when the previous period had no incident, and still says the count went up', async () => {
      const metrics = await changeFor(5, 0);
      expect(metrics.totalIncidents).toBe(5);
      expect(metrics.incidentChange).toBeNull();
      expect(metrics.incidentTrend).toBe('up');
    });

    it('is stable, with nothing to compare, when neither period had an incident', async () => {
      const metrics = await changeFor(0, 0);
      expect(metrics.incidentChange).toBeNull();
      expect(metrics.incidentTrend).toBe('stable');
    });

    it('gives the percentage against the previous period, with its direction', async () => {
      expect(await changeFor(6, 4)).toMatchObject({ incidentChange: 50, incidentTrend: 'up' });
      expect(await changeFor(3, 4)).toMatchObject({ incidentChange: -25, incidentTrend: 'down' });
      expect(await changeFor(4, 4)).toMatchObject({ incidentChange: 0, incidentTrend: 'stable' });
    });
  });

  it('fails when a query fails, rather than answering success with zeros', async () => {
    m.db.execute.mockRejectedValue(new Error('db down'));
    const { GET } = await loadRoute();
    await expect(GET({ request: { url: 'http://localhost/api/health-safety/dashboard' }, organizationId: 'org-1' })).rejects.toThrow('Failed to load health and safety metrics');
  });
});
