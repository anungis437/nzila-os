/**
 * Signed machine delivery of inbound cases (platform 0092).
 *
 * A source signs each request with a credential an administrator registered for it: a key id (sent in the clear) and a
 * shared secret held only in managed configuration (env://UE_INTEGRATION_<NAME>). `verifyInboundSignatureAndRecord` decides
 * everything before it writes anything:
 *   1. the signature headers are present and the timestamp is within the replay window;
 *   2. the key id names an active credential (system principal read): that credential, not the request, binds the
 *      delivery to one organization and one source;
 *   3. the secret resolves and the signature verifies over `<timestamp>.<raw body>` (constant-time);
 *   4. the body names the credential's own source, the source is active and has an adopted mapping version;
 * then it records the verified delivery in the organization's inbox (one per organization, source and idempotency key).
 *
 * No case is written here: the platform has no service principal that may write cases without a user session (the
 * system role may only read grievances). An authorized operator executes the inbox through the durable executor
 * (`executePendingDeliveries`), in their own tenant session, where the case, link, audit, receipt and event commit
 * together. Every refusal is fail-closed and says nothing about whether another organization's key exists.
 */
import { createHmac, timingSafeEqual } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { validateManagedCredentialRef } from '@/lib/integrations/credential-store'
import { DurableInboundCaseExecutor, canonicalJson, rowsOf, sha256, type InTenantTx, type InboundOutcome } from './durable-inbound-executor'

export const SIGNATURE_HEADERS = { keyId: 'x-ue-key-id', timestamp: 'x-ue-timestamp', signature: 'x-ue-signature' } as const
export const REPLAY_WINDOW_SECONDS = 300
export const MAX_DELIVERY_BYTES = 1_000_000

/** Provider-neutral: anything that can say whether `signature` signs `message` under `secret`. */
export interface InboundSignatureVerifier {
  verify(input: { message: string; signature: string; secret: Buffer }): boolean
}

/** HMAC-SHA256, hex, sent as `v1=<hex>`. Constant-time comparison; any malformed value is a mismatch. */
export const hmacSha256Verifier: InboundSignatureVerifier = {
  verify({ message, signature, secret }) {
    const match = /^v1=([0-9a-f]{64})$/.exec(signature)
    if (!match || secret.length === 0) return false
    const expected = createHmac('sha256', secret).update(message, 'utf8').digest()
    const given = Buffer.from(match[1], 'hex')
    return given.length === expected.length && timingSafeEqual(given, expected)
  },
}

export function signInboundDelivery(secret: Buffer, timestamp: string, rawBody: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`, 'utf8').digest('hex')}`
}

/** Resolves a managed secret reference to its bytes, or null. The default reads managed configuration (environment). */
export type SecretResolver = (secretRef: string) => Buffer | null
export const managedSecretResolver: SecretResolver = (secretRef) => {
  let name: string
  try { name = validateManagedCredentialRef(secretRef) } catch { return null }
  const value = process.env[name]
  return value && value.length >= 32 ? Buffer.from(value, 'utf8') : null
}

export type SignedDeliveryRefusal =
  | 'SIGNATURE_REQUIRED' | 'SIGNATURE_EXPIRED' | 'SIGNATURE_INVALID' | 'CREDENTIAL_UNRESOLVABLE'
  | 'SOURCE_MISMATCH' | 'SOURCE_REVOKED' | 'MAPPING_NOT_ADOPTED' | 'INVALID_DELIVERY' | 'PAYLOAD_TOO_LARGE'
  | 'IDEMPOTENCY_KEY_REUSED'

export type SignedDeliveryResult =
  | { accepted: true; status: 202 | 200; deliveryId: string; duplicate: boolean }
  | { accepted: false; status: 400 | 401 | 403 | 409 | 413; code: SignedDeliveryRefusal }

const REFUSAL_STATUS: Record<SignedDeliveryRefusal, 400 | 401 | 403 | 409 | 413> = {
  SIGNATURE_REQUIRED: 401, SIGNATURE_EXPIRED: 401, SIGNATURE_INVALID: 401, CREDENTIAL_UNRESOLVABLE: 401,
  SOURCE_MISMATCH: 403, SOURCE_REVOKED: 403, MAPPING_NOT_ADOPTED: 409, INVALID_DELIVERY: 400, PAYLOAD_TOO_LARGE: 413,
  IDEMPOTENCY_KEY_REUSED: 409,
}
const refuse = (code: SignedDeliveryRefusal): SignedDeliveryResult => ({ accepted: false, status: REFUSAL_STATUS[code], code })

