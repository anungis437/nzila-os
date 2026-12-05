/**
 * Authorizing, revoking and versioning an inbound source (INT-11, INT-12).
 *
 * Each runs in the caller's tenant transaction and records its mandatory audit in that transaction. The caller decides
 * who may do it (an organization administrator); these functions record who did. Revocation is terminal and stops new
 * ingest at the database (the receipt guard refuses a claim on a revoked source); cases, links and receipts that already
 * exist are kept. A mapping version is immutable: a change is a new version, and a receipt keeps the version it ran.
 */
import { sql } from 'drizzle-orm'
import type { MappingRuleDefinition } from './inbound-mapping'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { canonicalJson, rowsOf, sha256 } from './durable-inbound-executor'
import { validateManagedCredentialRef } from '@/lib/integrations/credential-store'

export async function authorizeInboundSource(
  tx: RLSTx,
  input: { organizationId: string; sourceKey: string; actorId: string },
): Promise<{ sourceId: string }> {
  const [row] = rowsOf<{ id: string }>(await tx.execute(sql`
    INSERT INTO ue_integration_sources (organization_id, source_key, authorized_by)
    VALUES (${input.organizationId}::uuid, ${input.sourceKey}, ${input.actorId})
    RETURNING id::text`))
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId, action: 'integration.source.authorized', resourceType: 'integration_source',
    resourceId: row.id, userId: input.actorId, details: { sourceKey: input.sourceKey },
  })
  return { sourceId: row.id }
}

export async function revokeInboundSource(
  tx: RLSTx,
  input: { organizationId: string; sourceKey: string; actorId: string; reason: string },
): Promise<{ revoked: boolean }> {
  if (!input.reason.trim()) throw new Error('INBOUND_SOURCE_REVOCATION_REASON_REQUIRED')
  const [row] = rowsOf<{ id: string }>(await tx.execute(sql`
    UPDATE ue_integration_sources
    SET status = 'revoked', revoked_by = ${input.actorId}, revoked_at = now(), revocation_reason = ${input.reason.trim()}
    WHERE organization_id = ${input.organizationId}::uuid AND source_key = ${input.sourceKey} AND status = 'active'
    RETURNING id::text`))
  if (!row) return { revoked: false }
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId, action: 'integration.source.revoked', resourceType: 'integration_source',
    resourceId: row.id, userId: input.actorId, details: { sourceKey: input.sourceKey },
  })
  return { revoked: true }
}

export async function publishMappingVersion(
  tx: RLSTx,
  input: { organizationId: string; sourceKey: string; actorId: string; sourceSchemaVersion: string; rule: MappingRuleDefinition },
): Promise<{ version: number; ruleDigest: string }> {
  if (input.rule.targetEntityType !== 'case') throw new Error('INBOUND_MAPPING_TARGET_UNSUPPORTED')
  const ruleDigest = sha256(canonicalJson(input.rule))
  // The next number is taken under the source's row lock, so two publishers never claim the same version.
  const [source] = rowsOf<{ id: string; status: string }>(await tx.execute(sql`
    SELECT id::text, status FROM ue_integration_sources
    WHERE organization_id = ${input.organizationId}::uuid AND source_key = ${input.sourceKey}
    FOR UPDATE`))
  if (!source) throw new Error('INBOUND_SOURCE_NOT_AUTHORIZED')
  if (source.status !== 'active') throw new Error('INBOUND_SOURCE_REVOKED')
  const [row] = rowsOf<{ version: number }>(await tx.execute(sql`
    INSERT INTO ue_integration_mapping_versions
      (organization_id, source_id, version, target_entity, source_schema_version, rule, rule_digest, created_by)
    SELECT ${input.organizationId}::uuid, ${source.id}::uuid, coalesce(max(version), 0) + 1, 'case', ${input.sourceSchemaVersion},
      ${JSON.stringify(input.rule)}::jsonb, ${ruleDigest}, ${input.actorId}
    FROM ue_integration_mapping_versions WHERE organization_id = ${input.organizationId}::uuid AND source_id = ${source.id}::uuid
    RETURNING version`))
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId, action: 'integration.mapping.published', resourceType: 'integration_source',
    resourceId: source.id, userId: input.actorId, details: { version: row.version, ruleDigest, sourceSchemaVersion: input.sourceSchemaVersion },
  })
  return { version: row.version, ruleDigest }
}

