import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  withApi: vi.fn(),
  withRLSContext: vi.fn(),
  buildUnionEvidencePack: vi.fn(),
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
  auditLog: vi.fn(),
  recordUnionEyesCaseCreated: vi.fn(),
  sql: vi.fn(),
  badRequest: vi.fn(),
  requireCaseFilingCapacity: vi.fn(),
  batch:vi.fn(),
  recordIntakeReview:vi.fn(),
}));

vi.mock('@/lib/procedural-rules/grievance-procedure',()=>({recordIntakeProcedureReviewIn:m.recordIntakeReview}));
vi.mock('@/lib/authority/store/route-adapter',()=>({decideCaseCapabilitiesBatch:m.batch}));
vi.mock('@/lib/api/framework', () => ({ withApi: m.withApi, ApiError: { badRequest: m.badRequest } }));
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.withRLSContext }));
vi.mock('@/lib/evidence', () => ({ buildUnionEvidencePack: m.buildUnionEvidencePack }));
vi.mock('@/lib/logger', () => ({ logger: m.logger }));
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.auditLog }));
vi.mock('@/lib/pilot-metrics', () => ({ recordUnionEyesCaseCreated: m.recordUnionEyesCaseCreated }));
vi.mock('drizzle-orm', async (importOriginal) => ({ ...(await importOriginal<typeof import('drizzle-orm')>()), sql: Object.assign(m.sql,{raw:(value:string)=>({raw:value})}) }));

vi.mock('@/lib/cases/case-authorization', () => ({
  getCaseActor: vi.fn().mockResolvedValue({ userId: 'u1', organizationId: 'org_1', role: 'member' }),
  caseReadScope: vi.fn(() => 'owned-case-scope'),
  caseTriageQueueScope: vi.fn(() => 'triage-queue-scope'),
  requireCaseFilingCapacity: m.requireCaseFilingCapacity,
}));

async function loadRoute() {
  // withApi is deliberately replaced by the raw handler boundary in this unit suite.
  return await import('../cases/route') as unknown as {
    GET(context: Record<string, unknown>): Promise<{ data: Record<string, unknown>[] }>;
    POST(context: Record<string, unknown>): Promise<Response>;
  };
}

