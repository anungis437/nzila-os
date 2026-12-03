/**
 * Publication after commit (INT-08, INT-15).
 *
 * The executor writes an event row in the same transaction as the case and its receipt, so an event exists only for a
 * committed state and only in its own organization (row-level security). This publishes pending rows of one organization
 * and records a publication acknowledgement. A publisher failure leaves the row pending for the next run; it never re-runs the
 * domain write. Delivery to a subscriber is at least once: a crash between the subscriber's acceptance and the mark is
 * published again. The receiver must durably deduplicate on event.id; a database outbox cannot guarantee one external effect.
 */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { rowsOf, type InTenantTx } from './durable-inbound-executor'

export interface InboundEvent {
  /** Stable external idempotency key, preserved across publication retries. */
  readonly id: string
  readonly organizationId: string
  readonly eventType: string
  readonly payload: { receiptId: string; caseId: string; sourceId: string; effect: string }
}

export interface InboundPublicationResult {
  readonly published: number
  /** All attempts without a committed acknowledgement, including uncertain attempts. */
  readonly failed: number
  /** Publication was invoked, but its acknowledgement did not commit. Delivery may have occurred. */
  readonly uncertain: number
}

export async function publishCommittedInboundEvents(
  inTenantTx: InTenantTx,
  organizationId: string,
  publish: (event: InboundEvent) => Promise<void>,
  limit = 100,
  source?: { readonly id: string; readonly actorId: string; readonly targetKeyId: string },
): Promise<InboundPublicationResult> {
  let published = 0
  let failed = 0
  let uncertain = 0
  const pending = await inTenantTx(organizationId, async (tx: RLSTx) => rowsOf<{ id: string; event_type: string; payload: InboundEvent['payload'] }>(await tx.execute(sql`
    SELECT id::text, event_type, payload FROM ue_integration_outbox
    WHERE organization_id = ${organizationId}::uuid AND published_at IS NULL
      ${source ? sql`AND payload->>'sourceId' = ${source.id}` : sql``}
    ORDER BY created_at, id LIMIT ${limit}`)))
  for (const row of pending) {
    let attempted = false
    try {
      // The lock serializes concurrent attempts. A rolled-back acknowledgement permits later redelivery.
      const sent = await inTenantTx(organizationId, async (tx: RLSTx) => {
        if (source) {
          // Serialize publication with revocation. This source lock stays held until the acknowledgement/audit commits.
          const [active] = rowsOf<{ id: string }>(await tx.execute(sql`
            SELECT id::text FROM ue_integration_sources
            WHERE organization_id = ${organizationId}::uuid AND id = ${source.id}::uuid AND status = 'active'
            FOR SHARE`))
          if (!active) throw new Error('UE_INTEGRATION_PUBLICATION_SOURCE_NOT_ACTIVE')
          if (row.payload.sourceId !== source.id) throw new Error('UE_INTEGRATION_PUBLICATION_SOURCE_MISMATCH')
        }
        const [locked] = rowsOf<{ id: string }>(await tx.execute(sql`
          SELECT id::text FROM ue_integration_outbox WHERE id = ${row.id}::uuid AND organization_id = ${organizationId}::uuid AND published_at IS NULL FOR UPDATE SKIP LOCKED`))
        if (!locked) return false
        attempted = true
        await publish({ id: row.id, organizationId, eventType: row.event_type, payload: row.payload })
        const [acknowledged] = rowsOf<{ id: string }>(await tx.execute(sql`
          UPDATE ue_integration_outbox SET published_at = now()
          WHERE id = ${row.id}::uuid AND organization_id = ${organizationId}::uuid AND published_at IS NULL
          RETURNING id::text`))
        if (!acknowledged) throw new Error('UE_INTEGRATION_PUBLICATION_ACK_NOT_RECORDED')
        if (source) await persistAtomicAudit(tx, {
          organizationId, action: 'integration.event.published', resourceType: 'integration_outbox', resourceId: row.id,
          userId: source.actorId, details: { sourceId: source.id, receiptId: row.payload.receiptId, targetKeyId: source.targetKeyId },
        })
        return true
      })
      if (sent) published += 1
    } catch {
      failed += 1
      if (attempted) uncertain += 1
    }
  }
  return { published, failed, uncertain }
}
