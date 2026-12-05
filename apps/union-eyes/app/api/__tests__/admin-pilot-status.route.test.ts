import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  withApiAuth: vi.fn(),
  hasMinRole: vi.fn(),
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
  buildPilotStatus: vi.fn(),
  auth: vi.fn(),
  dbExecute: vi.fn(),
  tenantContexts: [] as Array<{ organizationId: string }>,
  direct: new Map<string, string>(),
  resolveAccess: vi.fn(),
}));

vi.mock('@/lib/organizations/read-authority', () => ({ resolveOrganizationAccess: m.resolveAccess }));

vi.mock('@/lib/api-auth-guard', () => ({ withApiAuth: m.withApiAuth, hasMinRole: m.hasMinRole }));
vi.mock('@nzila/os-core', () => ({ createLogger: vi.fn(() => m.logger) }));
vi.mock('@/lib/pilot-admin', () => ({ buildPilotStatus: m.buildPilotStatus }));
vi.mock('@nzila/platform-auth/entra/server', () => ({ auth: m.auth }));
vi.mock('@/db', () => ({ db: { execute: m.dbExecute } }));
// Dependency probes are measured by lib/operations/service-probes.ts (its own tests); here none is configured.
vi.mock('@/lib/operations/service-probes', () => {
  const unconfigured = async () => ({ state: 'degraded', note: 'not configured' });
  return { probeCache: unconfigured, probeQueue: unconfigured, probeScanner: unconfigured, probeStorage: unconfigured };
});
// The schema-convergence and isolation measurements run natively (db/__tests__/runtime-probes.postgres.test.ts); here they could not run.
vi.mock('@/lib/operations/runtime-probes', () => ({
  probeSchemaConvergence: async () => ({ state: 'unknown', note: 'catalog admission could not run' }),
  probeTenantIsolation: async () => ({ state: 'unknown', note: 'isolation probe could not run' }),
}));
// The route runs the two organization measurements through `withRLSContext` (the organization's tenant transaction) and the postgres-ping
// probe through `withSystemContext`. Both wrap the operation in a transaction; the RLS mechanism itself is exercised by dedicated tests in
// `apps/union-eyes/lib/db/__tests__/with-rls-context.test.ts`. Here each wrapper is stubbed to invoke the operation with a tx that
// delegates to the same `dbExecute` mock, keeping the assertion on `dbExecute` call-count meaningful while preserving the route's real code
// path (measure users → measure worksites → probe postgres ping). The tenant wrapper also records the organization it was bound to.
vi.mock('@/lib/db/with-rls-context', () => ({
  withSystemContext: (operation: any) => Promise.resolve(operation({ execute: m.dbExecute })),
  withRLSContext: (context: { organizationId: string }, operation: any) => {
    m.tenantContexts.push(context);
    return Promise.resolve(operation({ execute: m.dbExecute }));
  },
}));
vi.mock('drizzle-orm', () => ({
  sql: Object.assign(
    (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings, values }),
    { raw: (v: unknown) => v },
  ),
  // `db/schema-organizations.ts` (and other schema modules transitively
  // imported by the route under test) call `relations(...)` at module
  // load time. Stub it so schema init succeeds without pulling in the
  // real drizzle runtime.
  relations: vi.fn(() => ({})),
}));

async function loadRoute() {
  return import('../admin/pilot-status/route');
}

