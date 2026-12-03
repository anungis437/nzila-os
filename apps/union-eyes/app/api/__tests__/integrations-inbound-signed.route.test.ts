import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  withApi: vi.fn(), withRLSContext: vi.fn(), withSystemContext: vi.fn(),
  verify: vi.fn(), record: vi.fn(), register: vi.fn(), revokeCredential: vi.fn(), adopt: vi.fn(), drain: vi.fn(), resolve: vi.fn(),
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
vi.mock('@/lib/integrations/inbound/signed-delivery', () => ({ verifyWebhookSignature: m.verify, recordVerifiedDelivery: m.record, MAX_DELIVERY_BYTES: 1_000_000 }))
vi.mock('@/lib/integrations/inbound', () => ({
  registerSourceCredential: m.register, revokeSourceCredential: m.revokeCredential, adoptMappingVersion: m.adopt,
  executePendingDeliveries: m.drain, resolveQuarantine: m.resolve,
}))

const ORG = '11111111-1111-1111-1111-111111111111'
const RECEIPT = '33333333-3333-4333-8333-333333333333'
const CASE = '44444444-4444-4444-8444-444444444444'
const ctx = (extra: Record<string, unknown>) => ({ organizationId: ORG, userId: 'u1', params: {}, body: {}, ...extra }) as never

