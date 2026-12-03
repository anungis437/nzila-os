import { readSignedDeliveryBody, RequestBodyTooLargeError } from '../signed-body'
import { describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'

vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: vi.fn() }))
vi.mock('@/lib/integrations/credential-store', () => ({
  validateManagedCredentialRef: (ref: string) => {
    const match = /^env:\/\/(UE_INTEGRATION_[A-Z0-9_]{3,200})$/.exec(ref)
    if (!match) throw new Error('bad ref')
    return match[1]
  },
}))

const { hmacSha256Verifier, signInboundDelivery, verifyWebhookSignature, recordVerifiedDelivery, managedSecretResolver } = await import('../signed-delivery')

/** The route's order: verify the signature, parse the body, record it for the verified connection. */
async function verifyThenRecord(request: { headers: { get(n: string): string | null }; rawBody: string }, deps: Parameters<typeof verifyWebhookSignature>[1]) {
  const verified = await verifyWebhookSignature(request, deps)
  if (!verified.ok) return { accepted: false, status: verified.status, code: verified.code }
  let body: unknown
  try { body = JSON.parse(request.rawBody) } catch { return { accepted: false, status: 400, code: 'INVALID_DELIVERY' } }
  return recordVerifiedDelivery(verified.connection, body as never, deps)
}

const dialect = new PgDialect()
const SECRET = Buffer.from('k'.repeat(40))
const NOW = new Date('2026-11-29T12:00:00Z')
const TS = String(Math.floor(NOW.getTime() / 1000))

function fakeSystemTx(credential: Record<string, unknown> | undefined, existing?: { id: string; payload_digest: string; source_schema_version?: string }) {
  const statements: string[] = []
  const tx = {
    execute: async (query: unknown) => {
      const text = dialect.sqlToQuery(query as never).sql
      statements.push(text)
      if (text.includes('FROM ue_integration_source_credentials')) return credential ? [credential] : []
      if (text.startsWith('\n      INSERT') || text.includes('INSERT INTO ue_integration_inbound_deliveries')) return existing ? [] : [{ id: 'delivery-1' }]
      if (text.includes('SELECT id::text, payload_digest')) return existing ? [{ source_schema_version: 'v1', ...existing }] : []
      return []
    },
  }
  return { statements, inSystemTx: async <T,>(work: (tx: never) => Promise<T>) => work(tx as never) }
}

const credential = (extra: Record<string, unknown> = {}) => ({
  credential_id: 'c1', organization_id: 'org-1', source_id: 's1', source_key: 'legacy', secret_ref: 'env://UE_INTEGRATION_TEST',
  credential_active: true, source_active: true, adopted: true, ...extra,
})
const body = { source_key: 'legacy', idempotency_key: 'evt-1', source_schema_version: 'v1', payload: { id: 'C-1' } }

async function send(options: { cred?: Record<string, unknown> | undefined; rawBody?: string; headers?: Record<string, string>; secret?: Buffer; existing?: { id: string; payload_digest: string; source_schema_version?: string } } = {}) {
  const rawBody = options.rawBody ?? JSON.stringify(body)
  const headers = options.headers ?? { 'x-ue-key-id': 'key-0001', 'x-ue-timestamp': TS, 'x-ue-signature': signInboundDelivery(options.secret ?? SECRET, TS, rawBody) }
  const fake = fakeSystemTx('cred' in options ? options.cred : credential(), options.existing)
  const result = await verifyThenRecord({ headers: { get: (n: string) => headers[n] ?? null }, rawBody }, {
    inSystemTx: fake.inSystemTx, resolveSecret: () => SECRET, now: () => NOW,
  })
  return { result, writes: fake.statements.filter((s) => s.includes('INSERT')).length, statements: fake.statements }
}

describe('the provider-neutral HMAC verifier', () => {
  it('accepts its own signature and refuses any other, malformed or empty-secret one in constant time', () => {
    const signature = signInboundDelivery(SECRET, TS, 'body')
    expect(hmacSha256Verifier.verify({ message: `${TS}.body`, signature, secret: SECRET })).toBe(true)
    expect(hmacSha256Verifier.verify({ message: `${TS}.body2`, signature, secret: SECRET })).toBe(false)
    expect(hmacSha256Verifier.verify({ message: `${TS}.body`, signature: signature.toUpperCase(), secret: SECRET })).toBe(false)
    expect(hmacSha256Verifier.verify({ message: `${TS}.body`, signature: 'v1=abc', secret: SECRET })).toBe(false)
    expect(hmacSha256Verifier.verify({ message: `${TS}.body`, signature, secret: Buffer.alloc(0) })).toBe(false)
  })

  it('resolves only managed references to a provisioned secret of at least 32 bytes', () => {
    vi.stubEnv('UE_INTEGRATION_SHORT', 'short')
    vi.stubEnv('UE_INTEGRATION_GOOD', 'g'.repeat(32))
    expect(managedSecretResolver('env://UE_INTEGRATION_GOOD')?.length).toBe(32)
    expect(managedSecretResolver('env://UE_INTEGRATION_SHORT')).toBeNull()
    expect(managedSecretResolver('env://UE_INTEGRATION_ABSENT')).toBeNull()
    expect(managedSecretResolver('plaintext')).toBeNull()
    vi.unstubAllEnvs()
  })
})

