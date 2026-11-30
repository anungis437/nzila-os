/** Bounded tenant-bound operator observations. Payloads, external identifiers, credentials and free-text failures never leave this model. */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { rowsOf, sha256 } from './durable-inbound-executor'
import { INBOUND_CASE_TYPES, INBOUND_CASE_PRIORITIES } from './inbound-case-contract'
import type { MappingRuleDefinition } from './inbound-mapping'

const identifier = (value: unknown) =>
  typeof value === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/.test(value) ? value : '[redacted]'
const code = (value: unknown) =>
  typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(value) ? value : null
export class InvalidReceiptCursor extends Error {}
function receiptCursor(raw?: string): { at: string; id: string } | null {
  if (!raw) return null
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      at?: unknown
      id?: unknown
    }
    if (
      typeof value.at !== 'string' ||
      !/^\d{4}-\d\d-\d\dT/.test(value.at) ||
      !Number.isFinite(Date.parse(value.at)) ||
      typeof value.id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.id)
    )
      throw new Error('cursor')
    return { at: value.at, id: value.id }
  } catch {
    throw new InvalidReceiptCursor('Invalid receipt cursor')
  }
}

export function mappingReviewFields(rule: MappingRuleDefinition) {
  return (Array.isArray(rule?.fields) ? rule.fields : []).slice(0, 100).map((field) => {
    const allowed =
      field.targetField === 'type'
        ? INBOUND_CASE_TYPES
        : field.targetField === 'priority'
          ? INBOUND_CASE_PRIORITIES
          : []
    const value = field.config?.value
    return {
      sourceField: identifier(field.sourceField),
      targetField: identifier(field.targetField),
      operation: identifier(field.operation),
      required: field.required === true,
      ...(typeof value === 'string' && (allowed as readonly string[]).includes(value)
        ? { value }
        : {}),
      configRedacted:
        Object.keys(field.config ?? {}).some((key) => key !== 'value') ||
        (value !== undefined &&
          !(typeof value === 'string' && (allowed as readonly string[]).includes(value))),
    }
  })
}

export async function listInboundSources(
  tx: RLSTx,
  input: { organizationId: string; after?: string; limit: number },
) {
  const items = rowsOf<{
    id: string
    sourceKey: string
    status: string
    authorizedAt: string
    revokedAt: string | null
  }>(
    await tx.execute(sql`
    SELECT id::text, source_key AS "sourceKey", status, authorized_at AS "authorizedAt", revoked_at AS "revokedAt"
    FROM ue_integration_sources WHERE organization_id = ${input.organizationId}::uuid
      ${input.after ? sql`AND source_key > ${input.after}` : sql``}
    ORDER BY source_key LIMIT ${input.limit + 1}`),
  )
  const hasMore = items.length > input.limit
  const sources = items.slice(0, input.limit)
  return { sources, hasMore, nextAfter: hasMore ? (sources.at(-1)?.sourceKey ?? null) : null }
}

