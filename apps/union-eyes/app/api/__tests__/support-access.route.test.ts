import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const m = vi.hoisted(() => ({
  requirePlatformStaffAuthority: vi.fn(),
  requestSupportAccess: vi.fn(),
  decideSupportAccess: vi.fn(),
  revokeSupportAccess: vi.fn(),
  listSupportAccess: vi.fn(),
  liveSupportGrant: vi.fn(),
  readSupportView: vi.fn(),
  readSupportDiagnostics: vi.fn(),
}));

vi.mock('@/lib/api/framework', async () => (await import('./support/with-api-stub')).frameworkModule);
vi.mock('@/lib/platform/platform-staff', () => ({ requirePlatformStaffAuthority: m.requirePlatformStaffAuthority }));
vi.mock('@/lib/support-access/support-access-service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/support-access/support-access-service')>('@/lib/support-access/support-access-service');
  return {
    MAX_SUPPORT_ACCESS_MINUTES: actual.MAX_SUPPORT_ACCESS_MINUTES,
    SupportAccessError: actual.SupportAccessError,
    requestSupportAccess: m.requestSupportAccess,
    decideSupportAccess: m.decideSupportAccess,
    revokeSupportAccess: m.revokeSupportAccess,
    listSupportAccess: m.listSupportAccess,
    liveSupportGrant: m.liveSupportGrant,
  };
});
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: vi.fn(), withSystemContext: vi.fn() }));
vi.mock('@/lib/support-access/support-view', () => ({ SUPPORT_VIEW_PROJECTION: 'organization_configuration_and_queue_metadata', readSupportView: m.readSupportView }));
vi.mock('@/lib/support-access/support-diagnostics', () => ({ readSupportDiagnostics: m.readSupportDiagnostics }));

const { caller, declared, resetCaller } = await import('./support/with-api-stub');
const { ApiError } = await import('@/lib/api/errors');
const { SupportAccessError } = await import('@/lib/support-access/support-access-service');

const PLATFORM_ORG = '00000000-0000-4000-8000-0000000000aa';
const CUSTOMER_ORG = '11111111-1111-4111-8111-111111111111';
const GRANT = '22222222-2222-4222-8222-222222222222';

const json = (url: string, body: unknown) => new NextRequest(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  resetCaller();
  m.requirePlatformStaffAuthority.mockImplementation(async (actor: { userId: string; organizationId: string }) => actor);
});

describe('GET /api/platform/support-access', () => {
  const load = () => import('../platform/support-access/route');
  const get = async (organizationId: string) => {
    const { GET } = await load();
    return GET(new NextRequest(`http://localhost/api/platform/support-access?organizationId=${organizationId}`), { params: Promise.resolve({}) } as never);
  };

  beforeEach(() => {
    caller.role = 'platform_lead';
    caller.organizationId = PLATFORM_ORG;
  });

  it('declares a platform_lead floor, checks the caller\'s live mandate first, then the grant for this caller and organization', async () => {
    m.liveSupportGrant.mockResolvedValueOnce({ id: GRANT, organizationId: CUSTOMER_ORG, scope: 'read', expiresAt: new Date('2026-11-29T15:00:00Z') });
    const response = await get(CUSTOMER_ORG);
    expect(declared.find((d) => d.openapi?.summary?.startsWith('The caller\'s live support access grant'))?.auth).toEqual({ required: true, minRole: 'platform_lead' });
    expect(m.requirePlatformStaffAuthority).toHaveBeenCalledWith({ userId: 'u1', organizationId: PLATFORM_ORG }, 'platform.organization.manage');
    expect(m.requirePlatformStaffAuthority.mock.invocationCallOrder[0]).toBeLessThan(m.liveSupportGrant.mock.invocationCallOrder[0]);
    expect(m.liveSupportGrant).toHaveBeenCalledWith(CUSTOMER_ORG, 'u1');
    expect(response).toMatchObject({ id: GRANT, scope: 'read' });
  });

  it('refuses a platform title without a live mandate, and never looks for a grant', async () => {
    m.requirePlatformStaffAuthority.mockRejectedValueOnce(ApiError.forbidden('Platform authority requires a live mandate'));
    expect(((await get(CUSTOMER_ORG)) as Response).status).toBe(403);
    expect(m.liveSupportGrant).not.toHaveBeenCalled();
  });

  it('answers 404 when the grant has expired, was revoked, was never approved, or belongs to another organization', async () => {
    m.liveSupportGrant.mockResolvedValueOnce(null);
    expect(((await get(CUSTOMER_ORG)) as Response).status).toBe(404);
  });

  it('refuses an organization that is not named by its id', async () => {
    expect(((await get('org-b')) as Response).status).toBe(400);
    expect(m.requirePlatformStaffAuthority).not.toHaveBeenCalled();
  });
});

