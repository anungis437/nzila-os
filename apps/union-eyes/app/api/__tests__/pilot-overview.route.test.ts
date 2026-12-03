import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const m = vi.hoisted(() => ({
  requireUser: vi.fn(),
  hasMinRole: vi.fn(),
  isPlatformAdminUser: vi.fn(),
  resolveOrganizationAccess: vi.fn(),
  performAtomicSystemAuditedOperation: vi.fn(),
  operationAuditResponse: vi.fn(),
  logger: { error: vi.fn() },
  selectQueue: [] as unknown[][],
  executeQueue: [] as unknown[][],
  chainCalls: [] as Array<[string, unknown[]]>,
}));

// A query chain that records its calls and resolves, when awaited, to the next queued result.
function makeSelectChain() {
  const chain: any = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'then') {
          const rows = (m.selectQueue.shift() ?? []) as unknown[];
          return (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows).then(resolve);
        }
        return (...args: unknown[]) => {
          m.chainCalls.push([prop, args]);
          return chain;
        };
      },
    },
  );
  return chain;
}

const mockDb = {
  select: vi.fn(() => makeSelectChain()),
  execute: vi.fn(async () => (m.executeQueue.shift() ?? []) as unknown[]),
};

vi.mock('@/lib/api-auth-guard', () => ({
  requireUser: m.requireUser,
  hasMinRole: m.hasMinRole,
  isPlatformAdminUser: m.isPlatformAdminUser,
}));
vi.mock('@/lib/organizations/read-authority', () => ({
  resolveOrganizationAccess: m.resolveOrganizationAccess,
  isAdministrativeRole: (role: string | undefined) => role === 'admin' || role === 'president',
}));
vi.mock('@/db/db', () => ({ db: mockDb }));
vi.mock('@/lib/audit/operation-audit', () => ({
  performAtomicSystemAuditedOperation: m.performAtomicSystemAuditedOperation,
  operationAuditResponse: m.operationAuditResponse,
}));
vi.mock('@/lib/organization-utils', () => ({ DEFAULT_ORGANIZATION_ID: 'platform_org' }));
vi.mock('@/lib/api/standardized-responses', () => ({
  ErrorCode: { FORBIDDEN: 'FORBIDDEN', INTERNAL_ERROR: 'INTERNAL_ERROR' },
  standardErrorResponse: (code: string, message: string) =>
    new Response(JSON.stringify({ code, message }), { status: code === 'FORBIDDEN' ? 403 : 500 }),
}));
vi.mock('@/lib/logger', () => ({ logger: m.logger }));

async function loadRoute() {
  return import('../pilot/overview/route');
}

const enrollmentRow = (organizationId: string, name: string) => ({
  enrollment: {
    id: `enr_${organizationId}`,
    pilotId: 'pilot_1',
    organizationId,
    enrolledAt: new Date('2026-01-01T00:00:00.000Z'),
    organizerAdoptionRate: 10,
    memberEngagementRate: 20,
    casesManaged: 5,
    avgTimeToResolution: 24,
    healthScore: 80,
  },
  orgName: name,
  orgSlug: name.toLowerCase().replace(/\s+/g, '-'),
});