export async function readInboundSource(
  tx: RLSTx,
  input: {
    organizationId: string
    sourceKey: string
    limit: number
    receiptCursor?: string
    receiptStatus?: string
  },
) {
  const cursor = receiptCursor(input.receiptCursor)
  const [source] = rowsOf<{ id: string; sourceKey: string; status: string }>(
    await tx.execute(sql`
    SELECT id::text, source_key AS "sourceKey", status FROM ue_integration_sources
    WHERE organization_id = ${input.organizationId}::uuid AND source_key = ${input.sourceKey}`),
  )
  if (!source) return null
  const mappings = rowsOf<{
    version: number
    sourceSchemaVersion: string
    ruleDigest: string
    createdAt: string
    adoptedAt: string | null
    rule: MappingRuleDefinition
  }>(
    await tx.execute(sql`
    SELECT m.version, m.source_schema_version AS "sourceSchemaVersion", m.rule_digest AS "ruleDigest", m.created_at AS "createdAt", a.adopted_at AS "adoptedAt", m.rule
    FROM ue_integration_mapping_versions m LEFT JOIN ue_integration_mapping_adoptions a
      ON a.organization_id = m.organization_id AND a.source_id = m.source_id AND a.version = m.version
    WHERE m.organization_id = ${input.organizationId}::uuid AND m.source_id = ${source.id}::uuid
    ORDER BY m.version DESC LIMIT ${input.limit}`),
  )
  const receiptRows = rowsOf<{
    id: string
    key: string
    claimedAt: string
    mappingVersion: number
    status: string
    attempts: number
    retryable: boolean
    reasonCode: string | null
    caseId: string | null
    finishedAt: string | null
    decision: string | null
  }>(
    await tx.execute(sql`
    SELECT r.id::text, r.idempotency_key AS key, r.mapping_version AS "mappingVersion", r.status, r.attempts, r.retryable,
      to_char(r.claimed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "claimedAt", r.reason_code AS "reasonCode", r.case_id::text AS "caseId", r.finished_at AS "finishedAt", q.decision
    FROM ue_integration_inbound_receipts r LEFT JOIN ue_integration_quarantine_resolutions q
      ON q.organization_id = r.organization_id AND q.receipt_id = r.id
    WHERE r.organization_id = ${input.organizationId}::uuid AND r.source_id = ${source.id}::uuid
      ${cursor ? sql`AND (r.claimed_at,r.id) < (${cursor.at}::timestamptz,${cursor.id}::uuid)` : sql``}
      ${input.receiptStatus ? sql`AND r.status=${input.receiptStatus}` : sql``}
    ORDER BY r.claimed_at DESC, r.id DESC LIMIT ${input.limit + 1}`),
  )
  const receipts = receiptRows.slice(0, input.limit)
  const last = receipts.at(-1)
  const receiptNextCursor =
    receiptRows.length > input.limit && last
      ? Buffer.from(
          JSON.stringify({
            // Keep PostgreSQL microseconds: rounding through Date would skip a neighboring receipt.
            at: last.claimedAt,
            id: last.id,
          }),
        ).toString('base64url')
      : null
  const deliveries = rowsOf<{
    id: string
    status: string
    receivedAt: string
    receiptId: string | null
  }>(
    await tx.execute(sql`
    SELECT id::text, status, received_at AS "receivedAt", receipt_id::text AS "receiptId" FROM ue_integration_inbound_deliveries
    WHERE organization_id = ${input.organizationId}::uuid AND source_id = ${source.id}::uuid
    ORDER BY received_at DESC, id DESC LIMIT ${input.limit}`),
  )
  const events = rowsOf<{
    id: string
    receiptId: string
    createdAt: string
    publishedAt: string | null
  }>(
    await tx.execute(sql`
    SELECT id::text, receipt_id::text AS "receiptId", created_at AS "createdAt", published_at AS "publishedAt" FROM ue_integration_outbox
    WHERE organization_id = ${input.organizationId}::uuid AND payload->>'sourceId' = ${source.id}
    ORDER BY created_at DESC, id DESC LIMIT ${input.limit}`),
  )
  const [summary] = rowsOf<{
    receipts: number
    completed: number
    rejected: number
    quarantined: number
    failed: number
    claimed: number
    pendingDeliveries: number
    pendingEvents: number
  }>(
    await tx.execute(sql`
    SELECT count(*)::int AS receipts, count(*) FILTER (WHERE status='completed')::int AS completed,
      count(*) FILTER (WHERE status='rejected')::int AS rejected, count(*) FILTER (WHERE status='quarantined')::int AS quarantined,
      count(*) FILTER (WHERE status='failed')::int AS failed, count(*) FILTER (WHERE status='claimed')::int AS claimed,
      (SELECT count(*)::int FROM ue_integration_inbound_deliveries d WHERE d.organization_id=${input.organizationId}::uuid AND d.source_id=${source.id}::uuid AND d.status='pending') AS "pendingDeliveries",
      (SELECT count(*)::int FROM ue_integration_outbox o WHERE o.organization_id=${input.organizationId}::uuid AND o.payload->>'sourceId'=${source.id} AND o.published_at IS NULL) AS "pendingEvents"
    FROM ue_integration_inbound_receipts WHERE organization_id=${input.organizationId}::uuid AND source_id=${source.id}::uuid`),
  )
  return {
    source,
    summary,
    limit: input.limit,
    receiptNextCursor,
    // The format version is an operational routing key, not a payload value: never substitute a redacted value into a later delivery.
    mappings: mappings.map(({ rule, ...mapping }) => ({
      ...mapping,
      fields: mappingReviewFields(rule),
    })),
    receipts: receipts.map(({ key, reasonCode, ...receipt }) => ({
      ...receipt,
      eventReferenceDigest: sha256(key),
      reasonCode: code(reasonCode),
    })),
    deliveries,
    events,
  }
}