describe('cases route', () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
    m.withRLSContext.mockReset();
    m.batch.mockReset();
    m.batch.mockImplementation(async(_tx,input)=>new Map(input.caseIds.map((id:string)=>[id,{'case:read':{effect:'allow',scope:{visibility:'internal'}}}])));
    m.withApi.mockImplementation((_cfg: unknown, handler: any) => (ctx: any = {}) => handler(ctx));
    m.badRequest.mockImplementation((msg: string) => {
      const err = new Error(msg) as Error & { status: number };
      err.status = 400;
      throw err;
    });
    m.sql.mockImplementation((parts: TemplateStringsArray, ...values: unknown[]) => ({ parts, values }));
    m.buildUnionEvidencePack.mockResolvedValue(undefined);
    m.auditLog.mockResolvedValue(undefined);
    m.requireCaseFilingCapacity.mockResolvedValue(undefined);
    m.recordIntakeReview.mockResolvedValue(undefined);
    m.recordUnionEyesCaseCreated.mockResolvedValue(undefined);
    m.withRLSContext.mockImplementation(async (a: any,b?:any) => {
      const fn=typeof a==='function'?a:b;
      const tx = { execute: vi.fn(async () => [{ claimId: 'c1', claimNumber: 'CLM-20260101-0001', status: 'open' }]) };
      return fn(tx);
    });
  });

  it('GET returns case list without org fallback', async () => {
    const { GET } = await loadRoute();
    const result = await GET({
      request: new NextRequest('http://localhost/api/cases?status=open&type=grievance_discipline&priority=high'),
      organizationId: 'org_1',
      userId: 'u1',
    });
    expect(Array.isArray(result.data)).toBe(true);
    // One query for the relationship-scoped cases, one for the triage queue.
    expect(m.withRLSContext).toHaveBeenCalledTimes(2);
    expect(m.sql).toHaveBeenCalled();
  });

  it('GET merges the triage queue after readable cases without duplicating a case', async () => {
    const { GET } = await loadRoute();
    const executes = [
      vi.fn(async () => [{ claimId: 'c1', description: 'full' }]),
      vi.fn(async () => [{ claimId: 'c1', triageOnly: true }, { claimId: 'c2', triageOnly: true }]),
    ];
    m.withRLSContext
      .mockImplementationOnce(async (_ctx:unknown,fn: any) => fn({ execute: executes[0] }))
      .mockImplementationOnce(async (fn: any) => fn({ execute: executes[1] }));
    const result = await GET({ request: new NextRequest('http://localhost/api/cases'), organizationId: 'org_1', userId: 'u1' });
    expect(result.data).toEqual([{ claimId: 'c1', description: 'full' }, { claimId: 'c2', triageOnly: true }]);
  });

  it('GET uses authenticated canonical scope without a public membership fallback', async () => {
    const { GET } = await loadRoute();
    const result = await GET({
      request: new NextRequest('http://localhost/api/cases'),
      userId: 'u1',
    });

    expect(Array.isArray(result.data)).toBe(true);
    expect(m.withRLSContext).toHaveBeenCalledTimes(2);
  });

  it('omits a broad-filter match whose canonical authority is denied, and projects a member allow without private assessments',async()=>{
    m.withRLSContext.mockImplementationOnce(async(_ctx:unknown,fn:any)=>fn({execute:async()=>[
      {claimId:'denied',description:'another member private file'},
      {claimId:'mine',description:'own submission',aiScore:99,meritConfidence:85,complexityScore:70,aiAnalysis:{private:'advice'},futurePrivateAssessment:'secret'},
    ]})).mockImplementationOnce(async(fn:any)=>fn({execute:async()=>[]}));
    m.batch.mockResolvedValue(new Map([
      ['denied',{'case:read':{effect:'deny',scope:{}}}],
      ['mine',{'case:read':{effect:'allow',scope:{visibility:'member_visible'}}}],
    ]));
    const {GET}=await loadRoute();
    const {data}=await GET({request:new NextRequest('http://localhost/api/cases')});
    expect(data).toHaveLength(1);expect(data[0]).toMatchObject({claimId:'mine',description:'own submission'});
    for(const key of ['aiScore','meritConfidence','complexityScore','aiAnalysis','futurePrivateAssessment'])expect(data[0]).not.toHaveProperty(key);
  });

  it('propagates unavailable canonical facts instead of returning an empty success',async()=>{
    m.batch.mockRejectedValue(new Error('canonical facts unavailable'));
    const {GET}=await loadRoute();await expect(GET({request:new NextRequest('http://localhost/api/cases')})).rejects.toThrow('unavailable');
  });

  it('POST returns 400 for invalid payload', async () => {
    const { POST } = await loadRoute();

    await expect(POST({ request: { json: vi.fn(async () => ({ claimType: 'other' })) }, organizationId: 'org_1', userId: 'u1' })).rejects.toMatchObject({ status: 400 });
  });

  it('POST returns 400 when organization context is missing', async () => {
    const { POST } = await loadRoute();

    await expect(
      POST({
        request: { json: vi.fn(async () => ({ claimType: 'other', description: 'A valid claim description' })) },
        userId: 'u1',
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('POST creates case and records audit events', async () => {
    const { POST } = await loadRoute();
    const response = await POST({
      request: {
        headers: { get: vi.fn(() => 'trace-123') },
        json: vi.fn(async () => ({
          claimType: 'other',
          description: 'A valid claim description',
          incidentDate: '2026-01-01T00:00:00.000Z',
          priority: 'high',
          sourceIntakeId: '11111111-1111-1111-1111-111111111111',
        })),
      },
      organizationId: 'org_1',
      userId: 'u1',
    });
    const payload = await response.json();

    expect(response.status).toBe(201);
    expect(payload.data.claimId).toBe('c1');
    expect(m.auditLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'claim.create', userId: 'u1', organizationId: 'org_1' }),
    );
    expect(m.recordIntakeReview).toHaveBeenCalledWith(expect.anything(), {organizationId: 'org_1', userId: 'u1', caseKind: 'claim'}, 'c1');
    expect(m.buildUnionEvidencePack).toHaveBeenCalled();
    expect(m.recordUnionEyesCaseCreated).toHaveBeenCalled();
    expect(m.requireCaseFilingCapacity).toHaveBeenCalledWith(expect.anything(), { userId: 'u1', organizationId: 'org_1' }, 'handler');
  });

  it('does not return canonical creation success before evidence seals', async () => {
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1');
    const { POST } = await loadRoute();
    let finish!: () => void;
    let returned = false;
    m.buildUnionEvidencePack.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
    const response = POST({ request: { headers: { get: () => null }, json: async () => ({ claimType: 'other', description: 'Synthetic evidence settlement regression' }) }, organizationId: 'org_1', userId: 'u1' }).then((value) => { returned = true; return value; });
    await vi.waitFor(() => expect(m.buildUnionEvidencePack).toHaveBeenCalledTimes(1));
    expect(returned).toBe(false);
    finish();
    expect((await response).status).toBe(201);
  });

  it('refuses canonical creation success when evidence persistence fails', async () => {
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1');
    const { POST } = await loadRoute();
    m.buildUnionEvidencePack.mockRejectedValueOnce(new Error('SEAL_UNAVAILABLE'));
    await expect(POST({ request: { headers: { get: () => null }, json: async () => ({ claimType: 'other', description: 'Synthetic evidence failure regression' }) }, organizationId: 'org_1', userId: 'u1' })).rejects.toThrow('SEAL_UNAVAILABLE');
  });

  it('POST answers 403 and writes nothing when the canonical membership lacks handler filing capacity', async () => {
    const { POST } = await loadRoute();
    const execute = vi.fn(async () => [{ claimId: 'c1' }]);
    const { ApiError } = await import('@/lib/api/errors');
    m.requireCaseFilingCapacity.mockRejectedValueOnce(ApiError.forbidden());
    m.withRLSContext.mockImplementationOnce(async (fn: any) => fn({ execute }));

    await expect(POST({
      request: {
        headers: { get: vi.fn(() => 'trace-123') },
        json: vi.fn(async () => ({ claimType: 'other', description: 'A valid claim description' })),
      },
      organizationId: 'org_1',
      userId: 'u1',
    })).rejects.toMatchObject({ code: 'FORBIDDEN' });

    expect(execute).not.toHaveBeenCalled();
    expect(m.recordIntakeReview).not.toHaveBeenCalled();
    expect(m.auditLog).not.toHaveBeenCalled();
    expect(m.buildUnionEvidencePack).not.toHaveBeenCalled();
    expect(m.recordUnionEyesCaseCreated).not.toHaveBeenCalled();
  });
});
