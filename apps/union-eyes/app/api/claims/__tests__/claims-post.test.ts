/**
 * Unit Tests — POST /api/claims
 *
 * Covers the two bugs fixed in the custom POST handler:
 *   1. incidentDate string → Date coercion (Drizzle PgTimestamp requires Date object)
 *   2. null organizationId → clean 400 instead of DB NOT NULL crash
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ──────────────────────────────────────────────────────────────────

// Capture inserted values for assertions
let capturedInsertValues: Record<string, unknown> | null = null;

const filing = vi.hoisted(() => ({ requireCaseFilingCapacity: vi.fn(), recordIntakeReview: vi.fn(async () => undefined) }));
vi.mock('@/lib/procedural-rules/grievance-procedure',()=>({recordIntakeProcedureReviewIn:filing.recordIntakeReview}));

vi.mock('@/lib/cases/case-authorization', () => ({ requireCaseFilingCapacity: filing.requireCaseFilingCapacity }));

vi.mock('@/db/db', () => ({
  db: {
    execute: vi.fn().mockResolvedValue([{ max_num: null }]),
    insert: vi.fn().mockReturnValue({
      values: vi.fn().mockImplementation((vals: Record<string, unknown>) => {
        capturedInsertValues = vals;
        return {
          returning: vi.fn().mockResolvedValue([{
            claimId: '11111111-1111-1111-1111-111111111111',
            claimNumber: 'CLM-20260327-0001',
            claimType: 'grievance_discipline',
            organizationId: '9210418f-6a4f-4dab-a7d2-4450d581dc81',
            memberId: 'user_3BP6IlC0zg9MwHJDDNn7KCcR0MV',
            incidentDate: new Date('2026-03-27'),
            location: 'Main Floor',
            description: 'Test incident',
            desiredOutcome: 'Resolution',
            witnessesPresent: false,
            status: 'submitted',
          }]),
        };
      }),
    }),
  },
}));

vi.mock('@/db/schema', () => ({
  claims: { name: 'claims' },
}));

vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: vi.fn(async () => undefined) }));

vi.mock('@/lib/db/with-rls-context', () => ({
  withSystemContext: vi.fn().mockImplementation((fn: () => Promise<any>) => fn()),
  withSystemRLSContext: vi.fn(),
  withRLSContext: vi.fn().mockImplementation(
    (_context: { organizationId: string }, fn: (tx: any) => Promise<any>) => {
      const tx = {
        execute: vi.fn().mockResolvedValue([{ max_num: null }]),
        insert: vi.fn().mockReturnValue({
          values: vi.fn().mockImplementation((vals: Record<string, unknown>) => {
            capturedInsertValues = vals;
            return {
              returning: vi.fn().mockResolvedValue([{
                claimId: '11111111-1111-1111-1111-111111111111',
                claimNumber: 'CLM-20260327-0001',
                claimType: 'grievance_discipline',
                organizationId: '9210418f-6a4f-4dab-a7d2-4450d581dc81',
                memberId: 'user_3BP6IlC0zg9MwHJDDNn7KCcR0MV',
                incidentDate: new Date('2026-03-27'),
                location: 'Main Floor',
                description: 'Test incident',
                desiredOutcome: 'Resolution',
                witnessesPresent: false,
                status: 'submitted',
              }]),
            };
          }),
        }),
      };
      return fn(tx);
    },
  ),
}));

vi.mock('@/lib/api/with-api', () => ({
  withApi: vi.fn().mockImplementation(
    (_options: any, handler: (ctx: Record<string, unknown>) => Promise<any>) =>
      handler,
  ),
}));

vi.mock('@/lib/api/crud-factory', () => ({
  crudRoutes: vi.fn().mockReturnValue({ GET: vi.fn() }),
}));

vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return { ...actual, sql: Object.assign(vi.fn().mockReturnValue({ sql: 'mock' }), { raw: actual.sql.raw }) };
});

// ── Import handler after mocks are established ─────────────────────────────
// We import the raw handler function (withApi mock returns it directly)
const { POST } = await import('@/app/api/claims/route');
const { withRLSContext, withSystemRLSContext } = await import('@/lib/db/with-rls-context');

// ── Helpers ────────────────────────────────────────────────────────────────

function makeCtx(overrides: Record<string, unknown> = {}) {
  const body = {
    claimType: 'grievance_discipline',
    incidentDate: '2026-03-27',
    description: 'Main floor altercation on March 27th',
    location: 'Main Floor',
    desiredOutcome: 'Written apology and policy change',
    witnessesPresent: false,
    witnessDetails: '',
  };
  return {
    organizationId: '9210418f-6a4f-4dab-a7d2-4450d581dc81',
    userId: 'user_3BP6IlC0zg9MwHJDDNn7KCcR0MV',
    body,
    request: {
      json: vi.fn().mockResolvedValue(body),
    },
    ...overrides,
  };
}

// ── Tests ──────────────────────────────────────────────────────────────────

describe('POST /api/claims', () => {
  beforeEach(() => {
    capturedInsertValues = null;
    vi.clearAllMocks();
    filing.requireCaseFilingCapacity.mockResolvedValue(undefined);
  });

  it('writes nothing when the canonical membership lacks handler filing capacity', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    filing.requireCaseFilingCapacity.mockRejectedValueOnce(Object.assign(new Error('Insufficient permissions'), { code: 'FORBIDDEN' }));

    await expect(handler(makeCtx())).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(filing.requireCaseFilingCapacity).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'user_3BP6IlC0zg9MwHJDDNn7KCcR0MV', organizationId: '9210418f-6a4f-4dab-a7d2-4450d581dc81' },
      'handler',
    );
    expect(capturedInsertValues).toBeNull();
  });

  it('converts incidentDate string to Date before insert', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx());

    expect(capturedInsertValues).not.toBeNull();
    expect(capturedInsertValues!.incidentDate).toBeInstanceOf(Date);
    expect((capturedInsertValues!.incidentDate as Date).toISOString()).toContain('2026-03-27');
  });

  it('generates claimNumber with CLM- prefix', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx());

    expect(capturedInsertValues!.claimNumber).toMatch(/^CLM-\d{8}-\d{4}$/);
  });

  it('sets memberId from userId context, not from body', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx());

    expect(capturedInsertValues!.memberId).toBe('user_3BP6IlC0zg9MwHJDDNn7KCcR0MV');
  });

  it('sets organizationId from auth context', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx());

    expect(capturedInsertValues!.organizationId).toBe('9210418f-6a4f-4dab-a7d2-4450d581dc81');
  });

  it('creates the claim in tenant RLS context for the active organization', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx());

    expect(withRLSContext).toHaveBeenCalledWith(
      { organizationId: '9210418f-6a4f-4dab-a7d2-4450d581dc81' },
      expect.any(Function),
    );
    expect(withSystemRLSContext).not.toHaveBeenCalled();
  });

  it('throws ApiError.badRequest when organizationId is null', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await expect(
      handler(makeCtx({ organizationId: null })),
    ).rejects.toMatchObject({
      message: expect.stringContaining('No active organization'),
    });
  });

  it('does not pass incidentDate as raw string to DB', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx());

    // If this were a string, Drizzle's mapToDriverValue would throw
    // "value.toISOString is not a function"
    expect(typeof capturedInsertValues!.incidentDate).not.toBe('string');
  });

  it('stores a case as not anonymous when the body does not say: the column default is true, and the other two ways of opening a case store false', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx());

    expect(capturedInsertValues!.isAnonymous).toBe(false);
  });

  it('keeps the choice the body makes', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    await handler(makeCtx({ body: { ...makeCtx().body, isAnonymous: true } }));

    expect(capturedInsertValues!.isAnonymous).toBe(true);
  });

  it('returns inserted row data', async () => {
    const handler = POST as any as (ctx: Record<string, unknown>) => Promise<any>;
    const result = await handler(makeCtx()) as { data: Record<string, unknown> };

    expect(result).toHaveProperty('data');
    expect(result.data.claimNumber).toBe('CLM-20260327-0001');
    expect(result.data.claimType).toBe('grievance_discipline');
  });
});
