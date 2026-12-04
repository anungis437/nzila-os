/** Wrapper/body/actor transport contract only; production authority and SQL gates require native evidence. */
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'
const methods = vi.hoisted(() => ({ readPacketLifecycle: vi.fn(), attestPacket: vi.fn(), acknowledgePacket: vi.fn() }))
vi.mock('@/lib/api/framework', async () => (await import('./support/with-api-stub')).frameworkModule)
vi.mock('@/lib/representation-workflows/packet-lifecycle', () => methods)
const { caller, declared, resetCaller } = await import('./support/with-api-stub')
const { GET } = await import('../grievances/[id]/handoff-packets/[packetId]/lifecycle/route')
const { POST: sign } = await import('../grievances/[id]/handoff-packets/[packetId]/attestation/route')
const { POST: receive } = await import('../grievances/[id]/handoff-packets/[packetId]/receipt/route')
const { ApiError } = await import('@/lib/api/errors')
const caseId = randomUUID(), packetId = randomUUID(), signatureId = randomUUID(), attestationRecordId = randomUUID()
const signBody = () => ({ operationId: randomUUID(), packetSha256: 'a'.repeat(64), signatureId, approveExactPacket: true })
const receiveBody = () => ({ operationId: randomUUID(), packetSha256: 'a'.repeat(64), attestationRecordId, acknowledgeExactPacket: true })
const request = (body?: unknown) => new NextRequest('http://localhost/api/local', { method: body === undefined ? 'GET' : 'POST',
  headers: { 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
const status = (response: unknown) => response instanceof Response ? response.status : 200
beforeEach(() => {
  vi.clearAllMocks(); resetCaller(); caller.params = { id: caseId, packetId }
  methods.attestPacket.mockResolvedValue({ recordId: randomUUID(), replay: false })
  methods.acknowledgePacket.mockResolvedValue({ recordId: randomUUID(), replay: false })
  methods.readPacketLifecycle.mockResolvedValue({ records: [] })
})
it('declares actual authenticated membership/entitlement with no role-floor shortcut', () => {
  const routes = declared.filter(row => /exact.*packet|exact immutable packet|own named packet/i.test(row.openapi?.summary ?? ''))
  expect(routes).toHaveLength(3)
  for (const row of routes) { expect(row.auth).toEqual({ required: true }); expect(row.entitlement).toBe('grievance_case_suite') }
})
it('binds every production caller to actual request identity, organization and both explicit route IDs', async () => {
  const signature = signBody(), receipt = receiveBody()
  expect(status(await sign(request(signature)))).toBe(200)
  expect(methods.attestPacket).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, caseId, packetId, signature)
  expect(status(await receive(request(receipt)))).toBe(200)
  expect(methods.acknowledgePacket).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, caseId, packetId, receipt)
  expect(status(await GET(request()))).toBe(200)
  expect(methods.readPacketLifecycle).toHaveBeenCalledWith({ organizationId: 'org_1', userId: 'u1' }, caseId, packetId)
})
it('rejects actor, office, timestamp, recipient and organization injection before service I/O', async () => {
  for (const extra of [{ signedBy: 'other' }, { organizationId: randomUUID() }, { recipientUserId: 'other' }, { signedAt: new Date().toISOString() }, { executiveOffice: 'president' }])
    expect(status(await sign(request({ ...signBody(), ...extra })))).toBe(400)
  expect(status(await receive(request({ ...receiveBody(), receivedBy: 'other' })))).toBe(400)
  expect(methods.attestPacket).not.toHaveBeenCalled(); expect(methods.acknowledgePacket).not.toHaveBeenCalled()
})
it('rejects unsupported parents, absent deliberate approval and unauthenticated callers', async () => {
  expect(status(await sign(request({ ...signBody(), approveExactPacket: false })))).toBe(400)
  caller.params.packetId = 'invalid'
  expect(status(await sign(request(signBody())))).toBe(404)
  caller.params.packetId = packetId; caller.params.id = 'invalid'
  expect(status(await receive(request(receiveBody())))).toBe(404)
  caller.params.id = caseId; caller.userId = null
  expect(status(await sign(request(signBody())))).toBe(401)
  expect(methods.attestPacket).not.toHaveBeenCalled(); expect(methods.acknowledgePacket).not.toHaveBeenCalled()
})
it('preserves actual service denial, stale-source conflict and audit failure instead of returning success', async () => {
  methods.attestPacket.mockRejectedValueOnce(ApiError.forbidden('Actual executive authority required'))
  expect(status(await sign(request(signBody())))).toBe(403)
  methods.acknowledgePacket.mockRejectedValueOnce(ApiError.conflict('No exact download'))
  expect(status(await receive(request(receiveBody())))).toBe(409)
  methods.attestPacket.mockRejectedValueOnce(new Error('Mandatory audit unavailable'))
  expect(status(await sign(request(signBody())))).toBe(500)
})
