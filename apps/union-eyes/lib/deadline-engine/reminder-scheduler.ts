import {sqlIn} from '@/lib/db/sql-in'
/**
 * Union Eyes Deadline Engine — reminder scheduler
 *
 * Creates durable reminder rows in `deadline_reminders`, one per
 * (recipient × offset). Callers use scheduleGrievanceDeadlineReminders()
 * when a deadline is created, rescheduled, or its recipient set changes.
 *
 * Atomicity guarantees:
 *  - Cancel-and-insert happens in a SINGLE SERIALIZABLE transaction. If it
 *    aborts, no partial reminders exist.
 *  - Rescheduling relies on the pending-uniqueness partial index
 *    (see migrations/0045_union_eyes_deadline_engine.sql). If two
 *    concurrent schedules race, exactly one wins.
 *  - The scheduler emits `reminder.scheduled` / `reminder.cancelled_reschedule`
 *    audit events for every reminder row it touches — no silent side effects.
 */
import { cancelRemindersForSourceIn, type CancelSourceRemindersInput } from './reminder-cancellation';
import {frozenReminderPlansIn,sameFrozenReminderPlan,lockReminderPlanAuditIn} from './reminder-recovery';
import {AuthorityStoreError} from '@/lib/authority/store/executor';
import { issueDeadlineReminderCapability } from './recipient-authority';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { db } from '@/db';
import { logger } from '@/lib/logger';
import { writeDeadlineAuditEvent, type WriteAuditEventInput } from './audit';
import type { RLSTx } from '@/lib/db/with-rls-context';
import { resolveGrievanceDeadlineRecipients } from './recipient-resolver';
import { isKnownTimeZone, shiftByCalendarDaysInZone } from './deadline-day';
import { loadOrganizationTimeZone } from './organization-time-zone';
import type { DeadlineReminderKind, RecipientSnapshot } from './types';

export interface ScheduleGrievanceRemindersInput {
  sourceDeadlineId: string;
  grievanceId: string;
  sourceTable?: 'grievance_deadlines' | 'claim_deadlines';
  organizationId?: string;
  dueDate: Date;
  reminderOffsetsInDays: number[];
  /**
   * IANA zone the reminder offsets are counted in, recorded on each reminder row. Omitted: the organization's own zone
   * (organization-time-zone.ts), so "N days before" keeps the deadline's local time of day across a daylight-saving change.
   */
  timezone?: string;
  correlationId?: string;
  actor?: { type: 'user' | 'system' | 'worker'; id: string | null };
  reminderKind?: DeadlineReminderKind;
}

export interface ScheduleGrievanceRemindersResult {
  correlationId: string;
  organizationId: string;
  scheduled: Array<{
    id: string;
    scheduledFor: string;
    offsetDays: number;
    recipientRole: string;
    recipientEmailHash: string;
  }>;
  cancelledForReschedule: string[];
  skipped: Array<{ role: string; reason: string }>;
  skippedInPast: Array<{ offsetDays: number; scheduledFor: string }>;
}

/**
 * The scheduled_for instant for a reminder N days before dueDate: N calendar days earlier at the same wall-clock time in the
 * organization's zone. A deadline due at 23:59 (a calendar-day deadline, deadline-day.ts) is reminded at 23:59 N days before,
 * even when a daylight-saving change lies between; in UTC this is plain 24-hour arithmetic. Callers that need business-day
 * offsets or a fixed send hour MUST expand that into an explicit UTC Date before calling.
 */
export function computeScheduledFor(dueDate: Date, offsetDays: number, timezone: string): Date {
  return shiftByCalendarDaysInZone(dueDate, -offsetDays, timezone);
}

function hashEmail(email: string): string {
  return createHash('sha256').update(email.toLowerCase().trim()).digest('hex');
}

/**
 * Schedule reminders for a grievance deadline. Callers MUST invoke this
 * again if the deadline is rescheduled — this function will cancel the
 * old pending rows atomically. Pass the existing case transaction to couple source, recipient reads, reminders and audit.
 */
