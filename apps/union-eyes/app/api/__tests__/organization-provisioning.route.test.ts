import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { ApiError } from '@/lib/api/errors'
import { buildProvisioningPlan } from '@/lib/organizations/provisioning-plan'

const mocks = vi.hoisted(() => ({ authority: vi.fn(), system: vi.fn(), execute: vi.fn() }))
vi.mock('@/lib/api/framework', async () => (await import('./support/with-api-stub')).frameworkModule)
vi.mock('@/lib/platform/platform-staff', () => ({ requirePlatformStaffAuthority: mocks.authority }))
vi.mock('@/lib/db/with-rls-context', () => ({ withSystemContext: mocks.system }))
vi.mock('@/lib/organizations/provisioning', () => ({ executeProvisioningPlan: mocks.execute }))
const { caller, resetCaller } = await import('./support/with-api-stub')
const { GET, POST } = await import('../admin/organizations/bulk-import/route')
const row = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', name: 'National organization', slug: 'national-example', organizationType: 'union' as const, parentId: null, externalCode: 'NAT-01', provinceTerritory: 'ON' }
const request = (body: unknown) => new NextRequest('http://localhost/api/admin/organizations/bulk-import', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } })

describe('organization provisioning route (mocked persistence)', () => {
  beforeEach(() => {
    vi.clearAllMocks(); resetCaller(); caller.role = 'platform_lead'
    mocks.authority.mockResolvedValue({ userId: 'u1', organizationId: 'org_1' })
    mocks.system.mockImplementation(work => work('system-transaction'))
    mocks.execute.mockResolvedValue({ digest: 'preview', mode: 'preview' })
  })
  it('refuses unauthenticated and tenant administrators before a system transaction', async () => {
    caller.userId = null
    expect((await POST(request({ mode: 'preview', organizations: [row] }))).status).toBe(401)
    resetCaller()
    expect((await POST(request({ mode: 'preview', organizations: [row] }))).status).toBe(403)
    expect(mocks.system).not.toHaveBeenCalled()
  })
  it('requires live platform.organization.manage authority, including for discovery', async () => {
    mocks.authority.mockRejectedValue(ApiError.forbidden('No live mandate'))
    expect((await GET(new NextRequest('http://localhost/api/admin/organizations/bulk-import'))).status).toBe(403)
    expect((await POST(request({ mode: 'preview', organizations: [row] }))).status).toBe(403)
    expect(mocks.system).not.toHaveBeenCalled()
  })
  it('previews the parsed plan under its system transaction', async () => {
    expect(await POST(request({ mode: 'preview', organizations: [row] }))).toEqual({ digest: 'preview', mode: 'preview' })
    expect(mocks.authority).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' }), 'platform.organization.manage')
    expect(mocks.execute).toHaveBeenCalledWith('system-transaction', buildProvisioningPlan([row]), { userId: 'u1', organizationId: 'org_1' }, 'preview')
  })
  it('refuses apply without matching preview digest and rechecks the unchanged request', async () => {
    expect((await POST(request({ mode: 'apply', organizations: [row] }))).status).toBe(409)
    expect(mocks.system).not.toHaveBeenCalled()
    expect(await POST(request({ mode: 'apply', organizations: [row], expectedDigest: buildProvisioningPlan([row]).digest }))).toEqual({ digest: 'preview', mode: 'preview' })
    expect(mocks.execute).toHaveBeenCalledWith('system-transaction', expect.any(Object), expect.any(Object), 'apply')
  })
  it('refuses cyclic hierarchy and attempted privilege fields', async () => {
    expect((await POST(request({ mode: 'preview', organizations: [{ ...row, parentId: row.id }] }))).status).toBe(400)
    expect((await POST(request({ mode: 'preview', organizations: [{ ...row, status: 'active' }] }))).status).toBe(400)
    expect(mocks.system).not.toHaveBeenCalled()
  })
  it('does not report success when the mandatory transaction audit fails', async () => {
    mocks.execute.mockRejectedValue(new Error('audit unavailable'))
    expect((await POST(request({ mode: 'apply', organizations: [row], expectedDigest: buildProvisioningPlan([row]).digest }))).status).toBe(500)
  })
})
