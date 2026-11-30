import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const m = vi.hoisted(() => ({ run: vi.fn(), read: vi.fn(), context: vi.fn() }))
vi.mock(
  '@/lib/api/framework',
  async () => (await import('./support/with-api-stub')).frameworkModule,
)
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.context }))
vi.mock('@/services/observability/realtime-alerting-service', () => ({
  runControlledInAppAlertTest: m.run,
  readControlledInAppAlertTest: m.read,
}))
const { caller, resetCaller } = await import('./support/with-api-stub')
const { POST, GET } = await import('../admin/alerts/executions/test/route')
const id = '22222222-2222-4222-8222-222222222222'
const post = (body: unknown) =>
  POST(
    new NextRequest('http://localhost/api/admin/alerts/executions/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  )
beforeEach(() => {
  vi.clearAllMocks()
  resetCaller()
  caller.role = 'admin'
  m.context.mockImplementation(async (_ctx, fn) => fn({ transaction: true }))
  m.run.mockResolvedValue({
    outcome: 'in_app_persisted',
    persisted: 1,
    read: 0,
    serviceHealth: 'not_assessed',
  })
  m.read.mockResolvedValue({ outcome: 'failed', persisted: 0 })
})
describe('controlled in-app alert route boundary', () => {
  it('binds live service work to the caller tenant and records only actual channel scope', async () => {
    expect(await post({ clientRequestId: id, channel: 'in_app' })).toMatchObject({
      outcome: 'in_app_persisted',
      read: 0,
      serviceHealth: 'not_assessed',
    })
    expect(m.run).toHaveBeenCalledWith(
      { transaction: true },
      { userId: 'u1', organizationId: caller.organizationId },
      id,
    )
  })
  it('refuses unconfigured provider channels and invalid input before any alert', async () => {
    expect(((await post({ clientRequestId: id, channel: 'email' })) as Response).status).toBe(400)
    expect(m.run).not.toHaveBeenCalled()
  })
  it('refuses unauthorized roles before work and propagates receipt/audit failures', async () => {
    caller.role = 'member'
    expect(((await post({ clientRequestId: id, channel: 'in_app' })) as Response).status).toBe(403)
    expect(m.run).not.toHaveBeenCalled()
    caller.role = 'admin'
    m.run.mockRejectedValueOnce(new Error('mandatory audit failed'))
    expect(((await post({ clientRequestId: id, channel: 'in_app' })) as Response).status).toBe(500)
  })
  it('reads an explicit execution under the same caller binding', async () => {
    expect(
      await GET(
        new NextRequest(`http://localhost/api/admin/alerts/executions/test?executionId=${id}`),
      ),
    ).toMatchObject({ outcome: 'failed', persisted: 0 })
    expect(m.read).toHaveBeenCalledWith(
      { transaction: true },
      { userId: 'u1', organizationId: caller.organizationId },
      id,
    )
  })
})
