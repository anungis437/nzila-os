import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  withApi: vi.fn(),
  withRLSContext: vi.fn(),
  authorize: vi.fn(),
  listSources: vi.fn(),
  revoke: vi.fn(),
  publish: vi.fn(),
  execute: vi.fn(),
  executorOptions: [] as unknown[],
}))

class TestApiError extends Error {
  constructor(readonly kind: string, message: string) { super(message) }
}

vi.mock('@/lib/api/with-api', () => ({withApi:m.withApi}));
vi.mock('@/lib/api/framework', () => ({
  withApi: m.withApi,
  ApiError: {
    badRequest: (message: string) => new TestApiError('badRequest', message),
    forbidden: (message: string) => new TestApiError('forbidden', message),
    notFound: (message: string) => new TestApiError('notFound', message),
    conflict: (message: string) => new TestApiError('conflict', message),
  },
  z: require('zod'),
}))
// The source collection now declares a GET read port beside POST. Keep this
// route-delegation fixture at its existing explicit service boundary.
vi.mock('@/lib/integrations/inbound/admin-read-model', () => ({ listInboundSources: m.listSources }))
vi.mock('@/db/db', () => ({ db: { ambient: true } }))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.withRLSContext }))
vi.mock('@/lib/integrations/inbound', () => ({
  SUPPORTED_OPERATIONS: ['rename', 'constant', 'default', 'enum_translate', 'omit'],
  authorizeInboundSource: m.authorize,
  revokeInboundSource: m.revoke,
  publishMappingVersion: m.publish,
  DurableInboundCaseExecutor: class {
    constructor(options: unknown) { m.executorOptions.push(options) }
    execute = m.execute
  },
}))

const ORG = '11111111-1111-1111-1111-111111111111'