describe('admin/pilot-status route', () => {
  const originalEnv = { ...process.env };
  beforeEach(() => {
    vi.clearAllMocks();
    m.tenantContexts.length = 0;
    // Reset env each test so secret-presence probes are deterministic.
    process.env = { ...originalEnv };
    process.env.DATABASE_URL = 'postgres://test';
    process.env.AUTH_SECRET = 'test-secret';
    process.env.AZURE_AD_TENANT_ID = 'test-tenant';
    delete process.env.UE_FEATURE_PROFILE;
    delete process.env.NEXT_PUBLIC_UE_DEMO_PROFILE;
    process.env.TARGET_ENVIRONMENT = 'development';

    m.withApiAuth.mockImplementation((handler: any) => (request: NextRequest) => handler(request));
    m.hasMinRole.mockResolvedValue(true);
    m.auth.mockResolvedValue({ userId: 'user-1', orgId: 'org-abc' });
    m.direct = new Map([['org-abc', 'platform_lead']]);
    m.resolveAccess.mockImplementation(async () => ({ direct: m.direct, affiliated: new Set() }));
    // Return SELECT 1's shape for the postgres-ping probe and COUNT's
    // shape for the users/worksites queries. The mock sql template is
    // stringified via its `strings` array; inspect it to decide.
    m.dbExecute.mockImplementation(async (arg: any) => {
      const raw = Array.isArray(arg?.strings) ? arg.strings.join(' ') : String(arg);
      if (/SELECT 1/i.test(raw)) return [{ ok: 1 }];
      return [{ n: 3 }];
    });
    m.buildPilotStatus.mockReturnValue({
      health: { status: 'remediation_in_progress', checks: [] },
      configuration: {},
    });
  });

  it('returns 403 when caller is not platform lead', async () => {
    const { GET } = await loadRoute();
    m.hasMinRole.mockResolvedValueOnce(false);

    const response = await GET(new NextRequest('http://localhost/api/admin/pilot-status'));

    expect(response.status).toBe(403);
  });

  it('runs real DB-backed measurements and surfaces the honest status', async () => {
    const { GET } = await loadRoute();

    const response = await GET(new NextRequest('http://localhost/api/admin/pilot-status'));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toMatchObject({ health: { status: 'remediation_in_progress' } });
    // dbExecute is now called 4x: users, worksites, the postgres
    // ping probe (SELECT 1) and the reminder backlog.
    expect(m.dbExecute).toHaveBeenCalledTimes(4);
    // An unreadable backlog and unconfigured dependencies are unknown, never healthy.
    const byId = Object.fromEntries(payload.operational.map((c: { capabilityId: string; state: string }) => [c.capabilityId, c.state]));
    expect(byId).toMatchObject({ 'UE-QUEUE-DEPTH': 'unknown', 'UE-WORKER-HEARTBEAT': 'unknown', 'UE-REDIS-PING': 'unknown', 'UE-STORAGE-PROBE': 'unknown' });
    // The two organization measurements ran in that organization's own tenant transaction, not as the system role.
    expect(m.tenantContexts).toEqual([{ organizationId: 'org-abc' }, { organizationId: 'org-abc' }]);
    // The route MUST emit an `operational` array with the mandated
    // shape. Every entry needs capabilityId/state/severity/etc.
    expect(Array.isArray(payload.operational)).toBe(true);
    expect(payload.operational.length).toBeGreaterThanOrEqual(20);
    for (const check of payload.operational) {
      expect(check.capabilityId).toBeTruthy();
      expect(['pass', 'warn', 'fail', 'unknown']).toContain(check.state);
      expect(check.evidenceReference).toBeTruthy();
      expect(check.remediationGuidance).toBeTruthy();
    }
    // buildPilotStatus must receive `null` for every unmeasured flag —
    // never a fabricated `true`.
    expect(m.buildPilotStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        vocabularyLoaded: null,
        orgConfigured: null,
        slaThresholdsSet: null,
        auditTrailActive: null,
        usersInvited: 3,
        worksitesConfigured: 3,
      }),
      expect.anything(),
    );
  });

  it('reports null (unmeasured) when the DB queries fail', async () => {
    const { GET } = await loadRoute();
    m.dbExecute.mockRejectedValue(new Error('db-down'));

    const response = await GET(new NextRequest('http://localhost/api/admin/pilot-status'));
    await response.json();

    expect(response.status).toBe(200);
    expect(m.buildPilotStatus).toHaveBeenCalledWith(
      expect.objectContaining({
        usersInvited: null,
        worksitesConfigured: null,
      }),
      expect.anything(),
    );
  });

  // Issue #1118: the organization figures are content of that organization; a platform title gives none of them.
  it.each([
    ['the caller is not a direct member of the session organization', () => { m.direct = new Map([['org-other', 'admin']]); }],
    ['the session names no user', () => { m.auth.mockResolvedValue({ orgId: 'org-abc' }); }],
    ['the session names no organization', () => { m.auth.mockResolvedValue({ userId: 'user-1' }); }],
  ])('measures no organization figure (null, not zero) when %s', async (_label, arrange) => {
    arrange();
    const { GET } = await loadRoute();

    const response = await GET(new NextRequest('http://localhost/api/admin/pilot-status'));

    expect(response.status).toBe(200);
    expect(m.tenantContexts).toEqual([]);
    expect(m.buildPilotStatus).toHaveBeenCalledWith(
      expect.objectContaining({ usersInvited: null, worksitesConfigured: null }),
      expect.anything(),
    );
  });

  it('returns 500 when status computation throws', async () => {
    const { GET } = await loadRoute();
    m.buildPilotStatus.mockImplementationOnce(() => {
      throw new Error('boom');
    });

    const response = await GET(new NextRequest('http://localhost/api/admin/pilot-status'));

    expect(response.status).toBe(500);
  });
});