describe('the signed inbound webhook route', () => {
  beforeEach(() => vi.clearAllMocks())
  const request = (body: string, headers: Record<string, string> = {}) =>
    new Request('https://unioneyes.test/api/integrations/inbound/webhooks', { method: 'POST', headers, body }) as never
  const streamedRequest = (body: ReadableStream<Uint8Array<ArrayBuffer>>, headers: Record<string, string> = {}) =>
    new Request('https://unioneyes.test/api/integrations/inbound/webhooks', {
      method: 'POST', headers, body, duplex: 'half',
    } as RequestInit & { duplex: 'half' }) as never
  const connection = { credentialId: 'c1', organizationId: ORG, sourceId: 's1', sourceKey: 'legacy' }
  const valid = JSON.stringify({ source_key: 'legacy', idempotency_key: 'evt-1', source_schema_version: 'v1', payload: { id: 'C-1' } })

  it('verifies the signature first, validates the body with its schema, and records it for the verified connection only', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    m.verify.mockResolvedValueOnce({ ok: true, connection })
    m.record.mockResolvedValueOnce({ accepted: true, status: 202, deliveryId: 'd1', duplicate: false })
    const accepted = await POST(request(valid, { 'x-ue-key-id': 'k' }))
    expect(accepted.status).toBe(202)
    expect(await accepted.json()).toEqual({ accepted: true, deliveryId: 'd1', duplicate: false })
    const [input, deps] = m.verify.mock.calls[0]
    expect(input.rawBody).toBe(valid)
    expect(input.headers.get('x-ue-key-id')).toBe('k')
    // The organization and source come from the verified connection, never from the body.
    expect(m.record).toHaveBeenCalledWith(connection, JSON.parse(valid), expect.any(Object))
    m.withSystemContext.mockImplementation(async (work: (tx: unknown) => unknown) => work({ system: true }))
    expect(await deps.inSystemTx(async (tx: unknown) => tx)).toEqual({ system: true })
  })

  it('refuses an unverified request before reading the body or recording anything', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    for (const [status, code] of [[401, 'SIGNATURE_REQUIRED'], [401, 'SIGNATURE_INVALID'], [401, 'SIGNATURE_EXPIRED']] as const) {
      m.verify.mockResolvedValueOnce({ ok: false, status, code })
      const refusedResponse = await POST(request(valid))
      expect(refusedResponse.status).toBe(status)
      expect(await refusedResponse.json()).toEqual({ accepted: false, code })
    }
    expect(m.record).not.toHaveBeenCalled()
  })

  it('refuses a malformed or schema-invalid body after verification, without recording it', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    for (const body of ['not json', JSON.stringify({ source_key: 'legacy', idempotency_key: 'k', source_schema_version: 'v1', payload: [] }),
      JSON.stringify({ source_key: 'legacy', idempotency_key: '', source_schema_version: 'v1', payload: {} }),
      JSON.stringify({ source_key: 'legacy', idempotency_key: 'k', source_schema_version: 'v1', payload: {}, organization_id: ORG })]) {
      m.verify.mockResolvedValueOnce({ ok: true, connection })
      const response = await POST(request(body))
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ accepted: false, code: 'INVALID_DELIVERY' })
    }
    expect(m.record).not.toHaveBeenCalled()
  })

  it('passes the record step\'s refusals through with their status', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    for (const [status, code] of [[403, 'SOURCE_MISMATCH'], [403, 'SOURCE_REVOKED'], [409, 'MAPPING_NOT_ADOPTED'], [409, 'IDEMPOTENCY_KEY_REUSED']] as const) {
      m.verify.mockResolvedValueOnce({ ok: true, connection })
      m.record.mockResolvedValueOnce({ accepted: false, status, code })
      const response = await POST(request(valid))
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ accepted: false, code })
    }
  })

  it('refuses an oversized body before reading or verifying it', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    const response = await POST(request('{}', { 'content-length': '1000001' }))
    expect(response.status).toBe(413)
    expect(m.verify).not.toHaveBeenCalled()
  })
  it('cancels an unknown-length oversized actual byte stream before signature or database work', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    let pulls = 0, cancelled = false
    m.verify.mockImplementation(async () => ({ ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE' }))
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) { if (pulls === 3) controller.close(); else { pulls += 1; controller.enqueue(new Uint8Array(600_000)) } },
      cancel() { cancelled = true },
    }, { highWaterMark: 0 })
    const response = await POST(streamedRequest(body))
    expect(response.status).toBe(413)
    expect(await response.json()).toEqual({ accepted: false, code: 'PAYLOAD_TOO_LARGE' })
    expect(pulls).toBe(2)
    expect(cancelled).toBe(true)
    expect(m.verify).not.toHaveBeenCalled()
    expect(m.withSystemContext).not.toHaveBeenCalled()
    expect(m.record).not.toHaveBeenCalled()
    expect(body.locked).toBe(false)
  })

  it('counts streamed UTF-8 bytes despite a dishonest small Content-Length and cancels before decoding past the cap', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    let cancelled = false, pulls = 0
    m.verify.mockImplementation(async () => ({ ok: false, status: 413, code: 'PAYLOAD_TOO_LARGE' }))
    const chunk = new TextEncoder().encode('é'.repeat(300_000))
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) { if (pulls === 3) controller.close(); else { pulls += 1; controller.enqueue(chunk) } },
      cancel() { cancelled = true },
    }, { highWaterMark: 0 })
    const response = await POST(streamedRequest(body, { 'content-length': '1' }))
    expect(response.status).toBe(413)
    expect(pulls).toBe(2)
    expect(cancelled).toBe(true)
    expect(m.verify).not.toHaveBeenCalled()
    expect(m.record).not.toHaveBeenCalled()
  })

  it('cancels an oversized declared stream without pulling bytes or waiting for its cancel acknowledgement', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    let pulls = 0, cancelled = false
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull() { pulls += 1 },
      cancel() { cancelled = true; return new Promise<void>(() => undefined) },
    }, { highWaterMark: 0 })
    const response = await POST(streamedRequest(body, { 'content-length': '1000001' }))
    expect(response.status).toBe(413)
    expect(pulls).toBe(0)
    expect(cancelled).toBe(true)
    expect(m.verify).not.toHaveBeenCalled()
  })

  it('preserves exact valid Unicode, whitespace and chunk boundaries for the existing signature verifier', async () => {
    const { POST } = await import('../integrations/inbound/webhooks/route')
    const raw = '{ "source_key":"legacy","idempotency_key":"evt-unicode","source_schema_version":"v1","payload":{"title":"équipe 🧑🏾‍⚖️"} }'
    const bytes = new TextEncoder().encode(raw)
    let offset = 0
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) { if (offset === bytes.length) controller.close(); else controller.enqueue(bytes.slice(offset, ++offset)) },
    }, { highWaterMark: 0 })
    m.verify.mockResolvedValueOnce({ ok: true, connection })
    m.record.mockResolvedValueOnce({ accepted: true, status: 202, deliveryId: 'unicode', duplicate: false })
    expect((await POST(streamedRequest(body))).status).toBe(202)
    expect(m.verify.mock.calls[0][0].rawBody).toBe(raw)
    expect(m.record).toHaveBeenCalledWith(connection, JSON.parse(raw), expect.any(Object))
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
    expect(await resolve.POST(ctx({ params: { receiptId: RECEIPT }, body: { decision: 'approved', reason: 'same case', target_case_id: CASE, source_record: { id: 'original' } } })))
      .toMatchObject({ resolved: true })
    expect(m.resolve).toHaveBeenCalledWith({ ambient: true }, { organizationId: ORG, receiptId: RECEIPT, reviewerId: 'u1', decision: 'approved', reason: 'same case', targetCaseId: CASE, sourceRecord: { id: 'original' } })
    for (const [code, kind] of [['NOT_QUARANTINED', 'notFound'], ['AUTHORITY_DENIED', 'forbidden'], ['ALREADY_RESOLVED', 'conflict'], ['APPROVAL_NOT_SUPPORTED', 'conflict']] as const) {
      m.resolve.mockResolvedValueOnce({ resolved: false, code })
      await expect(resolve.POST(ctx({ params: { receiptId: RECEIPT }, body: { decision: 'rejected', reason: 'no' } }))).rejects.toMatchObject({ kind })
    }
    await expect(resolve.POST(ctx({ params: { receiptId: 'nope' }, body: { decision: 'rejected', reason: 'no' } }))).rejects.toMatchObject({ kind: 'badRequest' })
  })
})