export interface SignedDeliveryDeps {
  /** One transaction as the system principal (withSystemContext in production). */
  readonly inSystemTx: <T>(work: (tx: RLSTx) => Promise<T>) => Promise<T>
  readonly resolveSecret?: SecretResolver
  readonly verifier?: InboundSignatureVerifier
  readonly now?: () => Date
}

interface CredentialRow {
  credential_id: string
  organization_id: string
  source_id: string
  source_key: string
  secret_ref: string
  credential_active: boolean
  source_active: boolean
  adopted: boolean
}

export async function verifyInboundSignatureAndRecord(
  request: { headers: { get(name: string): string | null }; rawBody: string },
  deps: SignedDeliveryDeps,
): Promise<SignedDeliveryResult> {
  const keyId = request.headers.get(SIGNATURE_HEADERS.keyId)?.trim() ?? ''
  const timestamp = request.headers.get(SIGNATURE_HEADERS.timestamp)?.trim() ?? ''
  const signature = request.headers.get(SIGNATURE_HEADERS.signature)?.trim() ?? ''
  if (!keyId || !timestamp || !signature || !/^\d{9,12}$/.test(timestamp)) return refuse('SIGNATURE_REQUIRED')
  if (Buffer.byteLength(request.rawBody, 'utf8') > MAX_DELIVERY_BYTES) return refuse('PAYLOAD_TOO_LARGE')
  const nowSeconds = Math.floor((deps.now ?? (() => new Date()))().getTime() / 1000)
  if (Math.abs(nowSeconds - Number(timestamp)) > REPLAY_WINDOW_SECONDS) return refuse('SIGNATURE_EXPIRED')

  return deps.inSystemTx(async (tx) => {
    const [credential] = rowsOf<CredentialRow>(await tx.execute(sql`
      SELECT c.id::text AS credential_id, c.organization_id::text AS organization_id, c.source_id::text AS source_id,
        s.source_key, c.secret_ref, c.status = 'active' AS credential_active, s.status = 'active' AS source_active,
        EXISTS (SELECT 1 FROM ue_integration_mapping_adoptions a
                WHERE a.organization_id = c.organization_id AND a.source_id = c.source_id) AS adopted
      FROM ue_integration_source_credentials c
      JOIN ue_integration_sources s ON s.organization_id = c.organization_id AND s.id = c.source_id
      WHERE c.key_id = ${keyId}`))
    // An unknown key, a revoked key and a wrong signature are the same answer: nothing about other keys is disclosed.
    if (!credential || !credential.credential_active) return refuse('SIGNATURE_INVALID')
    const secret = (deps.resolveSecret ?? managedSecretResolver)(credential.secret_ref)
    if (!secret) return refuse('CREDENTIAL_UNRESOLVABLE')
    if (!(deps.verifier ?? hmacSha256Verifier).verify({ message: `${timestamp}.${request.rawBody}`, signature, secret })) {
      return refuse('SIGNATURE_INVALID')
    }

    let body: { source_key?: unknown; idempotency_key?: unknown; source_schema_version?: unknown; payload?: unknown }
    try { body = JSON.parse(request.rawBody) } catch { return refuse('INVALID_DELIVERY') }
    if (!body || typeof body !== 'object') return refuse('INVALID_DELIVERY')
    // The credential decides the organization and source; a body that names another source is refused, not redirected.
    if (body.source_key !== credential.source_key) return refuse('SOURCE_MISMATCH')
    if (!credential.source_active) return refuse('SOURCE_REVOKED')
    if (!credential.adopted) return refuse('MAPPING_NOT_ADOPTED')
    const key = typeof body.idempotency_key === 'string' ? body.idempotency_key.trim() : ''
    const schema = typeof body.source_schema_version === 'string' ? body.source_schema_version.trim() : ''
    if (!key || key.length > 255 || !schema || schema.length > 50
        || !body.payload || typeof body.payload !== 'object' || Array.isArray(body.payload)) return refuse('INVALID_DELIVERY')
    const digest = sha256(canonicalJson(body.payload))

    const [inserted] = rowsOf<{ id: string }>(await tx.execute(sql`
      INSERT INTO ue_integration_inbound_deliveries
        (organization_id, source_id, credential_id, idempotency_key, source_schema_version, payload, payload_digest)
      VALUES (${credential.organization_id}::uuid, ${credential.source_id}::uuid, ${credential.credential_id}::uuid, ${key},
        ${schema}, ${JSON.stringify(body.payload)}::jsonb, ${digest})
      ON CONFLICT (organization_id, source_id, idempotency_key) DO NOTHING
      RETURNING id::text`))
    if (inserted) return { accepted: true, status: 202, deliveryId: inserted.id, duplicate: false } as const
    const [existing] = rowsOf<{ id: string; payload_digest: string }>(await tx.execute(sql`
      SELECT id::text, payload_digest FROM ue_integration_inbound_deliveries
      WHERE organization_id = ${credential.organization_id}::uuid AND source_id = ${credential.source_id}::uuid
        AND idempotency_key = ${key}`))
    if (!existing || existing.payload_digest !== digest) return refuse('IDEMPOTENCY_KEY_REUSED')
    return { accepted: true, status: 200, deliveryId: existing.id, duplicate: true } as const
  })
}

