/** One transaction-coupled cancellation boundary for both existing deadline models. */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { RLSTx } from '@/lib/db/with-rls-context';
import { writeDeadlineAuditEvent, type WriteAuditEventInput } from './audit';
import { lockReminderPlanAuditIn } from './reminder-recovery';

export interface CancelSourceRemindersInput {
  sourceDeadlineId: string;
  sourceTable?: 'grievance_deadlines' | 'claim_deadlines';
  organizationId: string;
  reason: 'completed' | 'cancelled';
  metadata?: WriteAuditEventInput['metadata'];
  correlationId?: string;
  actor?: { type: 'user' | 'system' | 'worker'; id: string | null };
}

/** Caller has already authorized and locked its source. Pending/claimed rows are retired
 * across both reminder kinds; frozen evidence and settled reconciliation rows are retained.
 * No commit occurs here: source, cancellation and all mandatory audit appends succeed together.
 */
export async function cancelRemindersForSourceIn(existingTx: RLSTx, input: CancelSourceRemindersInput) {
  const sourceTable = input.sourceTable ?? 'grievance_deadlines';
  const correlationId = input.correlationId ?? randomUUID();
  const actor = input.actor ?? { type: 'system', id: null };
  await lockReminderPlanAuditIn(existingTx, input.organizationId);
  const cancelled = await existingTx.execute(sql`
    UPDATE deadline_reminders SET status='cancelled', cancelled_reason=${input.reason},
      lease_owner=NULL, lease_expires_at=NULL
    WHERE source_deadline_id=${input.sourceDeadlineId}::uuid
      AND source_table=${sourceTable} AND organization_id=${input.organizationId}::uuid
      AND status IN('pending','claimed')
    RETURNING id
  `) as unknown as Array<{ id: string }>;
  const cancelledIds = cancelled.map(row => row.id);
  for (const id of cancelledIds) await writeDeadlineAuditEvent({
    organizationId: input.organizationId, sourceTable, sourceDeadlineId: input.sourceDeadlineId,
    reminderId: id, eventType: 'reminder.cancelled_reschedule', actorType: actor.type,
    actorId: actor.id, correlationId, metadata: { reason: input.reason },
  }, existingTx);
  await writeDeadlineAuditEvent({
    organizationId: input.organizationId, sourceTable, sourceDeadlineId: input.sourceDeadlineId,
    eventType: input.reason === 'completed' ? 'deadline.completed' : 'deadline.cancelled',
    actorType: actor.type, actorId: actor.id, correlationId,
    metadata: { ...input.metadata, cancelled_reminder_count: cancelledIds.length },
  }, existingTx);
  return { cancelledIds, correlationId };
}
