import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { publishManagedOutboxEvent, resolveManagedOutboxTarget } from '../outbox-transport'

const m = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn(), end: vi.fn(), resume: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: m.lookup }))
vi.mock('node:https', () => ({ request: m.request }))
vi.mock('@/lib/integrations/credential-store', () => ({ validateManagedCredentialRef: (ref: string) => {
  const match = /^env:\/\/(UE_INTEGRATION_[A-Z0-9_]{3,200})$/.exec(ref)
  if (!match) throw new Error('Invalid managed secret reference')
  return match[1]
} }))

const ORG = '11111111-1111-4111-8111-111111111111'
const SOURCE = 'synthetic-source'
const SECRET = 'outbound-synthetic-test-signing-secret'
const entry = { organizationId: ORG, sourceKey: SOURCE, url: 'https://receiver.example.org/events', secretRef: 'env://UE_INTEGRATION_SYNTHETIC_OUTBOX', keyId: 'synthetic-outbox-v1' }
const event = { id: 'event-1', organizationId: ORG, eventType: 'integration.inbound.case_completed', payload: { receiptId: 'r1', caseId: 'c1', sourceId: 's1', effect: 'created' } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('UE_INBOUND_OUTBOX_TARGETS', JSON.stringify([entry]))
  vi.stubEnv('UE_INTEGRATION_SYNTHETIC_OUTBOX', SECRET)
  m.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
  m.request.mockImplementation((_options, response) => {
    const request = new EventEmitter() as EventEmitter & { end: typeof m.end }
    request.end = m.end.mockImplementation(() => response({ statusCode: 204, resume: m.resume }))
    return request
  })
})
afterEach(() => vi.unstubAllEnvs())

describe('managed publication destination', () => {
  it('requires one exact tenant/source binding and a strong managed secret', () => {
    expect(resolveManagedOutboxTarget(ORG, SOURCE)).toMatchObject({ organizationId: ORG, sourceKey: SOURCE, keyId: entry.keyId })
    expect(() => resolveManagedOutboxTarget('22222222-2222-4222-8222-222222222222', SOURCE)).toThrow(/No valid managed/)
    expect(() => resolveManagedOutboxTarget(ORG, 'other')).toThrow(/No valid managed/)
    vi.stubEnv('UE_INBOUND_OUTBOX_TARGETS', JSON.stringify([entry, entry]))
    expect(() => resolveManagedOutboxTarget(ORG, SOURCE)).toThrow(/No valid managed/)
    vi.stubEnv('UE_INBOUND_OUTBOX_TARGETS', JSON.stringify([entry]))
    vi.stubEnv('UE_INTEGRATION_SYNTHETIC_OUTBOX', 'short')
    expect(() => resolveManagedOutboxTarget(ORG, SOURCE)).toThrow(/No valid managed/)
  })

  it.each([
    undefined, '{bad-json', JSON.stringify([{ ...entry, secretRef: 'plaintext-secret' }]),
    ...['http://receiver.example.org/events', 'https://127.0.0.1/events', 'https://169.254.169.254/events',
      'https://receiver.example.org:8443/events', 'https://user:password@receiver.example.org/events',
      'https://receiver.example.org/events#fragment'].map((url) => JSON.stringify([{ ...entry, url }])),
  ])('refuses invalid or unsafe deployment configuration without exposing it (%#)', (config) => {
    vi.stubEnv('UE_INBOUND_OUTBOX_TARGETS', config)
    expect(() => resolveManagedOutboxTarget(ORG, SOURCE)).toThrow('No valid managed publication destination is available for this source')
    expect(m.request).not.toHaveBeenCalled()
  })
})

describe('pinned publication transport', () => {
  it('pins the verified DNS address while retaining certificate hostname, signs the body and preserves the receiver idempotency key', async () => {
    const target = resolveManagedOutboxTarget(ORG, SOURCE)
    await publishManagedOutboxEvent(target, event)
    const options = m.request.mock.calls[0][0]
    expect(m.lookup).toHaveBeenCalledOnce()
    expect(options).toMatchObject({ hostname: '93.184.216.34', servername: 'receiver.example.org', port: 443, path: '/events', agent: false, rejectUnauthorized: true })
    expect(options.headers).toMatchObject({ host: 'receiver.example.org', 'idempotency-key': event.id, 'x-nzila-event-id': event.id, 'x-nzila-key-id': entry.keyId })
    const body = m.end.mock.calls[0][0]
    expect(JSON.parse(body)).toEqual(event)
    expect(options.headers['x-nzila-signature']).toBe('sha256=' + createHmac('sha256', SECRET).update(`${options.headers['x-nzila-timestamp']}.${body}`).digest('hex'))
    expect(m.resume).toHaveBeenCalledOnce()
  })

  it.each(['127.0.0.1', '10.0.0.8', '169.254.169.254', '::1', 'fd00::1'])('refuses any private DNS answer before connecting (%s)', async (address) => {
    m.lookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }, { address, family: address.includes(':') ? 6 : 4 }])
    await expect(publishManagedOutboxEvent(resolveManagedOutboxTarget(ORG, SOURCE), event)).rejects.toThrow(/private|reserved/)
    expect(m.request).not.toHaveBeenCalled()
  })

  it.each([301, 302, 307, 400, 429, 503])('refuses HTTP %i rather than following a redirect or acknowledging it', async (statusCode) => {
    m.request.mockImplementationOnce((_options, response) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void }
      req.end = () => response({ statusCode, headers: { location: 'https://127.0.0.1/' }, resume: m.resume })
      return req
    })
    await expect(publishManagedOutboxEvent(resolveManagedOutboxTarget(ORG, SOURCE), event)).rejects.toThrow('UE_INTEGRATION_PUBLICATION_NOT_ACKNOWLEDGED')
    expect(m.request).toHaveBeenCalledOnce()
  })

  it('refuses a different event tenant before resolution or transmission', async () => {
    await expect(publishManagedOutboxEvent(resolveManagedOutboxTarget(ORG, SOURCE), { ...event, organizationId: 'foreign' })).rejects.toThrow(/TENANT_MISMATCH/)
    expect(m.lookup).not.toHaveBeenCalled()
    expect(m.request).not.toHaveBeenCalled()
  })

  it('refuses an empty DNS answer and propagates no destination credential in a transport error', async () => {
    const target = resolveManagedOutboxTarget(ORG, SOURCE)
    m.lookup.mockResolvedValueOnce([])
    await expect(publishManagedOutboxEvent(target, event)).rejects.toThrow(/No valid managed/)
    expect(m.request).not.toHaveBeenCalled()
    m.request.mockImplementationOnce(() => {
      const req = new EventEmitter() as EventEmitter & { end: () => void }
      req.end = () => req.emit('error', new Error(`receiver failure ${SECRET}`))
      return req
    })
    await expect(publishManagedOutboxEvent(target, event)).rejects.toThrow('UE_INTEGRATION_PUBLICATION_TRANSPORT_FAILED')
    expect(m.request.mock.calls[0][0].signal).toBeInstanceOf(AbortSignal)
  })
})
