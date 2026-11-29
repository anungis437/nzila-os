import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  withApi: vi.fn(), withRLSContext: vi.fn(), withSystemContext: vi.fn(),
  verify: vi.fn(), register: vi.fn(), revokeCredential: vi.fn(), adopt: vi.fn(), drain: vi.fn(), resolve: vi.fn(),
}))

class TestApiError extends Error {
  constructor(readonly kind: string, message: string) { super(message) }
}

vi.mock('@/lib/api/framework', () => ({
  withApi: m.withApi,
  ApiError: {
    badRequest: (message: string) => new TestApiError('badRequest', message),
    forbidden: (message: string) => new TestApiError('forbidden', message),
    notFound: (message: string) => new TestApiError('notFound', message),
    conflict: (message: string) => new TestApiError('conflict', message),
  },
  z: require('zod'),
  zUUID: require('zod').z.string().uuid(),
}))
vi.mock('@/db/db', () => ({ db: { ambient: true } }))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.withRLSContext, withSystemContext: m.withSystemContext }))
vi.mock('@/lib/integrations/inbound/signed-delivery', () => ({ verifyInboundSignatureAndRecord: m.verify, MAX_DELIVERY_BYTES: 1_000_000 }))
vi.mock('@/lib/integrations/inbound', () => ({
  registerSourceCredential: m.register, revokeSourceCredential: m.revokeCredential, adoptMappingVersion: m.adopt,
  executePendingDeliveries: m.drain, resolveQuarantine: m.resolve,
}))

const ORG = '11111111-1111-1111-1111-111111111111'
const RECEIPT = '33333333-3333-4333-8333-333333333333'
const CASE = '44444444-4444-4444-8444-444444444444'
const ctx = (extra: Record<string, unknown>) => ({ organizationId: ORG, userId: 'u1', params: {}, body: {}, ...extra }) as never

describe('the signed inbound delivery route', () => {
  beforeEach(() => vi.clearAllMocks())
  const request = (body: string, headers: Record<string, string> = {}) =>
    ({ headers: new Headers(headers), text: async () => body }) as never

  it('answers the verifier\'s decision with its status and never names another organization', async () => {
    const { POST } = await import('../integrations/inbound/deliveries/route')
    m.verify.mockResolvedValueOnce({ accepted: true, status: 202, deliveryId: 'd1', duplicate: false })
    const accepted = await POST(request('{}', { 'x-ue-key-id': 'k' }))
    expect(accepted.status).toBe(202)
    expect(await accepted.json()).toEqual({ accepted: true, deliveryId: 'd1', duplicate: false })
    const [input, deps] = m.verify.mock.calls[0]
    expect(input.rawBody).toBe('{}')
    expect(input.headers.get('x-ue-key-id')).toBe('k')
    m.withSystemContext.mockImplementation(async (work: (tx: unknown) => unknown) => work({ system: true }))
    expect(await deps.inSystemTx(async (tx: unknown) => tx)).toEqual({ system: true })

    for (const [status, code] of [[401, 'SIGNATURE_INVALID'], [403, 'SOURCE_REVOKED'], [409, 'MAPPING_NOT_ADOPTED']] as const) {
      m.verify.mockResolvedValueOnce({ accepted: false, status, code })
      const refused = await POST(request('{}'))
      expect(refused.status).toBe(status)
      expect(await refused.json()).toEqual({ accepted: false, code })
    }
  })

  it('refuses an oversized body before reading or verifying it', async () => {
    const { POST } = await import('../integrations/inbound/deliveries/route')
    const response = await POST(request('{}', { 'content-length': '1000001' }))
    expect(response.status).toBe(413)
    expect(m.verify).not.toHaveBeenCalled()
  })
})