export interface DrainResult {
  readonly executed: number
  readonly pending: number
  readonly outcomes: ReadonlyArray<{ deliveryId: string; outcome: InboundOutcome }>
}

/**
 * Executes an organization's pending inbox through the durable executor, in the operator's own tenant session. A
 * delivery is marked executed (with its receipt and the mandatory audit, in one transaction) only when its receipt has
 * settled; one still claimed elsewhere, or refused, stays pending and is reported.
 */
export async function executePendingDeliveries(
  inTenantTx: InTenantTx,
  input: { organizationId: string; operatorId: string; limit?: number },
): Promise<DrainResult> {
  const pending = await inTenantTx(input.organizationId, async (tx) => rowsOf<{
    id: string; source_key: string; idempotency_key: string; source_schema_version: string; payload: Record<string, unknown>
  }>(await tx.execute(sql`
    SELECT d.id::text, s.source_key, d.idempotency_key, d.source_schema_version, d.payload
    FROM ue_integration_inbound_deliveries d
    JOIN ue_integration_sources s ON s.organization_id = d.organization_id AND s.id = d.source_id
    WHERE d.organization_id = ${input.organizationId}::uuid AND d.status = 'pending'
    ORDER BY d.received_at, d.id LIMIT ${Math.min(Math.max(input.limit ?? 50, 1), 200)}`)))
  const executor = new DurableInboundCaseExecutor({ inTenantTx })
  const outcomes: Array<{ deliveryId: string; outcome: InboundOutcome }> = []
  let executed = 0
  for (const delivery of pending) {
    const outcome = await executor.execute({
      organizationId: input.organizationId, sourceKey: delivery.source_key, idempotencyKey: delivery.idempotency_key,
      sourceSchemaVersion: delivery.source_schema_version, payload: delivery.payload,
    })
    outcomes.push({ deliveryId: delivery.id, outcome })
    if (outcome.kind !== 'receipt' || outcome.status === 'claimed') continue
    const marked = await inTenantTx(input.organizationId, async (tx) => {
      const [row] = rowsOf<{ id: string }>(await tx.execute(sql`
        UPDATE ue_integration_inbound_deliveries
        SET status = 'executed', receipt_id = ${outcome.receiptId}::uuid, executed_by = ${input.operatorId}, executed_at = now()
        WHERE id = ${delivery.id}::uuid AND organization_id = ${input.organizationId}::uuid AND status = 'pending'
        RETURNING id::text`))
      if (!row) return false
      await persistAtomicAudit(tx, {
        organizationId: input.organizationId, action: 'integration.inbound.delivery_executed', resourceType: 'integration_inbound_delivery',
        resourceId: delivery.id, userId: input.operatorId,
        details: { receiptId: outcome.receiptId, status: outcome.status, replayed: outcome.replayed },
      })
      return true
    })
    if (marked) executed += 1
  }
  return { executed, pending: pending.length - executed, outcomes }
}