describe('POST /api/admin/support-access', () => {
  const create = async (body: unknown) => {
    const { POST } = await import('../admin/support-access/route');
    return POST(json('http://localhost/api/admin/support-access', body), { params: Promise.resolve({}) } as never);
  };
  const valid = { granteeUserId: 'staff-1', reason: 'Investigate a failed member import', durationMinutes: 60 };

  beforeEach(() => {
    caller.role = 'admin';
    caller.organizationId = CUSTOMER_ORG;
    m.requestSupportAccess.mockResolvedValue({ id: GRANT, granteeUserId: 'staff-1', status: 'requested', durationMinutes: 60, scope: 'read' });
  });

  it('declares an administrative eligibility floor and requests in the caller\'s own organization, as the caller', async () => {
    const response = await create(valid);
    expect(declared.find((d) => d.openapi?.summary?.startsWith('Request time-boxed support access'))?.auth).toEqual({ required: true, minRole: 'president' });
    expect(m.requestSupportAccess).toHaveBeenCalledWith({ organizationId: CUSTOMER_ORG, requestedBy: 'u1', granteeUserId: 'staff-1', reason: valid.reason, durationMinutes: 60 });
    expect(response).toMatchObject({ id: GRANT, status: 'requested' });
  });

  it('refuses a duration over 240 minutes, a short reason, an unknown field and a caller below the administrative eligibility floor, writing nothing', async () => {
    for (const body of [{ ...valid, durationMinutes: 241 }, { ...valid, reason: 'short' }, { ...valid, scope: 'write' }]) {
      expect(((await create(body)) as Response).status).toBe(400);
    }
    caller.role = 'steward';
    expect(((await create(valid)) as Response).status).toBe(403);
    expect(m.requestSupportAccess).not.toHaveBeenCalled();
  });

  it('answers 400 when the requester names themself as grantee', async () => {
    m.requestSupportAccess.mockRejectedValueOnce(new SupportAccessError('self_approval', 'A support access request cannot name its own requester as grantee'));
    expect(((await create({ ...valid, granteeUserId: 'u1' })) as Response).status).toBe(400);
  });
});

describe('POST /api/admin/support-access/[id]', () => {
  const load = () => import('../admin/support-access/[id]/route');
  const act = async (body: unknown) => {
    const { POST } = await load();
    return (await POST(json(`http://localhost/api/admin/support-access/${GRANT}`, body), { params: Promise.resolve({ id: GRANT }) } as never)) as Response;
  };

  beforeEach(() => {
    caller.role = 'admin';
    caller.organizationId = CUSTOMER_ORG;
    caller.params = { id: GRANT };
  });

  it('declares an administrative eligibility floor, and approves in the caller\'s own organization as the caller', async () => {
    m.decideSupportAccess.mockResolvedValueOnce({ id: GRANT, status: 'approved', expiresAt: new Date('2026-11-29T15:00:00Z'), revokedAt: null });
    const response = await act({ action: 'approve' });
    expect(declared.find((d) => d.openapi?.summary?.startsWith('Approve, deny or revoke'))?.auth).toEqual({ required: true, minRole: 'president' });
    expect(m.decideSupportAccess).toHaveBeenCalledWith({ organizationId: CUSTOMER_ORG, grantId: GRANT, decidedBy: 'u1', decision: 'approve', note: undefined });
    expect(response).toMatchObject({ id: GRANT, status: 'approved' });
  });

  it('answers 403 when the requester or the grantee tries to approve the request', async () => {
    m.decideSupportAccess.mockRejectedValueOnce(new SupportAccessError('self_approval', 'A support access request must be decided by someone other than the requester'));
    expect((await act({ action: 'approve' })).status).toBe(403);
  });

  it('answers 409 for a request already decided and for revoking a grant that has expired', async () => {
    m.decideSupportAccess.mockRejectedValueOnce(new SupportAccessError('not_pending', 'This request has already been decided'));
    expect((await act({ action: 'deny' })).status).toBe(409);
    m.revokeSupportAccess.mockRejectedValueOnce(new SupportAccessError('not_live', 'This grant is not live'));
    expect((await act({ action: 'revoke' })).status).toBe(409);
    expect(m.revokeSupportAccess).toHaveBeenCalledWith({ organizationId: CUSTOMER_ORG, grantId: GRANT, revokedBy: 'u1' });
  });

  it('answers 404 for a grant of another organization (it is not found in the caller\'s own)', async () => {
    m.decideSupportAccess.mockRejectedValueOnce(new SupportAccessError('not_found', 'No such support access request'));
    expect((await act({ action: 'approve' })).status).toBe(404);
  });

  it('refuses a caller below the administrative eligibility floor, and an unknown action, without deciding anything', async () => {
    caller.role = 'steward';
    expect((await act({ action: 'approve' })).status).toBe(403);
    caller.role = 'admin';
    expect((await act({ action: 'extend' })).status).toBe(400);
    expect(m.decideSupportAccess).not.toHaveBeenCalled();
  });
});

