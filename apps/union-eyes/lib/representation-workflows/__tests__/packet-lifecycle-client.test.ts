/** Controlled HTTP transport; no runtime actor, SQL authority or inbox/delivery claim. */
import { randomUUID } from 'node:crypto'
import { expect, it, vi } from 'vitest'
import { retryPacketLifecycle, type PacketLifecyclePending } from '../client/packet-lifecycle'
import { packetScope, packetHash, packetSignatureId, packetLifecycleView, recordPacketAttestation, recordPacketReceipt, packetEnvelope } from './packet-lifecycle-fixtures'
const pending = (): PacketLifecyclePending => ({ ...packetScope, actorId: 'executive', kind: 'attestation',
  command: { operationId: randomUUID(), packetSha256: packetHash, signatureId: packetSignatureId, approveExactPacket: true } })
it('settles a lost command acknowledgement by independent operation/actor/signature/packet readback', async () => {
  const view = packetLifecycleView(), command = pending()
  const transport = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { recordPacketAttestation(view, command.command.operationId); throw new Error('Lost acknowledgement') }
    return packetEnvelope(view)
  })
  expect(await retryPacketLifecycle(command, transport)).toMatchObject({ confirmed: true })
  expect(transport.mock.calls.filter(c => c[1]?.method === 'POST')).toHaveLength(1)
  const posts = transport.mock.calls.length
  expect(await retryPacketLifecycle(command, transport)).toMatchObject({ confirmed: true })
  expect(transport.mock.calls.slice(posts).every(c => c[1]?.method !== 'POST')).toBe(true)
})
it('preserves the exact command after invalid/lost acknowledgement and failed independent readback', async () => {
  const command = pending(), view = packetLifecycleView(); let reads = 0, failReadback = true
  const transport = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return new Response('unparseable acknowledgement', { status: 200 })
    reads++; if (reads > 1 && failReadback) throw new Error('Readback unavailable')
    return packetEnvelope(view)
  })
  const result = await retryPacketLifecycle(command, transport)
  expect(result).toEqual({ confirmed: false, pending: command })
  failReadback = false
  recordPacketAttestation(view, command.command.operationId)
  expect(await retryPacketLifecycle(command, transport)).toMatchObject({ confirmed: true })
  expect(transport.mock.calls.filter(c => c[1]?.method === 'POST')).toHaveLength(1)
})
it('retries only the same operation and cannot turn an unacknowledged 200 into saved', async () => {
  const command = pending(), view = packetLifecycleView(), bodies: unknown[] = []
  const transport = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { bodies.push(JSON.parse(String(init.body))); return new Response('{}', { status: 200 }) }
    return packetEnvelope(view)
  })
  expect(await retryPacketLifecycle(command, transport)).toMatchObject({ confirmed: false, pending: command })
  expect(await retryPacketLifecycle(command, transport)).toMatchObject({ confirmed: false, pending: command })
  expect(bodies).toEqual([command.command, command.command])
})
it('does not post through denied, invalid or foreign-context preflight reads', async () => {
  for (const response of [new Response('{}', { status: 403 }), packetEnvelope({}), packetEnvelope({ ...packetLifecycleView(), organizationId: randomUUID() }),
    packetEnvelope({ ...packetLifecycleView(), packetSha256: 'b'.repeat(64) })]) {
    const transport = vi.fn(async () => response)
    expect(await retryPacketLifecycle(pending(), transport)).toMatchObject({ confirmed: false })
    expect(transport).toHaveBeenCalledTimes(1)
  }
})
it('accepts a definitive rejection only with independent scoped readback showing no matching durable operation', async () => {
  const transport = vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
    ? new Response(JSON.stringify({ success: false, error: { code: 'CONFLICT', message: 'Source changed' } }), { status: 409 })
    : packetEnvelope(packetLifecycleView()))
  expect(await retryPacketLifecycle(pending(), transport)).toMatchObject({ confirmed: false, rejected: true })
})
it('a different actor or signature using the same operation ID cannot satisfy acknowledgement', async () => {
  const command = pending(), view = packetLifecycleView()
  recordPacketAttestation(view, command.command.operationId, 'other-executive')
  const transport = vi.fn(async () => packetEnvelope(view))
  expect(await retryPacketLifecycle(command, transport)).toMatchObject({ confirmed: false, pending: command })
})
it('binds actual named recipient receipt to the exact attestation, digest, actor and stable operation', async () => {
  const view = packetLifecycleView(), attestation = recordPacketAttestation(view), operationId = randomUUID()
  view.permissions.canSign = false; view.permissions.canAcknowledge = true
  const command: PacketLifecyclePending = { ...packetScope, actorId: 'recipient', kind: 'receipt', command: {
    operationId, packetSha256: packetHash, attestationRecordId: attestation.recordId, acknowledgeExactPacket: true } }
  const transport = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') { recordPacketReceipt(view, operationId); throw new Error('Lost receipt acknowledgement') }
    return packetEnvelope(view)
  })
  expect(await retryPacketLifecycle(command, transport)).toMatchObject({ confirmed: true })
  expect(JSON.parse(String(transport.mock.calls.find(c => c[1]?.method === 'POST')![1]!.body))).toEqual(command.command)
})