/** Adopt a published mapping version (platform 0092): only an adopted version runs. Audited in the same transaction. */
export async function adoptMappingVersion(
  tx: RLSTx,
  input: { organizationId: string; sourceKey: string; version: number; actorId: string },
): Promise<{ adopted: boolean }> {
  const [row] = rowsOf<{ id: string; source_id: string }>(await tx.execute(sql`
    INSERT INTO ue_integration_mapping_adoptions (organization_id, source_id, version, adopted_by)
    SELECT m.organization_id, m.source_id, m.version, ${input.actorId}
    FROM ue_integration_mapping_versions m JOIN ue_integration_sources s ON s.organization_id = m.organization_id AND s.id = m.source_id
    WHERE m.organization_id = ${input.organizationId}::uuid AND s.source_key = ${input.sourceKey} AND s.status = 'active'
      AND m.version = ${input.version}
    ON CONFLICT (organization_id, source_id, version) DO NOTHING
    RETURNING id::text, source_id::text`))
  if (!row) return { adopted: false }
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId, action: 'integration.mapping.adopted', resourceType: 'integration_source',
    resourceId: row.source_id, userId: input.actorId, details: { version: input.version },
  })
  return { adopted: true }
}

const KEY_ID = /^[A-Za-z0-9._-]{8,100}$/

/**
 * Register a source's signing credential: a public key id and a managed secret reference (env://UE_INTEGRATION_<NAME>).
 * The secret itself is never stored or accepted here. Audited in the same transaction.
 */
export async function registerSourceCredential(
  tx: RLSTx,
  input: { organizationId: string; sourceKey: string; keyId: string; secretRef: string; actorId: string },
): Promise<{ credentialId: string } | { refused: 'INVALID_KEY_ID' | 'INVALID_SECRET_REF' | 'SOURCE_NOT_ACTIVE' }> {
  if (!KEY_ID.test(input.keyId)) return { refused: 'INVALID_KEY_ID' }
  try { validateManagedCredentialRef(input.secretRef) } catch { return { refused: 'INVALID_SECRET_REF' } }
  const [row] = rowsOf<{ id: string; source_id: string }>(await tx.execute(sql`
    INSERT INTO ue_integration_source_credentials (organization_id, source_id, key_id, secret_ref, created_by)
    SELECT s.organization_id, s.id, ${input.keyId}, ${input.secretRef}, ${input.actorId}
    FROM ue_integration_sources s
    WHERE s.organization_id = ${input.organizationId}::uuid AND s.source_key = ${input.sourceKey} AND s.status = 'active'
    RETURNING id::text, source_id::text`))
  if (!row) return { refused: 'SOURCE_NOT_ACTIVE' }
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId, action: 'integration.credential.registered', resourceType: 'integration_source',
    resourceId: row.source_id, userId: input.actorId, details: { credentialId: row.id, keyId: input.keyId },
  })
  return { credentialId: row.id }
}

/** Revoke a signing credential; terminal. Audited in the same transaction. */
export async function revokeSourceCredential(
  tx: RLSTx,
  input: { organizationId: string; keyId: string; actorId: string },
): Promise<{ revoked: boolean }> {
  const [row] = rowsOf<{ id: string; source_id: string }>(await tx.execute(sql`
    UPDATE ue_integration_source_credentials SET status = 'revoked', revoked_by = ${input.actorId}, revoked_at = now()
    WHERE organization_id = ${input.organizationId}::uuid AND key_id = ${input.keyId} AND status = 'active'
    RETURNING id::text, source_id::text`))
  if (!row) return { revoked: false }
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId, action: 'integration.credential.revoked', resourceType: 'integration_source',
    resourceId: row.source_id, userId: input.actorId, details: { credentialId: row.id, keyId: input.keyId },
  })
  return { revoked: true }
}

/** Days an executed signed delivery keeps its original payload; the storage guard enforces the same period (platform 0123). */
export const INBOUND_PAYLOAD_RETENTION_DAYS = 180

/**
 * Applies the retention rule to one source (INT-13): every executed delivery older than the retention period has its payload
 * replaced by the empty object, keeping its digest, receipt and every other fact, with who expired it. Pending deliveries are never
 * touched. One audit records the batch in the same transaction.
 */
export async function expireRetainedInboundPayloads(
  tx: RLSTx,
  input: { organizationId: string; sourceKey: string; actorId: string },
): Promise<{ expired: number }> {
  const expired = rowsOf<{ id: string }>(await tx.execute(sql`
    UPDATE ue_integration_inbound_deliveries d
    SET payload = '{}'::jsonb, payload_expired_at = clock_timestamp(), payload_expired_by = ${input.actorId}
    FROM ue_integration_sources s
    WHERE s.organization_id = ${input.organizationId}::uuid AND s.source_key = ${input.sourceKey}
      AND d.organization_id = s.organization_id AND d.source_id = s.id
      AND d.status = 'executed' AND d.payload_expired_at IS NULL
      AND d.executed_at <= clock_timestamp() - make_interval(days => ${INBOUND_PAYLOAD_RETENTION_DAYS})
    RETURNING d.id::text`))
  if (expired.length > 0)
    await persistAtomicAudit(tx, {
      organizationId: input.organizationId, action: 'integration.inbound_payload.expired', resourceType: 'integration_source',
      resourceId: input.sourceKey, userId: input.actorId,
      details: { sourceKey: input.sourceKey, expired: expired.length, retentionDays: INBOUND_PAYLOAD_RETENTION_DAYS },
    })
  return { expired: expired.length }
}