describe('pilot/overview route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.selectQueue = [];
    m.executeQueue = [];
    m.chainCalls = [];
    m.requireUser.mockResolvedValue({ userId: 'u1', organizationId: 'platform_org' });
    m.hasMinRole.mockResolvedValue(true);
    m.isPlatformAdminUser.mockResolvedValue(false);
    // The caller directly administers org_1 and org_2 and is a plain member of org_3.
    m.resolveOrganizationAccess.mockResolvedValue({
      platform: false,
      direct: new Map([['org_1', 'admin'], ['org_2', 'president'], ['org_3', 'member']]),
      descendants: new Set(),
    });
    m.operationAuditResponse.mockReturnValue(null);
    m.performAtomicSystemAuditedOperation.mockImplementation(async (_op: unknown, work: (tx: unknown) => Promise<unknown>) => work(mockDb));
  });

  it('GET returns 403 when role check fails', async () => {
    m.hasMinRole.mockResolvedValueOnce(false);
    const { GET } = await loadRoute();

    expect((await GET()).status).toBe(403);
    expect(m.performAtomicSystemAuditedOperation).not.toHaveBeenCalled();
  });

  // #1116: a platform title is no mandate for a cross-tenant read.
  it('a platform administrator who directly administers no organization is denied, and nothing is read', async () => {
    m.isPlatformAdminUser.mockResolvedValue(true);
    m.resolveOrganizationAccess.mockResolvedValueOnce({ platform: true, direct: new Map(), descendants: new Set(['org_9']) });
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(403);
    expect(m.resolveOrganizationAccess).toHaveBeenCalledWith('u1');
    expect(m.performAtomicSystemAuditedOperation).not.toHaveBeenCalled();
    expect(mockDb.select).not.toHaveBeenCalled();
  });

  it('a plain member, or a parent administrator through hierarchy only, is denied', async () => {
    m.resolveOrganizationAccess.mockResolvedValueOnce({ platform: false, direct: new Map([['org_3', 'member']]), descendants: new Set(['org_1']) });
    const { GET } = await loadRoute();

    expect((await GET()).status).toBe(403);
    expect(m.performAtomicSystemAuditedOperation).not.toHaveBeenCalled();
  });

  it('scopes both the count and the page to the organizations the caller directly administers', async () => {
    m.selectQueue.push([{ total: 0 }], []);
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(200);
    const wheres = m.chainCalls.filter(([prop]) => prop === 'where').map(([, args]) => new PgDialect().sqlToQuery(args[0] as SQL));
    expect(wheres).toHaveLength(2);
    for (const where of wheres) {
      expect(where.sql).toContain('"pilot_enrollments"."organization_id" in ($');
      expect(where.params).toEqual(['active', 'org_1', 'org_2']);
    }
  });

  it('answers an empty page, not someone else\'s, when none of the administered organizations is enrolled', async () => {
    m.selectQueue.push([{ total: 0 }], []);
    const { GET } = await loadRoute();

    const json = await (await GET()).json();

    expect(json.organizations).toEqual([]);
    expect(json.pagination).toMatchObject({ total: 0, returned: 0 });
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  // DEF-0B10-PIL-PILOT-ADOPTION-…: adoption and engagement are not measured (no membership-row-edit proxy), so the page issues
  // one case-statistics query and no organization_members query.
  it('GET returns organization metrics for the page of active enrollments, with one query per figure', async () => {
    m.selectQueue.push(
      [{ total: 1 }],
      [enrollmentRow('org_1', 'Org 1')],
      [{ organizationId: 'org_1', name: 'Kickoff', description: 'desc', status: 'completed', targetDate: null, completedAt: null }],
    );
    m.executeQueue.push(
      [{ organization_id: 'org_1', cases_managed: 12, resolved_cases: 4, avg_resolution_hours: 48 }],
    );
    const { GET } = await loadRoute();

    const response = await GET();
    const json = await response.json();

    expect(response.status).toBe(200);
    expect(json.organizations).toHaveLength(1);
    expect(json.organizations[0]).toMatchObject({
      organizationId: 'org_1',
      organizationName: 'Org 1',
      organizerAdoptionRate: null,
      memberEngagementRate: null,
      casesManaged: 12,
      avgTimeToResolution: 48,
    });
    expect(json.organizations[0].measurement).toMatchObject({ organizerAdoptionRate: 'not_measured', memberEngagementRate: 'not_measured' });
    expect(json.organizations[0].milestones).toHaveLength(1);
    expect(json.pagination).toEqual({ limit: 25, offset: 0, total: 1, returned: 1 });
    expect(mockDb.execute).toHaveBeenCalledTimes(1);
    const query = JSON.stringify((mockDb.execute.mock.calls as unknown[][])[0][0]);
    expect(query).not.toContain('organization_members');
    expect(query).not.toContain('COALESCE(resolved_at, NOW())');
    expect(query).toContain('GRV-DEMO-%');
  });

  it('F06 A4: attributes figures to the right organization and never reads a neighbor figures', async () => {
    m.selectQueue.push(
      [{ total: 2 }],
      [enrollmentRow('org_1', 'Org 1'), enrollmentRow('org_2', 'Org 2')],
      [
        { organizationId: 'org_1', name: 'Only org 1', description: '', status: 'completed', targetDate: null, completedAt: null },
      ],
    );
    m.executeQueue.push(
      [{ organization_id: 'org_2', cases_managed: 9, resolved_cases: 0, avg_resolution_hours: null }],
    );
    const { GET } = await loadRoute();

    const json = await (await GET()).json();
    const [first, second] = json.organizations;

    // No live case row: zero cases and no resolution time, never the stored enrollment figures (5 cases, 24 h, 10 %, 20 %).
    expect(first).toMatchObject({ organizationId: 'org_1', organizerAdoptionRate: null, memberEngagementRate: null, casesManaged: 0, avgTimeToResolution: null });
    expect(first.milestones).toHaveLength(1);
    // Open cases only: not counted as resolved at the moment of the request.
    expect(second).toMatchObject({ organizationId: 'org_2', organizerAdoptionRate: null, memberEngagementRate: null, casesManaged: 9, avgTimeToResolution: null });
    expect(second.milestones).toHaveLength(0);
  });

  it('F06 A4: bounds the page and records the read', async () => {
    m.selectQueue.push([{ total: 500 }], []);
    const { GET } = await loadRoute();

    const response = await GET(new Request('http://localhost/api/pilot/overview?limit=100000&offset=-5'));
    const json = await response.json();

    expect(json.pagination).toMatchObject({ limit: 100, offset: 0, total: 500, returned: 0 });
    expect(m.chainCalls).toContainEqual(['limit', [100]]);
    expect(m.performAtomicSystemAuditedOperation).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'platform_org',
        userId: 'u1',
        action: 'pilot.overview.read',
        details: { limit: 100, offset: 0, organizationCount: 2 },
      }),
      expect.any(Function),
    );
    expect(mockDb.execute).not.toHaveBeenCalled();
  });

  it('F06 A4: returns nothing when the read cannot be audited', async () => {
    const refusal = { status: 409, body: { error: 'audit' } };
    m.performAtomicSystemAuditedOperation.mockRejectedValueOnce(new Error('audit down'));
    m.operationAuditResponse.mockReturnValueOnce(refusal);
    const { GET } = await loadRoute();

    const response = await GET();

    expect(response.status).toBe(409);
  });

  it('GET returns 500 when the query throws', async () => {
    m.performAtomicSystemAuditedOperation.mockRejectedValueOnce(new Error('db down'));
    const { GET } = await loadRoute();

    expect((await GET()).status).toBe(500);
  });
});
