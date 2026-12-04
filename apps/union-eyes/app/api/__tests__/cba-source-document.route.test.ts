import { beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ attach: vi.fn(), read: vi.fn() }))
vi.mock(
  '@/lib/api/framework',
  async () => (await import('./support/with-api-stub')).frameworkModule,
)
vi.mock('@/lib/services/cba-source-document', async () => ({
  ...(await vi.importActual<typeof import('@/lib/services/cba-source-document')>(
    '@/lib/services/cba-source-document',
  )),
  attachAgreementSource: m.attach,
  readAgreementSource: m.read,
}))
const { caller, declared, resetCaller } = await import('./support/with-api-stub')
const { POST, GET } = await import('../cbas/[id]/source-document/route')
const ID = 'cccccccc-0000-4000-8000-000000000001'
const body = {
  documentId: 'dddddddd-0000-4000-8000-000000000001',
  versionId: 'dddddddd-0000-4000-8000-000000000002',
  expectedCbaVersion: 1,
}
const status = (result: unknown) => (result instanceof Response ? result.status : 200)
const req = (data: unknown) =>
  new Request('http://localhost/api/cbas/' + ID + '/source-document', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  })
beforeEach(() => {
  vi.clearAllMocks()
  resetCaller()
  caller.role = 'steward'
  caller.params = { id: ID }
  m.attach.mockResolvedValue({ agreementId: ID, agreementVersion: 2, source: null })
  m.read.mockResolvedValue({ agreementId: ID, agreementVersion: 1, source: null })
})
describe('CBA source route', () => {
  it('declares staff mutation authority and no transaction across storage/scanning', () => {
    expect(
      declared.find(
        (d) =>
          d.openapi?.summary ===
          'Attach a scanned accepted document version as an agreement source',
      ),
    ).toMatchObject({
      auth: { required: true, minRole: 'steward' },
      rlsOrgContext: false,
      entitlement: 'grievance_case_suite',
    })
  })
  it('passes only authenticated organization/actor and persisted identifiers', async () => {
    expect(status(await POST(req(body)))).toBe(200)
    expect(m.attach).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, ID, body)
  })
  it.each([
    { ...body, contentHash: 'a'.repeat(64) },
    { ...body, storageKey: 'client-selected' },
    { ...body, organizationId: 'foreign' },
  ])('refuses untrusted source authority fields', async (data) => {
    expect(status(await POST(req(data)))).toBe(400)
    expect(m.attach).not.toHaveBeenCalled()
  })
  it('blocks member mutations and malformed identities before service calls', async () => {
    caller.role = 'member'
    expect(status(await POST(req(body)))).toBe(403)
    caller.role = 'steward'
    caller.params = { id: 'invalid' }
    expect(status(await POST(req(body)))).toBe(404)
    expect(m.attach).not.toHaveBeenCalled()
  })
  it('allows a member to read the recorded source of their own organization', async () => {
    caller.role = 'member'
    expect(
      status(await GET(new Request('http://localhost/api/cbas/' + ID + '/source-document'))),
    ).toBe(200)
    expect(m.read).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, ID)
  })
})