describe('GET /api/admin/support-access', () => {
  it('returns a forbidden decision when the canonical service finds revoked administrator standing',async()=>{
    const {GET}=await import('../admin/support-access/route');
    const {OperationalControlError}=await import('@/lib/operations/control-contract');
    caller.role='admin';caller.organizationId=CUSTOMER_ORG;
    m.listSupportAccess.mockRejectedValueOnce(new OperationalControlError('forbidden'));
    expect((await GET(new NextRequest('http://localhost/api/admin/support-access')) as Response).status).toBe(403);
  });

  it('lists only the caller\'s organization, for an admin', async () => {
    const { GET } = await import('../admin/support-access/route');
    caller.role = 'admin';
    caller.organizationId = CUSTOMER_ORG;
    m.listSupportAccess.mockResolvedValueOnce([{ id: GRANT, granteeUserId: 'staff-1', requestedBy: 'staff-1', reason: 'r', scope: 'read', durationMinutes: 60, status: 'requested', decidedBy: null, decidedAt: null, expiresAt: null, revokedAt: null, createdAt: new Date() }]);
    const response = await GET(new NextRequest('http://localhost/api/admin/support-access'), { params: Promise.resolve({}) } as never);
    expect(m.listSupportAccess).toHaveBeenCalledWith(CUSTOMER_ORG, 'u1');
    expect(response).toHaveLength(1);
  });
});

describe('GET /api/platform/support-access/diagnostics', () => {
  const get = async (query: string) => {
    const { GET } = await import('../platform/support-access/diagnostics/route');
    return GET(new NextRequest(`http://localhost/api/platform/support-access/diagnostics?${query}`), { params: Promise.resolve({}) } as never);
  };
  const base = `organizationId=${CUSTOMER_ORG}&grantId=${GRANT}`;

  beforeEach(() => {
    caller.role = 'platform_lead';
    caller.organizationId = PLATFORM_ORG;
  });

  it('answers the scoped support view (not 501) for the support-view projection, as the caller, for the named grant', async () => {
    m.readSupportView.mockResolvedValueOnce({ organizationId: CUSTOMER_ORG, grantId: GRANT, projection: 'organization_configuration_and_queue_metadata', serviceHealth: 'not_assessed' });
    const response = await get(`${base}&projection=organization_configuration_and_queue_metadata`);
    expect(response).toMatchObject({ grantId: GRANT, serviceHealth: 'not_assessed' });
    expect(m.readSupportView).toHaveBeenCalledWith({ userId: 'u1', organizationId: PLATFORM_ORG }, CUSTOMER_ORG, GRANT);
    expect(m.readSupportDiagnostics).not.toHaveBeenCalled();
  });

  it('keeps the aggregate ingestion projection as the default', async () => {
    m.readSupportDiagnostics.mockResolvedValueOnce({ ingestionBatchStates: {} });
    await get(base);
    expect(m.readSupportDiagnostics).toHaveBeenCalledWith({ userId: 'u1', organizationId: PLATFORM_ORG }, CUSTOMER_ORG, GRANT);
    expect(m.readSupportView).not.toHaveBeenCalled();
  });

  it('answers 403 when the service refuses (no live mandate or grant), and refuses callers below the platform floor and unknown projections without reading', async () => {
    m.readSupportView.mockRejectedValueOnce(ApiError.forbidden('Live purpose-specific support grant required'));
    expect(((await get(`${base}&projection=organization_configuration_and_queue_metadata`)) as Response).status).toBe(403);
    m.readSupportView.mockClear();
    expect(((await get(`${base}&projection=case_content`)) as Response).status).toBe(400);
    caller.role = 'admin';
    expect(((await get(`${base}&projection=organization_configuration_and_queue_metadata`)) as Response).status).toBe(403);
    expect(m.readSupportView).not.toHaveBeenCalled();
  });
});