export async function scheduleGrievanceDeadlineReminders(
  input: ScheduleGrievanceRemindersInput,
  existingTx?: RLSTx,
): Promise<ScheduleGrievanceRemindersResult> {
  if (!existingTx) return db.transaction(tx => scheduleGrievanceDeadlineReminders(input, tx), { isolationLevel: 'serializable' });
  const sourceTable = input.sourceTable ?? 'grievance_deadlines';
  const correlationId = input.correlationId ?? randomUUID();
  const audit = (entry: WriteAuditEventInput) => existingTx ? writeDeadlineAuditEvent(entry, existingTx) : writeDeadlineAuditEvent(entry);
  const actor = input.actor ?? { type: 'system', id: null };
  const reminderKind: DeadlineReminderKind = input.reminderKind ?? 'upcoming';

  if (input.reminderOffsetsInDays.length === 0) {
    throw new Error('deadline-engine.scheduler: reminderOffsetsInDays must be non-empty');
  }
  if (input.timezone !== undefined && !isKnownTimeZone(input.timezone)) {
    throw new Error(`deadline-engine.scheduler: timezone "${input.timezone}" is not a known IANA time zone`);
  }

  // 1. Recipient resolution, using the caller transaction when supplied.
  const recipientInput = { sourceTable, organizationId: input.organizationId, sourceDeadlineId: input.sourceDeadlineId, grievanceId: input.grievanceId, correlationId };
  const resolution = existingTx ? await resolveGrievanceDeadlineRecipients(recipientInput, existingTx)
    : await resolveGrievanceDeadlineRecipients(recipientInput);

  await lockReminderPlanAuditIn(existingTx,resolution.organizationId);
  if (resolution.recipients.length === 0) {
    await existingTx.execute(sql`UPDATE deadline_reminders SET status='cancelled',cancelled_reason='no_verified_recipients',lease_owner=NULL,lease_expires_at=NULL
      WHERE organization_id=${resolution.organizationId}::uuid AND source_table=${sourceTable} AND source_deadline_id=${input.sourceDeadlineId}::uuid AND status IN('pending','claimed')`);
    logger.warn('deadline-engine.scheduler: no recipients resolved; nothing scheduled', {
      correlationId,
      sourceDeadlineId: input.sourceDeadlineId,
      grievanceId: input.grievanceId,
    });
    await audit({
      organizationId: resolution.organizationId,
      sourceTable,
      sourceDeadlineId: input.sourceDeadlineId,
      eventType: 'deadline.created',
      actorType: actor.type,
      actorId: actor.id,
      correlationId,
      metadata: {
        outcome: 'no_recipients',
        skipped_count: resolution.skipped.length,
      },
    });
    return {
      correlationId,
      organizationId: resolution.organizationId,
      scheduled: [],
      cancelledForReschedule: [],
      skipped: resolution.skipped,
      skippedInPast: [],
    };
  }

  const timezone = input.timezone ?? (await loadOrganizationTimeZone(resolution.organizationId)).timeZone;

  const now = new Date();
  const skippedInPast: Array<{ offsetDays: number; scheduledFor: string }> = [];

  // 2. Compute the planned reminder rows.
  const planned = input.reminderOffsetsInDays.flatMap((offsetDays) => {
    const computed = computeScheduledFor(input.dueDate, offsetDays, timezone);
    // An overdue reminder is past its due instant by definition (the overdue cron only finds past-due deadlines): it is
    // sent as soon as it is detected instead of being discarded as "in the past", which left overdue reminders unsent.
    const scheduledFor = reminderKind === 'overdue' && computed.getTime() < now.getTime() ? now : computed;
    if (scheduledFor.getTime() < now.getTime()) {
      skippedInPast.push({
        offsetDays,
        scheduledFor: scheduledFor.toISOString(),
      });
      return [] as Array<{ offsetDays: number; scheduledFor: Date; recipient: RecipientSnapshot }>;
    }
    return resolution.recipients.map((recipient) => ({
      offsetDays,
      scheduledFor,
      recipient,
    }));
  });

  // 3. Atomic cancel-then-insert.
  const scheduled: ScheduleGrievanceRemindersResult['scheduled'] = [];
  const cancelledIds: string[] = [];

  const preservedForRecovery:string[]=[];
  const writeReminders = async (tx: RLSTx) => {
    const frozen=await frozenReminderPlansIn(tx,{organizationId:resolution.organizationId,sourceTable,sourceDeadlineId:input.sourceDeadlineId});
    const retained=frozen.filter(old=>planned.some(p=>sameFrozenReminderPlan(old,p,reminderKind,timezone,hashEmail(p.recipient.email),input.dueDate)));
    preservedForRecovery.push(...retained.map(row=>row.id));
    // Cancel prior pending rows for this deadline (rescheduling semantics).
    const cancelResult = await tx.execute(sql`
      update deadline_reminders
         set status = 'cancelled',
             cancelled_reason = 'rescheduled',
             lease_owner = null,
             lease_expires_at = null
       where source_deadline_id = ${input.sourceDeadlineId}::uuid AND source_table=${sourceTable} AND organization_id=${resolution.organizationId}::uuid
         and status IN('pending','claimed') AND reminder_kind=${reminderKind}
         AND NOT (${sqlIn(sql`id`, preservedForRecovery)})
       returning id
    `);
    for (const row of cancelResult as unknown as Array<{ id: string }>) {
      cancelledIds.push(row.id);
    }

    for (const p of planned) {
      if(retained.some(old=>sameFrozenReminderPlan(old,p,reminderKind,timezone,hashEmail(p.recipient.email),input.dueDate)))continue;
      const emailHash = hashEmail(p.recipient.email);
      const inserted = await tx.execute(sql`
        insert into deadline_reminders (
          source_table, source_deadline_id, organization_id,
          offset_days, scheduled_for, timezone, reminder_kind,
          recipient_user_id, recipient_role, recipient_email,
          recipient_email_hash, recipient_locale
        ) values (
          ${sourceTable},
          ${input.sourceDeadlineId}::uuid,
          ${resolution.organizationId}::uuid,
          ${p.offsetDays},
          ${p.scheduledFor.toISOString()}::timestamptz,
          ${timezone},
          ${reminderKind},
          ${p.recipient.userId},
          ${p.recipient.role},
          ${p.recipient.email},
          ${emailHash},
          ${p.recipient.locale}
        )
        on conflict (organization_id, source_table, source_deadline_id, recipient_email_hash, offset_days, reminder_kind)
        where status = 'pending'
        do nothing
        returning id, scheduled_for, offset_days, recipient_role, recipient_email_hash
      `);

      for (const row of inserted as unknown as Array<{
        id: string;
        scheduled_for: string | Date;
        offset_days: number;
        recipient_role: string;
        recipient_email_hash: string;
      }>) {
        try{await issueDeadlineReminderCapability(tx, { reminderId: row.id });}catch(error){
          // Only a bounded no-write recipient refusal is skippable. ACL/store faults and a malformed written receipt abort.
          if(!(error instanceof AuthorityStoreError)||error.code!=='DENIED')throw error;
          await tx.execute(sql`UPDATE deadline_reminders SET status='cancelled',cancelled_reason='recipient_no_longer_eligible'
            WHERE id=${row.id}::uuid AND organization_id=${resolution.organizationId}::uuid AND source_table=${sourceTable} AND authority_capability IS NULL AND status='pending'`);
          resolution.skipped.push({role:p.recipient.role,reason:'Recipient no longer eligible at capability admission'});
          await audit({organizationId:resolution.organizationId,sourceTable,sourceDeadlineId:input.sourceDeadlineId,reminderId:row.id,eventType:'reminder.cancelled_reschedule',actorType:actor.type,actorId:actor.id,correlationId,metadata:{reason:'recipient_no_longer_eligible',provider_called:false}});
          continue;
        }
        scheduled.push({
          id: row.id,
          scheduledFor:
            row.scheduled_for instanceof Date
              ? row.scheduled_for.toISOString()
              : String(row.scheduled_for),
          offsetDays: row.offset_days,
          recipientRole: row.recipient_role,
          recipientEmailHash: row.recipient_email_hash,
        });
      }
    }
  };
  if (existingTx) await writeReminders(existingTx);
  else await db.transaction(writeReminders);

  // 4. Audit events — one per cancellation, one per new schedule, plus
  //    a summary deadline.created / deadline.rescheduled event.
  for (const id of cancelledIds) {
    await audit({
      organizationId: resolution.organizationId,
      sourceTable,
      sourceDeadlineId: input.sourceDeadlineId,
      reminderId: id,
      eventType: 'reminder.cancelled_reschedule',
      actorType: actor.type,
      actorId: actor.id,
      correlationId,
      metadata: { reason: 'rescheduled' },
    });
  }

  for (const s of scheduled) {
    await audit({
      organizationId: resolution.organizationId,
      sourceTable,
      sourceDeadlineId: input.sourceDeadlineId,
      reminderId: s.id,
      eventType: 'reminder.scheduled',
      actorType: actor.type,
      actorId: actor.id,
      correlationId,
      metadata: {
        offset_days: s.offsetDays,
        scheduled_for: s.scheduledFor,
        recipient_role: s.recipientRole,
        recipient_email_hash: s.recipientEmailHash,
      },
    });
  }

  await audit({
    organizationId: resolution.organizationId,
    sourceTable,
    sourceDeadlineId: input.sourceDeadlineId,
    eventType: cancelledIds.length > 0 ? 'deadline.rescheduled' : 'deadline.created',
    actorType: actor.type,
    actorId: actor.id,
    correlationId,
    metadata: {
      due_date: input.dueDate.toISOString(),
      timezone,
      reminder_kind: reminderKind,
      scheduled_count: scheduled.length,
      cancelled_count: cancelledIds.length,preserved_frozen_count:preservedForRecovery.length,
      skipped_in_past_count: skippedInPast.length,
      recipient_count: resolution.recipients.length,
    },
  });

  logger.info('deadline-engine.scheduler: scheduling complete', {
    correlationId,
    sourceDeadlineId: input.sourceDeadlineId,
    scheduledCount: scheduled.length,
    cancelledCount: cancelledIds.length,
    skippedRecipientCount: resolution.skipped.length,
    skippedInPastCount: skippedInPast.length,
  });

  return {
    correlationId,
    organizationId: resolution.organizationId,
    scheduled,
    cancelledForReschedule: cancelledIds,
    skipped: resolution.skipped,
    skippedInPast,
  };
}

/** Compatibility export; source commands pass their transaction to keep state and audit coupled. */
export async function cancelGrievanceDeadlineReminders(input: CancelSourceRemindersInput, existingTx?: RLSTx) {
  if (!existingTx) return db.transaction(tx => cancelRemindersForSourceIn(tx, input));
  return cancelRemindersForSourceIn(existingTx, input);
}

/** The generic name for both existing sources; retained grievance export keeps existing formal callers compatible. */
export const scheduleCaseDeadlineReminders = scheduleGrievanceDeadlineReminders;
