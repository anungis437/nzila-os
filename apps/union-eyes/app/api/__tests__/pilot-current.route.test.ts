import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  withOrganizationAuth: vi.fn(),
  direct: new Map<string, string>(),
  withRLSContext: vi.fn(),
  withSystemContext: vi.fn(),
  enrollment: [] as unknown[],
  milestones: [] as unknown[],
  caseRows: [] as unknown[],
  executed: [] as string[],
}));

vi.mock('@/lib/organization-middleware', () => ({ withOrganizationAuth: m.withOrganizationAuth }));
vi.mock('@/lib/organizations/read-authority', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/organizations/read-authority')>()),
  resolveOrganizationAccess: async () => ({ direct: m.direct, affiliated: new Set() }),
}));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.withRLSContext, withSystemContext: m.withSystemContext }));
/** The tenant transaction the route reads through: enrollment (limit), milestones (where), then the case statistics. */
const tx = {
  select: () => {
    const chain: any = {
      from: () => chain,
      where: () => Object.assign(Promise.resolve(m.milestones), { limit: async () => m.enrollment }),
    };
    return chain;
  },
  execute: async (query: unknown) => {
    m.executed.push(JSON.stringify(query));
    return m.caseRows;
  },
};
vi.mock('@/db/schema/domains/pilot/pilot-enrollments', () => ({ pilotEnrollments: {} }));
vi.mock('@/db/schema/domains/pilot/pilot-milestones', () => ({ pilotMilestones: {} }));
vi.mock('@/lib/api/standardized-responses', () => ({ ErrorCode: { FORBIDDEN: 'FORBIDDEN' }, standardErrorResponse: vi.fn((code: string, message: string) => new Response(JSON.stringify({ message }), { status: 403 })) }));
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return { ...actual, eq: vi.fn(() => 'eq') };
});

async function loadRoute() {
  return import('../pilot/current/route');
}

describe('pilot/current route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.withOrganizationAuth.mockImplementation((fn: any) => async (_req: NextRequest, context: any = { organizationId: 'org_1', userId: 'u1' }) => fn(_req, context));
    m.direct = new Map([['org_1', 'officer']]);
    m.withRLSContext.mockImplementation(async (_ctx: unknown, fn: any) => fn(tx));
    m.enrollment = [];
    m.milestones = [];
    m.caseRows = [];
    m.executed = [];
  });

  it('returns 403 when lacks role', async () => {
    const { GET } = await loadRoute();
    m.direct = new Map([['org_1', 'steward']]);
    const response = await GET(new NextRequest('http://localhost/api/pilot/current'));
    expect(response.status).toBe(403);
    expect(m.withRLSContext).not.toHaveBeenCalled();
  });

  // Issue #1116: the officer role must be held in the exact organization whose figures are read.
  it.each([
    ['an officer of a different organization', new Map([['org_other', 'president']])],
    ['an administrator of a different organization only', new Map([['org_parent', 'admin']])],
    ['no membership at all', new Map<string, string>()],
  ])('refuses %s and reads nothing', async (_label, direct) => {
    const { GET } = await loadRoute();
    m.direct = direct;
    const response = await GET(new NextRequest('http://localhost/api/pilot/current'));
    expect(response.status).toBe(403);
    expect(m.withRLSContext).not.toHaveBeenCalled();
  });

  it('refuses a context without a user, reading nothing', async () => {
    const { GET } = await loadRoute();
    const response = await GET(new NextRequest('http://localhost/api/pilot/current'), { organizationId: 'org_1' } as never);
    expect(response.status).toBe(403);
    expect(m.withRLSContext).not.toHaveBeenCalled();
  });

  it('serves a direct officer of the organization it reads', async () => {
    const { GET } = await loadRoute();
    const response = await GET(new NextRequest('http://localhost/api/pilot/current'));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ metrics: null });
    expect(m.withRLSContext).toHaveBeenCalledTimes(1);
  });

  // DEF-0B10-PIL-PILOT-CURRENT-…: the reads run under the caller's tenant context, never the system context.
  it('reads under the tenant RLS context of the session organization and never opens the system context', async () => {
    const { GET } = await loadRoute();
    await GET(new NextRequest('http://localhost/api/pilot/current'));
    expect(m.withRLSContext).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, expect.any(Function));
    expect(m.withSystemContext).not.toHaveBeenCalled();
  });

  // DEF-0B10-PIL-PILOT-ADOPTION-…: no row-update proxy, no open case counted as resolved, no stored fallback.
  describe('figures', () => {
    const activeEnrollment = {
      id: 'enr_1', pilotId: 'pilot_1', organizationId: 'org_1', status: 'active', enrolledAt: new Date('2026-01-01T00:00:00Z'),
      organizerAdoptionRate: 77, memberEngagementRate: 66, casesManaged: 42, avgTimeToResolution: 99, healthScore: 81,
    };

    it('reports adoption and engagement as not measured and never the stored enrollment values', async () => {
      m.enrollment = [activeEnrollment];
      m.caseRows = [{ cases_managed: 3, resolved_cases: 1, avg_resolution_hours: 48.4 }];
      const { GET } = await loadRoute();
      const { metrics } = await (await GET(new NextRequest('http://localhost/api/pilot/current'))).json();
      expect(metrics).toMatchObject({ organizerAdoptionRate: null, memberEngagementRate: null, casesManaged: 3, avgTimeToResolution: 48, healthScore: 81 });
      expect(metrics.measurement).toMatchObject({
        organizerAdoptionRate: 'not_measured',
        memberEngagementRate: 'not_measured',
        avgTimeToResolution: 'mean_over_resolved_grievances_created_in_window',
        resolvedCases: 1,
        healthScore: 'stored_enrollment_value',
      });
      // No membership-row edit is read as activity.
      expect(m.executed.join(' ')).not.toContain('organization_members');
      expect(m.executed.join(' ')).not.toContain('updated_at');
    });

    it('does not count an open case as resolved now, and excludes the demo seed', async () => {
      m.enrollment = [activeEnrollment];
      m.caseRows = [{ cases_managed: 2, resolved_cases: 0, avg_resolution_hours: null }];
      const { GET } = await loadRoute();
      const { metrics } = await (await GET(new NextRequest('http://localhost/api/pilot/current'))).json();
      expect(metrics.avgTimeToResolution).toBeNull();
      expect(metrics.measurement.avgTimeToResolution).toBe('not_measured_no_resolved_grievance');
      const query = m.executed.join(' ');
      expect(query).not.toContain('COALESCE(resolved_at, NOW())');
      expect(query).toContain('resolved_at IS NOT NULL');
      expect(query).toContain('GRV-DEMO-%');
    });

    it('reports zero cases, not the stored figure, when no live case exists', async () => {
      m.enrollment = [activeEnrollment];
      m.caseRows = [];
      const { GET } = await loadRoute();
      const { metrics } = await (await GET(new NextRequest('http://localhost/api/pilot/current'))).json();
      expect(metrics.casesManaged).toBe(0);
      expect(metrics.avgTimeToResolution).toBeNull();
    });
  });
});
