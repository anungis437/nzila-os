import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'

const m = vi.hoisted(() => ({ withApi: vi.fn(), withRLSContext: vi.fn(), execute: vi.fn(), publish: vi.fn(), resolve: vi.fn(), transport: vi.fn() }))
class TestApiError extends Error { constructor(readonly kind: string, message: string) { super(message) } }
vi.mock('@/lib/api/framework', async () => ({
  withApi: m.withApi, z: (await import('zod')).z, ApiError: Object.fromEntries(['badRequest', 'forbidden', 'notFound', 'conflict', 'capabilityUnavailable'].map((kind) => [kind, (message: string) => new TestApiError(kind, message)])),
}))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.withRLSContext }))
vi.mock('@/lib/integrations/inbound', () => ({ rowsOf: (value: unknown) => value, publishCommittedInboundEvents: m.publish }))
vi.mock('@/lib/integrations/inbound/outbox-transport', () => ({ resolveManagedOutboxTarget: m.resolve, publishManagedOutboxEvent: m.transport }))
const ORG = '11111111-1111-4111-8111-111111111111'
const context = { body: {}, params: { sourceKey: 'synthetic-source' }, organizationId: ORG, userId: 'operator-1' }

beforeEach(() => {
  vi.clearAllMocks()
  m.withApi.mockImplementation((config, handler) => Object.assign(handler, { config }))
  m.withRLSContext.mockImplementation(async (_ctx, work) => work({ execute: m.execute }))
  m.execute.mockResolvedValue([{ id: 'source-1', status: 'active' }])
  m.resolve.mockReturnValue({ keyId: 'target-key-v1' })
  m.publish.mockResolvedValue({ published: 1, failed: 0, uncertain: 0 })
})

describe('source-scoped publication route', () => {
  it('requires administrator authority, rejects caller destinations and requires the resolved session context', async () => {
    const { POST } = await import('../admin/integrations/inbound/sources/[sourceKey]/events/publish/route')
    const config = (POST as unknown as { config: { auth: { minRole: string }; body: { safeParse: (value: unknown) => { success: boolean } } } }).config
    expect(config.auth.minRole).toBe('admin')
    expect(config.body.safeParse({ limit: 20 }).success).toBe(true)
    expect(config.body.safeParse({ limit: 21 }).success).toBe(false)
    for (const body of [{ url: 'https://attacker.example.org' }, { organizationId: 'foreign' }, { secretRef: 'env://UE_INTEGRATION_OTHER' }]) expect(config.body.safeParse(body).success).toBe(false)
    await expect(POST({ ...context, organizationId: undefined } as never)).rejects.toMatchObject({ kind: 'badRequest' })
    await expect(POST({ ...context, userId: undefined } as never)).rejects.toMatchObject({ kind: 'badRequest' })
  })

  it('looks up only its tenant source, binds the exact actor/target and returns actual settled counts', async () => {
    const { POST } = await import('../admin/integrations/inbound/sources/[sourceKey]/events/publish/route')
    expect(await POST(context as never)).toEqual({ published: 1, failed: 0, uncertain: 0 })
    expect(new PgDialect().sqlToQuery(m.execute.mock.calls[0][0]).params).toEqual([ORG, 'synthetic-source'])
    expect(m.resolve).toHaveBeenCalledWith(ORG, 'synthetic-source')
    expect(m.publish).toHaveBeenCalledWith(expect.any(Function), ORG, expect.any(Function), 20, { id: 'source-1', actorId: 'operator-1', targetKeyId: 'target-key-v1' })
    const [inTenantTx, , transmit] = m.publish.mock.calls[0]
    expect(() => inTenantTx('foreign', async () => null)).toThrow(/caller's organization/)
    await transmit({ id: 'e1' })
    expect(m.transport).toHaveBeenCalledWith({ keyId: 'target-key-v1' }, { id: 'e1' })
    m.publish.mockResolvedValueOnce({ published: 0, failed: 1, uncertain: 1 })
    expect(await POST(context as never)).toEqual({ published: 0, failed: 1, uncertain: 1 })
  })

  it('never calls publication for an invisible, revoked or unconfigured source', async () => {
    const { POST } = await import('../admin/integrations/inbound/sources/[sourceKey]/events/publish/route')
    m.execute.mockResolvedValueOnce([])
    await expect(POST(context as never)).rejects.toMatchObject({ kind: 'notFound' })
    m.execute.mockResolvedValueOnce([{ id: 'source-1', status: 'revoked' }])
    await expect(POST(context as never)).rejects.toMatchObject({ kind: 'conflict' })
    m.resolve.mockImplementationOnce(() => { throw new Error('configuration contains secret details') })
    await expect(POST(context as never)).rejects.toMatchObject({ kind: 'capabilityUnavailable', message: 'An approved managed publication destination is required' })
    expect(m.publish).not.toHaveBeenCalled()
  })
})