describe('signed delivery acceptance', () => {
  it('records a verified delivery for the credential\'s own organization and source', async () => {
    const { result, writes } = await send()
    expect(result).toEqual({ accepted: true, status: 202, deliveryId: 'delivery-1', duplicate: false })
    expect(writes).toBe(1)
  })

  it('refuses every failure before any write, and never reads the database for an unsigned or expired request', async () => {
    const cases: Array<[Parameters<typeof send>[0], number, string, boolean]> = [
      [{ headers: {} }, 401, 'SIGNATURE_REQUIRED', false],
      [{ headers: { 'x-ue-key-id': 'key-0001', 'x-ue-timestamp': String(Number(TS) - 301), 'x-ue-signature': 'v1=' + '0'.repeat(64) } }, 401, 'SIGNATURE_EXPIRED', false],
      [{ rawBody: 'x'.repeat(1_000_001) }, 413, 'PAYLOAD_TOO_LARGE', false],
      [{ cred: undefined }, 401, 'SIGNATURE_INVALID', true],
      [{ cred: credential({ credential_active: false }) }, 401, 'SIGNATURE_INVALID', true],
      [{ secret: Buffer.from('w'.repeat(40)) }, 401, 'SIGNATURE_INVALID', true],
      [{ rawBody: JSON.stringify({ ...body, source_key: 'other-source' }) }, 403, 'SOURCE_MISMATCH', true],
      [{ cred: credential({ source_active: false }) }, 403, 'SOURCE_REVOKED', true],
      [{ cred: credential({ adopted: false }) }, 409, 'MAPPING_NOT_ADOPTED', true],
      [{ rawBody: JSON.stringify({ ...body, payload: [] }) }, 400, 'INVALID_DELIVERY', true],
      [{ rawBody: 'not json' }, 400, 'INVALID_DELIVERY', true],
    ]
    for (const [options, status, code, readsDatabase] of cases) {
      const { result, writes, statements } = await send(options)
      expect(result, code).toEqual({ accepted: false, status, code })
      expect(writes, code).toBe(0)
      expect(statements.length > 0, code).toBe(readsDatabase)
    }
  })

  it('answers a repeated delivery as a duplicate and refuses a reused key with another payload', async () => {
    const { createHash } = await import('node:crypto')
    const digest = createHash('sha256').update('{"id":"C-1"}').digest('hex')
    expect((await send({ existing: { id: 'delivery-0', payload_digest: digest } })).result).toEqual({ accepted: true, status: 200, deliveryId: 'delivery-0', duplicate: true })
    expect((await send({ existing: { id: 'delivery-0', payload_digest: 'f'.repeat(64) } })).result).toEqual({ accepted: false, status: 409, code: 'IDEMPOTENCY_KEY_REUSED' })
  })
})

it('refuses a repeated key with the same payload interpreted under another source schema', async () => {
  const { createHash } = await import('node:crypto')
  const digest = createHash('sha256').update('{"id":"C-1"}').digest('hex')
  const result = await send({ existing: { id: 'delivery-0', payload_digest: digest, source_schema_version: 'v2' } })
  expect(result.result).toEqual({ accepted: false, status: 409, code: 'IDEMPOTENCY_KEY_REUSED' })
})


describe('the bounded signed body preserves actual HMAC input', () => {
  it('keeps a real HMAC valid at the exact byte cap with multibyte characters split across actual chunks', async () => {
    const raw = '{ "message": "équipe 🧑🏾‍⚖️", "space": "  " }\n'
    const bytes = new TextEncoder().encode(raw)
    let offset = 0
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull(controller) { if (offset === bytes.length) controller.close(); else controller.enqueue(bytes.slice(offset, ++offset)) },
    }, { highWaterMark: 0 })
    const text = await readSignedDeliveryBody({ headers: new Headers(), body }, bytes.length)
    expect(text).toBe(raw)
    const signature = signInboundDelivery(SECRET, TS, raw)
    expect(hmacSha256Verifier.verify({ message: `${TS}.${text}`, signature, secret: SECRET })).toBe(true)
    expect(hmacSha256Verifier.verify({ message: `${TS}.${text.trim()}`, signature, secret: SECRET })).toBe(false)
    expect(body.locked).toBe(false)
  })

  it('rejects one byte beyond the actual cap and releases the stream lock', async () => {
    const body = new ReadableStream<Uint8Array<ArrayBuffer>>({ start(controller) { controller.enqueue(new Uint8Array([1,2])); controller.close() } })
    await expect(readSignedDeliveryBody({ headers: new Headers(), body }, 1)).rejects.toBeInstanceOf(RequestBodyTooLargeError)
    expect(body.locked).toBe(false)
  })
})
