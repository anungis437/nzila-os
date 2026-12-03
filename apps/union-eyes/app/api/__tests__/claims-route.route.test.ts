import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  crudRoutes: vi.fn(),
  withApi: vi.fn(),
  badRequest: vi.fn(),
  withRLSContext: vi.fn(),
  withSystemRLSContext: vi.fn(),
  claims: { table: 'claims' },
  sql: vi.fn(),
  requireCaseFilingCapacity: vi.fn(),
  persistAtomicAudit: vi.fn(),
}));

vi.mock('@/lib/procedural-rules/grievance-procedure',()=>({recordIntakeProcedureReviewIn:vi.fn(async()=>undefined)}));
vi.mock('@/lib/authority/store/route-adapter',()=>({decideCaseCapabilitiesBatch:vi.fn()}));

vi.mock('@/lib/cases/case-authorization', () => ({ requireCaseFilingCapacity: m.requireCaseFilingCapacity }));

vi.mock('@/lib/api/crud-factory', () => ({
  crudRoutes: m.crudRoutes,
}));
vi.mock('@/lib/api/with-api', () => ({ withApi: m.withApi }));
vi.mock('@/lib/api/errors', () => ({ ApiError: { badRequest: m.badRequest } }));
vi.mock('@/db/schema', () => ({ claims: m.claims }));
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.persistAtomicAudit }));
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: m.withRLSContext,
  withSystemRLSContext: m.withSystemRLSContext,
}));
vi.mock('drizzle-orm', async original => ({ ...(await original<typeof import('drizzle-orm')>()),sql: m.sql }));

async function loadRoute() {
  return import('../claims/route');
}

describe('claims route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    m.requireCaseFilingCapacity.mockResolvedValue(undefined);
    m.persistAtomicAudit.mockResolvedValue(undefined);
    m.crudRoutes.mockReturnValue({
      GET: vi.fn(async () => ({ data: [] })),
      POST: vi.fn(async () => ({ data: { claimId: 'c1' } })),
    });
    m.withApi.mockImplementation((_cfg: unknown, handler: (ctx: any) => Promise<unknown>) => (ctx: any) => handler(ctx));
    m.badRequest.mockImplementation((message: string) => {
      const error = new Error(message);
      (error as Error & { status: number }).status = 400;
      throw error;
    });
    m.sql.mockImplementation((parts: TemplateStringsArray, ...values: unknown[]) => ({ parts, values }));
    m.withRLSContext.mockImplementation(async (_context: { organizationId: string }, fn: (tx: any) => Promise<unknown>) => {
      const tx = {
        execute: vi.fn(async () => [{ max_num: null }]),
        insert: vi.fn(() => ({ values: vi.fn(() => ({ returning: vi.fn(async () => [{ claimId: 'claim_1' }]) })) })),
      };
      return fn(tx);
    });
  });

  it('exports GET and POST handlers', async () => {
    const route = await loadRoute();
    expect(typeof route.GET).toBe('function');
    expect(typeof route.POST).toBe('function');
    expect(m.withApi).toHaveBeenCalledWith(expect.objectContaining({auth:expect.objectContaining({required:true,minRole:'member'})}),expect.any(Function));
  });

  it('POST returns 400 for invalid payload', async () => {
    const { POST } = await loadRoute();
    await expect(POST({ body: { description: 'short' }, organizationId: 'org_1', userId: 'u1' })).rejects.toMatchObject({ status: 400 });
  });

  it('POST returns 400 when organization context is missing', async () => {
    const { POST } = await loadRoute();
    await expect(POST({ body: { description: 'A valid description', claimType: 'other' }, userId: 'u1' })).rejects.toMatchObject({ status: 400 });
  });

  it('POST returns 400 when no JSON object body arrives, instead of creating an empty claim from `{}`', async () => {
    const { POST } = await loadRoute();
    for (const body of [undefined, null, 'text', 7, []]) {
      await expect(POST({ body, organizationId: 'org_1', userId: 'u1' }), String(body)).rejects.toMatchObject({ status: 400 });
    }
    expect(m.withRLSContext).not.toHaveBeenCalled();
  });

  it('POST creates a claim and auto-generates claim number', async () => {
    const { POST } = await loadRoute();
    const result = await POST({
      body: {
        description: 'A valid description for a claim',
        claimType: 'other',
        incidentDate: '2026-01-02',
        priority: 'high',
      },
      organizationId: 'org_1',
      userId: 'u1',
    });

    expect(result).toEqual({ data: { claimId: 'claim_1' } });
    expect(m.withRLSContext).toHaveBeenCalledWith({ organizationId: 'org_1' }, expect.any(Function));
    expect(m.withSystemRLSContext).not.toHaveBeenCalled();
    expect(m.requireCaseFilingCapacity).toHaveBeenCalledWith(expect.anything(), { userId: 'u1', organizationId: 'org_1' }, 'handler');
  });

  it('POST answers 403 and writes nothing when the canonical membership lacks handler filing capacity', async () => {
    const { POST } = await loadRoute();
    const insert = vi.fn();
    const execute = vi.fn();
    m.requireCaseFilingCapacity.mockRejectedValueOnce(Object.assign(new Error('Insufficient permissions'), { status: 403 }));
    m.withRLSContext.mockImplementationOnce(async (_context: { organizationId: string }, fn: (tx: any) => Promise<unknown>) => fn({ execute, insert }));

    await expect(POST({
      body: { description: 'A valid description for a claim', claimType: 'other' },
      organizationId: 'org_1',
      userId: 'u1',
    })).rejects.toMatchObject({ status: 403 });

    expect(execute).not.toHaveBeenCalled();
    expect(insert).not.toHaveBeenCalled();
    expect(m.persistAtomicAudit).not.toHaveBeenCalled();
  });
});