describe('admin inbound integration routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.executorOptions.length = 0
    m.withApi.mockImplementation((config: unknown, handler: (ctx: unknown) => Promise<unknown>) => Object.assign((ctx: unknown) => handler(ctx), { config }))
    m.withRLSContext.mockImplementation(async (_context: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({ tx: true }))
  })

  it('requires an administrator and the organization context on every route', async () => {
    // Each route shares the same mocked framework barrel. Complete its module
    // initialization before importing the next route in this delegation fixture.
    const routes = [
      await import('../admin/integrations/inbound/sources/route'),
      await import('../admin/integrations/inbound/sources/[sourceKey]/revoke/route'),
      await import('../admin/integrations/inbound/sources/[sourceKey]/mappings/route'),
      await import('../admin/integrations/inbound/sources/[sourceKey]/deliveries/route'),
    ]
    for (const route of routes) {
      expect((route.POST as unknown as { config: { auth: { minRole: string } } }).config.auth.minRole).toBe('admin')
      await expect(route.POST({ body: {}, params: { sourceKey: 'legacy' }, userId: 'u1' } as never)).rejects.toThrow('Organization context required')
    }
  })

  it('keeps source listing administrator-only, tenant-bound and bounded by the real query schema', async () => {
    const route = await import('../admin/integrations/inbound/sources/route')
    const config = (route.GET as unknown as { config: { auth: { minRole: string }; rlsOrgContext: boolean; query: { safeParse: (value: unknown) => { success: boolean } } } }).config
    expect(config.auth.minRole).toBe('admin')
    expect(config.rlsOrgContext).toBe(true)
    expect(config.query.safeParse({ after: 'legacy', limit: 2 }).success).toBe(true)
    expect(config.query.safeParse({ after: 'not/a/source', limit: 51 }).success).toBe(false)
    await expect(route.GET({ query: { limit: 20 }, userId: 'u1' } as never)).rejects.toThrow('Organization context required')
    expect(m.listSources).not.toHaveBeenCalled()
    const page = { sources: [{ id: 's1', sourceKey: 'legacy', status: 'active' }], hasMore: false, nextAfter: null }
    m.listSources.mockResolvedValue(page)
    expect(await route.GET({ query: { after: 'legacy', limit: 2 }, organizationId: ORG, userId: 'u1' } as never)).toEqual(page)
    expect(m.listSources).toHaveBeenCalledWith({ ambient: true }, { organizationId: ORG, after: 'legacy', limit: 2 })
  })

  it('authorizes, revokes and publishes in the caller\'s organization as the caller', async () => {
    m.authorize.mockResolvedValue({ sourceId: 's1' })
    m.revoke.mockResolvedValueOnce({ revoked: true }).mockResolvedValueOnce({ revoked: false })
    m.publish.mockResolvedValue({ version: 2, ruleDigest: 'a'.repeat(64) })
    const sources = await import('../admin/integrations/inbound/sources/route')
    const revoke = await import('../admin/integrations/inbound/sources/[sourceKey]/revoke/route')
    const mappings = await import('../admin/integrations/inbound/sources/[sourceKey]/mappings/route')

    expect(await sources.POST({ body: { source_key: 'legacy' }, organizationId: ORG, userId: 'u1' } as never)).toEqual({ sourceId: 's1' })
    expect(m.authorize).toHaveBeenCalledWith({ ambient: true }, { organizationId: ORG, sourceKey: 'legacy', actorId: 'u1' })

    expect(await revoke.POST({ body: { reason: 'ended' }, params: { sourceKey: 'legacy' }, organizationId: ORG, userId: 'u1' } as never)).toEqual({ revoked: true })
    await expect(revoke.POST({ body: { reason: 'ended' }, params: { sourceKey: 'legacy' }, organizationId: ORG, userId: 'u1' } as never)).rejects.toMatchObject({ kind: 'notFound' })

    const rule = { name: 'r', sourceEntityType: 's', targetEntityType: 'case', fields: [] }
    expect(await mappings.POST({ body: { source_schema_version: 'v1', rule }, params: { sourceKey: 'legacy' }, organizationId: ORG, userId: 'u1' } as never)).toEqual({ version: 2, ruleDigest: 'a'.repeat(64) })
    m.publish.mockRejectedValueOnce(new Error('INBOUND_SOURCE_REVOKED'))
    await expect(mappings.POST({ body: { source_schema_version: 'v1', rule }, params: { sourceKey: 'legacy' }, organizationId: ORG, userId: 'u1' } as never)).rejects.toMatchObject({ kind: 'conflict' })
  })

  it('runs a delivery through the durable executor in the caller\'s organization only, and returns the persisted receipt', async () => {
    const receipt = { kind: 'receipt', receiptId: 'r1', status: 'completed', replayed: false, caseId: 'c1', effect: 'created', reasonCode: null, retryable: false, persisted: true }
    m.execute.mockResolvedValue(receipt)
    const route = await import('../admin/integrations/inbound/sources/[sourceKey]/deliveries/route')
    const body = { idempotency_key: 'evt-1', source_schema_version: 'v1', payload: { id: 'C-1' } }
    expect(await route.POST({ body, params: { sourceKey: 'legacy' }, organizationId: ORG, userId: 'u1' } as never)).toEqual(receipt)
    expect(m.execute).toHaveBeenCalledWith({ organizationId: ORG, sourceKey: 'legacy', idempotencyKey: 'evt-1', sourceSchemaVersion: 'v1', payload: { id: 'C-1' } })

    const { inTenantTx } = m.executorOptions[0] as { inTenantTx: (org: string, work: (tx: unknown) => Promise<unknown>) => Promise<unknown> }
    expect(await inTenantTx(ORG, async (tx) => tx)).toEqual({ tx: true })
    expect(m.withRLSContext).toHaveBeenCalledWith({ organizationId: ORG }, expect.any(Function))
    expect(() => inTenantTx('22222222-2222-2222-2222-222222222222', async () => null)).toThrow(/caller's organization/)
  })

  it('maps refusals to errors and never reports a success that was not recorded', async () => {
    const route = await import('../admin/integrations/inbound/sources/[sourceKey]/deliveries/route')
    const call = () => route.POST({ body: { idempotency_key: 'k', source_schema_version: 'v1', payload: {} }, params: { sourceKey: 'legacy' }, organizationId: ORG, userId: 'u1' } as never)
    for (const [outcome, kind] of [
      [{ kind: 'denied', code: 'SOURCE_NOT_AUTHORIZED', persisted: false }, 'notFound'],
      [{ kind: 'denied', code: 'SOURCE_REVOKED', persisted: false }, 'conflict'],
      [{ kind: 'denied', code: 'INVALID_DELIVERY', persisted: false }, 'badRequest'],
      [{ kind: 'conflict', code: 'IDEMPOTENCY_KEY_REUSED', receiptId: 'r', persisted: true }, 'conflict'],
    ] as const) {
      m.execute.mockResolvedValueOnce(outcome)
      await expect(call()).rejects.toMatchObject({ kind })
    }
    const failed = { kind: 'receipt', receiptId: 'r2', status: 'failed', replayed: true, caseId: null, effect: null, reasonCode: 'AUDIT_WRITE_FAILED', retryable: true, persisted: true }
    m.execute.mockResolvedValueOnce(failed)
    expect(await call()).toEqual(failed)
  })
})
