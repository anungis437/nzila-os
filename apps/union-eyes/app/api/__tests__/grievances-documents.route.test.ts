import { NextRequest } from 'next/server'
/** Route transport contract only: the actual case/intake admission service and side effects are controlled ports.
 * Actual authority, same-byte scanning and transactional persistence belong to the separate native service proof. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
const m = vi.hoisted(() => ({ accept: vi.fn(), build: vi.fn(), settle: vi.fn(), track: vi.fn() }))
vi.mock(
  '@/lib/api/framework',
  async () => (await import('./support/with-api-stub')).frameworkModule,
)
vi.mock('@/lib/documents/formal-case-document', () => ({
  acceptFormalCaseDocumentIntake: m.accept,
}))
vi.mock('@/lib/evidence', () => ({ buildUnionEvidencePack: m.build }))
vi.mock('@/lib/evidence-settlement', () => ({ settleUnionEvidencePack: m.settle }))
vi.mock('@/lib/services/pilot-tracking', () => ({ trackPilotEvent: m.track }))
const { caller, declared, resetCaller } = await import('./support/with-api-stub')
const { ApiError } = await import('@/lib/api/errors')
const CASE = '22222222-2222-4222-8222-222222222222',
  INTAKE = '33333333-3333-4333-8333-333333333333',
  DOC = '44444444-4444-4444-8444-444444444444',
  VERSION = '55555555-5555-4555-8555-555555555555'
const body = {
  intakeId: INTAKE,
  title: 'Actual evidence',
  documentType: 'evidence',
  privacyLabel: 'team_confidential',
}
const receipt = { documentId: DOC, versionId: VERSION, grievanceId: CASE, replay: false }
const upload = (value: unknown = body) =>
  new NextRequest('https://app.example.test/api/grievances/' + CASE + '/documents', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  })
const route = () => import('../grievances/[id]/documents/route')
beforeEach(() => {
  vi.clearAllMocks()
  resetCaller()
  caller.params = { id: CASE }
  m.accept.mockReset().mockResolvedValue(receipt)
  m.build.mockReturnValue(Promise.resolve({ kind: 'controlled pack' }))
  m.settle.mockResolvedValue(undefined)
  m.track.mockResolvedValue(undefined)
})
describe('formal case intake route boundary', () => {
  it('requires member/entitlement and leaves storage/transaction ownership with the actual admission service', async () => {
    await route()
    const config = declared.find(
      (entry) => entry.openapi?.summary === 'Accept uploaded evidence for a grievance',
    )
    expect(config?.auth).toEqual({ required: true, minRole: 'member' })
    expect(config?.entitlement).toBe('grievance_case_suite')
    expect(config?.rlsOrgContext).toBe(false)
  })
  it('refuses guest or invalid formal identity before calling admission', async () => {
    const { POST } = await route()
    caller.role = 'guest'
    expect((await POST(upload())).status).toBe(403)
    caller.role = 'member'
    caller.params = { id: 'not-a-case' }
    expect((await POST(upload())).status).toBe(400)
    expect(m.accept).not.toHaveBeenCalled()
  })
  it('refuses missing fields, malformed JSON and fake inline hashes without admission', async () => {
    const { POST } = await route()
    for (const value of [
      { title: 'missing receipt' },
      { ...body, contentHash: 'a'.repeat(64) },
      { ...body, organizationId: 'foreign' },
      { ...body, userId: 'another-person' },
    ])
      expect((await POST(upload(value))).status).toBe(400)
    expect(
      (
        await POST(
          new NextRequest('https://app.example.test', { method: 'POST', body: '{bad json' }),
        )
      ).status,
    ).toBe(400)
    expect(m.accept).not.toHaveBeenCalled()
  })
  it('refuses every URL/blob registration path including a syntactically valid HTTPS address', async () => {
    const { POST } = await route()
    for (const fileUrl of [
      'javascript:alert(1)',
      'data:text/plain,x',
      'file:///etc/passwd',
      'https://storage.example.test/file.pdf',
    ])
      expect((await POST(upload({ ...body, fileUrl }))).status).toBe(400)
    expect((await POST(upload({ ...body, blobPath: 'documents/owned/file.pdf' }))).status).toBe(400)
    expect(m.accept).not.toHaveBeenCalled()
  })
  it('passes only the actual wrapper actor/org, exact formal identity and validated source receipt to admission', async () => {
    const { POST } = await route()
    const response = await POST(upload())
    expect(response.status).toBe(200)
    expect(m.accept).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, CASE, body)
    expect((await response.json()).data).toEqual(receipt)
    expect(m.settle).toHaveBeenCalledTimes(1)
    expect(m.track).toHaveBeenCalledTimes(2)
    for (const [input] of m.track.mock.calls)
      expect(input).toMatchObject({
        userId: 'u1',
        organizationId: 'org_1',
        metadata: { grievanceId: CASE, documentId: DOC },
      })
  })
  it.each([
    ['missing', () => ApiError.notFound('Grievance'), 404],
    ['denied', () => ApiError.forbidden('No upload authority'), 403],
    ['stale', () => ApiError.conflict('The intake is no longer eligible'), 409],
  ] as const)(
    'propagates %s admission refusal without running derivative effects',
    async (_label, error, status) => {
      const { POST } = await route()
      m.accept.mockRejectedValueOnce(error())
      expect((await POST(upload())).status).toBe(status)
      expect(m.settle).not.toHaveBeenCalled()
      expect(m.track).not.toHaveBeenCalled()
    },
  )
  it('does not hide actual audit/admission infrastructure failure as a successful save', async () => {
    const { POST } = await route()
    m.accept.mockRejectedValueOnce(new Error('Controlled audit settlement failure'))
    expect((await POST(upload())).status).toBe(500)
    expect(m.track).not.toHaveBeenCalled()
  })
  it('returns a replay receipt without repeating pilot or derivative pack effects', async () => {
    const { POST } = await route()
    m.accept.mockResolvedValueOnce({ ...receipt, replay: true })
    const response = await POST(upload())
    expect(response.status).toBe(200)
    expect((await response.json()).data).toEqual({ ...receipt, replay: true })
    expect(m.build).not.toHaveBeenCalled()
    expect(m.settle).not.toHaveBeenCalled()
    expect(m.track).not.toHaveBeenCalled()
  })
  it('allows exact receipt replay after a late derivative acknowledgement failure', async () => {
    const { POST } = await route()
    m.settle.mockRejectedValueOnce(new Error('Controlled derived acknowledgement loss'))
    expect((await POST(upload())).status).toBe(500)
    m.accept.mockResolvedValueOnce({ ...receipt, replay: true })
    const replay = await POST(upload())
    expect(replay.status).toBe(200)
    expect((await replay.json()).data.documentId).toBe(DOC)
    expect(m.accept.mock.calls[1]).toEqual(m.accept.mock.calls[0])
    expect(m.settle).toHaveBeenCalledTimes(1)
    expect(m.track).not.toHaveBeenCalled()
  })
})