describe('the inbound administration routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.withApi.mockImplementation((config: unknown, handler: (c: unknown) => Promise<unknown>) => Object.assign((c: unknown) => handler(c), { config }))
    m.withRLSContext.mockImplementation(async (_c: unknown, fn: (tx: unknown) => unknown) => fn({ tx: true }))
  })
  const load = () => Promise.all([
    import('../admin/integrations/inbound/sources/[sourceKey]/credentials/route'),
    import('../admin/integrations/inbound/credentials/[keyId]/revoke/route'),
    import('../admin/integrations/inbound/sources/[sourceKey]/mappings/[version]/adopt/route'),
    import('../admin/integrations/inbound/deliveries/execute/route'),
    import('../admin/integrations/inbound/quarantine/[receiptId]/resolve/route'),
  ])

  it('requires an administrator and the organization on every route', async () => {
    for (const route of await load()) {
      expect((route.POST as unknown as { config: { auth: { minRole: string } } }).config.auth.minRole).toBe('admin')
      await expect(route.POST(ctx({ organizationId: undefined }))).rejects.toThrow('Organization context required')
    }
  })

  it('registers and revokes credentials, adopts a version, and maps refusals', async () => {
    const [credentials, revoke, adopt] = await load()
    m.register.mockResolvedValueOnce({ credentialId: 'c1' }).mockResolvedValueOnce({ refused: 'INVALID_SECRET_REF' }).mockResolvedValueOnce({ refused: 'SOURCE_NOT_ACTIVE' })
    const body = { key_id: 'key-00001', secret_ref: 'env://UE_INTEGRATION_X' }
    expect(await credentials.POST(ctx({ body, params: { sourceKey: 'legacy' } }))).toEqual({ credentialId: 'c1' })
    expect(m.register).toHaveBeenCalledWith({ ambient: true }, { organizationId: ORG, sourceKey: 'legacy', keyId: 'key-00001', secretRef: 'env://UE_INTEGRATION_X', actorId: 'u1' })
    await expect(credentials.POST(ctx({ body, params: { sourceKey: 'legacy' } }))).rejects.toMatchObject({ kind: 'badRequest' })
    await expect(credentials.POST(ctx({ body, params: { sourceKey: 'legacy' } }))).rejects.toMatchObject({ kind: 'notFound' })

    m.revokeCredential.mockResolvedValueOnce({ revoked: true }).mockResolvedValueOnce({ revoked: false })
    expect(await revoke.POST(ctx({ params: { keyId: 'key-00001' } }))).toEqual({ revoked: true })
    await expect(revoke.POST(ctx({ params: { keyId: 'key-00001' } }))).rejects.toMatchObject({ kind: 'notFound' })

    m.adopt.mockResolvedValueOnce({ adopted: true }).mockResolvedValueOnce({ adopted: false })
    expect(await adopt.POST(ctx({ params: { sourceKey: 'legacy', version: '2' } }))).toEqual({ adopted: true })
    expect(m.adopt).toHaveBeenCalledWith({ ambient: true }, { organizationId: ORG, sourceKey: 'legacy', version: 2, actorId: 'u1' })
    await expect(adopt.POST(ctx({ params: { sourceKey: 'legacy', version: '2' } }))).rejects.toMatchObject({ kind: 'conflict' })
    await expect(adopt.POST(ctx({ params: { sourceKey: 'legacy', version: 'x' } }))).rejects.toMatchObject({ kind: 'badRequest' })
  })

  it('executes the inbox only in the caller\'s organization, as the caller', async () => {
    const [, , , execute] = await load()
    m.drain.mockResolvedValue({ executed: 1, pending: 0, outcomes: [] })
    expect(await execute.POST(ctx({ body: { limit: 10 } }))).toEqual({ executed: 1, pending: 0, outcomes: [] })
    const [inTenantTx, input] = m.drain.mock.calls[0]
    expect(input).toEqual({ organizationId: ORG, operatorId: 'u1', limit: 10 })
    expect(await inTenantTx(ORG, async (tx: unknown) => tx)).toEqual({ tx: true })
    expect(() => inTenantTx('22222222-2222-2222-2222-222222222222', async () => null)).toThrow(/caller's organization/)
  })

  it('resolves a quarantine as the reviewer and maps each refusal', async () => {
    const [, , , , resolve] = await load()
    m.resolve.mockResolvedValueOnce({ resolved: true, resolutionId: 'r1', decision: 'approved', identityLinkId: 'l1' })
    expect(await resolve.POST(ctx({ params: { receiptId: RECEIPT }, body: { decision: 'approved', reason: 'same case', target_case_id: CASE } })))
      .toMatchObject({ resolved: true })
    expect(m.resolve).toHaveBeenCalledWith({ ambient: true }, { organizationId: ORG, receiptId: RECEIPT, reviewerId: 'u1', decision: 'approved', reason: 'same case', targetCaseId: CASE })
    for (const [code, kind] of [['NOT_QUARANTINED', 'notFound'], ['AUTHORITY_DENIED', 'forbidden'], ['ALREADY_RESOLVED', 'conflict'], ['APPROVAL_NOT_SUPPORTED', 'conflict']] as const) {
      m.resolve.mockResolvedValueOnce({ resolved: false, code })
      await expect(resolve.POST(ctx({ params: { receiptId: RECEIPT }, body: { decision: 'rejected', reason: 'no' } }))).rejects.toMatchObject({ kind })
    }
    await expect(resolve.POST(ctx({ params: { receiptId: 'nope' }, body: { decision: 'rejected', reason: 'no' } }))).rejects.toMatchObject({ kind: 'badRequest' })
  })
})
