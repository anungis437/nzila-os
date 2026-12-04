import { loadProcedureParentIn, type ProcedureDeadlineTable } from '@/lib/procedural-rules/case-source';
import { and, eq, sql } from 'drizzle-orm';
import { grievanceDeadlines } from '@/db/schema/domains/claims/workflows';
import { grievances } from '@/db/schema/domains/claims/grievances';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { MEMBER_VISIBLE_DEADLINE_TYPE } from '@/lib/cases/case-deadline-contract';
import { ApiError } from '@/lib/api/errors';
import { decideCase } from '@/lib/authority/store/route-adapter';
import { requireCaseFilingCapacity, requireKernelCaseAction } from '@/lib/cases/case-authorization';
import { scheduleGrievanceDeadlineReminders } from '@/lib/deadline-engine/reminder-scheduler';
import { lockReminderPlanAuditIn } from '@/lib/deadline-engine/reminder-recovery';
import { isTerminalDeadlineStatus } from '@/lib/deadline-engine/deadline-semantics';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';

import { deadlineInOrganization as inOrganization } from '@/lib/deadline-engine/deadline-scope';
import { endOfDayInZone } from '@/lib/deadline-engine/deadline-day';
import { loadOrganizationTimeZone } from '@/lib/deadline-engine/organization-time-zone';

export type DeadlineConfirmationStatus =
  | 'LEGACY_RECORDED'
  | 'SYSTEM_CALCULATED'
  | 'HUMAN_CONFIRMED'
  | 'OVERRIDDEN'
  | 'SUPERSEDED';

type DeadlineActor = { organizationId: string; deadlineId: string; actorId: string; sourceTable?: ProcedureDeadlineTable };

/** The older confirmation URL shares the case-specific authority boundary with manual management. */
export async function authorizeDeadlineConfirmation(tx: RLSTx, params: DeadlineActor, allowTerminal = false) {
  // Discover the parent without locking the child. Manual deadline management and formal
  // reassignment lock the owning grievance first; taking the child first would invert that order.
  const [reference] = await tx.select({ grievanceId: grievanceDeadlines.grievanceId })
    .from(grievanceDeadlines)
    .where(and(eq(grievanceDeadlines.id, params.deadlineId), inOrganization(params.organizationId)))
    .limit(1);
  if (!reference) return null;
  if ((await decideCase(tx, { userId: params.actorId, organizationId: params.organizationId, caseId: reference.grievanceId, action: 'case:read' })).effect !== 'allow') return null;
  await loadProcedureParentIn(tx, params.organizationId, reference.grievanceId, 'grievance', true);
  const [parent] = await tx.select({ id: grievances.id })
    .from(grievances)
    .where(and(eq(grievances.id, reference.grievanceId), eq(grievances.organizationId, params.organizationId)))
    .limit(1).for('update');
  if (!parent) return null;
  // The parent lock may have waited for reassignment. Re-read both the owning link and source
  // state under its own lock, then decide authority afresh; the discovery read grants nothing.
  const [current] = await tx.select({ grievanceId: grievanceDeadlines.grievanceId, status: grievanceDeadlines.status, deadlineType: grievanceDeadlines.deadlineType })
    .from(grievanceDeadlines)
    .where(and(eq(grievanceDeadlines.id, params.deadlineId), eq(grievanceDeadlines.grievanceId, parent.id), inOrganization(params.organizationId)))
    .limit(1).for('update');
  if (!current) return null;
  const actor = { organizationId: params.organizationId, userId: params.actorId };
  if ((await decideCase(tx, { ...actor, caseId: current.grievanceId, action: 'case:read' })).effect !== 'allow') return null;
  await requireCaseFilingCapacity(tx, actor, 'handler');
  await requireKernelCaseAction(tx, actor, current.grievanceId, 'case:read_internal');
  await requireKernelCaseAction(tx, actor, current.grievanceId, 'case:draft_action');
  if (current.deadlineType === MEMBER_VISIBLE_DEADLINE_TYPE && (await decideCase(tx, { ...actor, caseId: current.grievanceId, action: 'case:disclose_to_member' })).effect !== 'allow') throw ApiError.forbidden('Member disclosure authority required');
  if (!allowTerminal && (isTerminalDeadlineStatus(current.status) || ['met', 'waived', 'superseded'].includes(current.status))) throw ApiError.conflict('Deadline is already terminal');
  return current;
}

async function withManagedDeadline<T>(params: DeadlineActor, operation: (tx: RLSTx) => Promise<T>, allowTerminal = false): Promise<T | null> {
  return withRLSContext({ organizationId: params.organizationId }, async (tx) => {
    if (!(await authorizeDeadlineConfirmation(tx, params, allowTerminal))) return null;
    return operation(tx);
  });
}

async function retireDeadlineReminders(tx: RLSTx, params: DeadlineActor, reason: string) {
  await lockReminderPlanAuditIn(tx, params.organizationId);
  await tx.execute(sql`UPDATE deadline_reminders SET status='cancelled', cancelled_reason=${reason}, lease_owner=NULL, lease_expires_at=NULL
    WHERE organization_id=${params.organizationId}::uuid AND source_table=${params.sourceTable ?? 'grievance_deadlines'}
      AND source_deadline_id=${params.deadlineId}::uuid AND status IN ('pending','claimed')`);
}

export async function confirmDeadline(params: {
  organizationId: string;
  deadlineId: string;
  actorId: string;
  sourceTable?: ProcedureDeadlineTable;
}) {
  if (params.sourceTable === 'claim_deadlines') return mutatePrimaryDeadline(params, { action: 'confirm' });
  const now = new Date();
  // Each change commits together with its audit record.
  return withManagedDeadline(params, async (tx) => {
    const [updated] = await tx
      .update(grievanceDeadlines)
      .set({
        confirmationStatus: 'HUMAN_CONFIRMED',
        confirmedAt: now,
        confirmedBy: params.actorId,
        updatedAt: now,
      })
      .where(and(eq(grievanceDeadlines.id, params.deadlineId), inOrganization(params.organizationId)))
      .returning();

    if (updated) {
      await auditDeadlineConfirmation(tx, 'deadline.confirmed', params, {
        deadlineId: updated.id,
        calculatedDueDate: updated.calculatedDueDate?.toISOString(),
        dueDate: updated.dueDate.toISOString(),
      });
    }

    return updated ?? null;
  });
}

/**
 * `overrideDueDate` is either an instant (a datetime somebody entered, kept as given) or a calendar day ("2026-03-04"), which
 * falls due at 23:59 that day in the organization's zone (lib/deadline-engine/deadline-day.ts).
 */
export async function overrideDeadline(params: {
  organizationId: string;
  deadlineId: string;
  actorId: string;
  sourceTable?: ProcedureDeadlineTable;
  overrideDueDate: Date | string;
  overrideReason: string;
}) {
  if (params.sourceTable === 'claim_deadlines') return mutatePrimaryDeadline(params, { action: 'override', due: params.overrideDueDate, reason: params.overrideReason });
  const now = new Date();
  return withManagedDeadline(params, async (tx) => {
    const overrideDueDate = typeof params.overrideDueDate === 'string'
      ? endOfDayInZone(params.overrideDueDate, (await loadOrganizationTimeZone(params.organizationId)).timeZone)
      : params.overrideDueDate;
    const [current] = await tx
      .select({
        id: grievanceDeadlines.id,
        dueDate: grievanceDeadlines.dueDate,
        calculatedDueDate: grievanceDeadlines.calculatedDueDate,
      })
      .from(grievanceDeadlines)
      .where(and(eq(grievanceDeadlines.id, params.deadlineId), inOrganization(params.organizationId)))
      .limit(1);
    if (!current) return null;

    const [updated] = await tx
      .update(grievanceDeadlines)
      .set({
        confirmationStatus: 'OVERRIDDEN',
        confirmedAt: now,
        confirmedBy: params.actorId,
        calculatedDueDate: current.calculatedDueDate,
        overrideDueDate,
        overrideReason: params.overrideReason,
        overrideAt: now,
        overrideBy: params.actorId,
        dueDate: overrideDueDate,
        updatedAt: now,
      })
      .where(and(eq(grievanceDeadlines.id, params.deadlineId), inOrganization(params.organizationId)))
      .returning();

    if (updated) {
      await retireDeadlineReminders(tx, params, 'deadline_override');
      await scheduleGrievanceDeadlineReminders({ sourceDeadlineId: updated.id, grievanceId: updated.grievanceId, sourceTable:'grievance_deadlines',organizationId:params.organizationId,dueDate: updated.dueDate, reminderOffsetsInDays: updated.reminderDays?.length ? updated.reminderDays : [7, 3, 1], actor: { type: 'user', id: params.actorId } }, tx);
      await auditDeadlineConfirmation(tx, 'deadline.overridden', params, {
        deadlineId: updated.id,
        priorDueDate: current.dueDate.toISOString(),
        calculatedDueDate: updated.calculatedDueDate?.toISOString()??null,
        overrideDueDate: overrideDueDate.toISOString(),
        overrideReason: params.overrideReason,
      });
    }

    return updated ?? null;
  });
}

export async function supersedeDeadline(params: {
  organizationId: string;
  deadlineId: string;
  actorId: string;
  sourceTable?: ProcedureDeadlineTable;
}) {
  if (params.sourceTable === 'claim_deadlines') return mutatePrimaryDeadline(params, { action: 'supersede' });
  const now = new Date();
  return withManagedDeadline(params, async (tx) => {
    const [updated] = await tx
      .update(grievanceDeadlines)
      .set({
        confirmationStatus: 'SUPERSEDED',
        supersededAt: now,
        supersededBy: params.actorId,
        // I2 (deadline-semantics): a superseded deadline is terminal for every reader. A completed deadline keeps its
        // completion fact; anything else becomes cancelled.
        status: sql`case when ${grievanceDeadlines.status} = 'completed' then 'completed' else 'cancelled' end`,
        updatedAt: now,
      })
      .where(and(eq(grievanceDeadlines.id, params.deadlineId), inOrganization(params.organizationId)))
      .returning();

    if (updated) {
      await retireDeadlineReminders(tx, params, 'deadline_superseded');
      await auditDeadlineConfirmation(tx, 'deadline.superseded', params, {
        deadlineId: updated.id,
        calculatedDueDate: updated.calculatedDueDate?.toISOString(),
        dueDate: updated.dueDate.toISOString(),
      });
    }

    return updated ?? null;
  }, true);
}

async function auditDeadlineConfirmation(
  tx: RLSTx,
  action: string,
  params: { organizationId: string; actorId: string },
  details: Record<string, unknown>,
) {
  return persistAtomicAudit(tx, {
    userId: params.actorId,
    organizationId: params.organizationId,
    resourceType: 'grievance_deadlines',
    resourceId: String(details.deadlineId ?? ''),
    action,
    details,
  });
}

/** Primary source branch of the SAME confirmation workflow. The namespace fixes the source; UUID collisions across
 * the two existing deadline stores never select a different table or a claims internal row id. */
async function mutatePrimaryDeadline(params: DeadlineActor, command: { action: 'confirm' | 'supersede' } | { action: 'override'; due: Date | string; reason: string }) {
  return withRLSContext({ organizationId: params.organizationId }, async tx => {
    type PrimaryRow = { id: string; claim_id: string; status: string; deadline_type: string; due_date: Date | string; calculated_due_date: Date | string | null; reminder_days: number[] | null };
    const [reference] = await tx.execute(sql`SELECT claim_id::text FROM claim_deadlines WHERE id=${params.deadlineId}::uuid AND organization_id=${params.organizationId}::uuid`) as unknown as Array<{ claim_id: string }>;
    if (!reference) return null;
    if ((await decideCase(tx, { userId: params.actorId, organizationId: params.organizationId, caseId: reference.claim_id, action: 'case:read' })).effect !== 'allow') return null;
    await loadProcedureParentIn(tx, params.organizationId, reference.claim_id, 'claim', true);
    const [current] = await tx.execute(sql`SELECT id::text,claim_id::text,status,deadline_type,due_date,calculated_due_date,reminder_days FROM claim_deadlines
      WHERE id=${params.deadlineId}::uuid AND organization_id=${params.organizationId}::uuid AND claim_id=${reference.claim_id}::uuid FOR UPDATE`) as unknown as PrimaryRow[];
    if (!current) return null;
    const actor = { organizationId: params.organizationId, userId: params.actorId };
    if ((await decideCase(tx, { ...actor, caseId: current.claim_id, action: 'case:read' })).effect !== 'allow') return null;
    await requireCaseFilingCapacity(tx, actor, 'handler');
    await requireKernelCaseAction(tx, actor, current.claim_id, 'case:read_internal');
    await requireKernelCaseAction(tx, actor, current.claim_id, 'case:draft_action');
    if (current.deadline_type === MEMBER_VISIBLE_DEADLINE_TYPE) await requireKernelCaseAction(tx, actor, current.claim_id, 'case:disclose_to_member');
    if (command.action !== 'supersede' && isTerminalDeadlineStatus(current.status)) throw ApiError.conflict('Deadline is already terminal');
    const due = command.action === 'override' ? typeof command.due === 'string' ? endOfDayInZone(command.due, (await loadOrganizationTimeZone(params.organizationId)).timeZone) : command.due : new Date(current.due_date);
    const update = command.action === 'confirm'
      ? sql`confirmation_status='HUMAN_CONFIRMED',confirmed_at=now(),confirmed_by=${params.actorId}`
      : command.action === 'override'
        ? sql`confirmation_status='OVERRIDDEN',confirmed_at=now(),confirmed_by=${params.actorId},override_due_date=${due.toISOString()}::timestamptz,override_reason=${command.reason},override_at=now(),override_by=${params.actorId},due_date=${due.toISOString()}::timestamptz`
        : sql`confirmation_status='SUPERSEDED',superseded_at=now(),superseded_by=${params.actorId},status=CASE WHEN status IN('completed','met') THEN status ELSE 'waived' END`;
    const [updated] = await tx.execute(sql`UPDATE claim_deadlines SET ${update},updated_at=now()
      WHERE id=${params.deadlineId}::uuid AND organization_id=${params.organizationId}::uuid AND claim_id=${current.claim_id}::uuid
      RETURNING id::text,claim_id::text AS "claimId",confirmation_status AS "confirmationStatus",calculated_due_date AS "calculatedDueDate",due_date AS "dueDate",status`) as unknown as Array<{ id: string; claimId: string; confirmationStatus: string; dueDate: Date | string; calculatedDueDate: Date | string | null; status: string }>;
    if (!updated) return null;
    await retireDeadlineReminders(tx, params, 'deadline_'+command.action);
    if (command.action !== 'supersede') await scheduleGrievanceDeadlineReminders({ sourceDeadlineId: current.id, grievanceId: current.claim_id, sourceTable: 'claim_deadlines', organizationId: params.organizationId, dueDate: due, reminderOffsetsInDays: current.reminder_days?.length ? current.reminder_days : [7,3,1], actor: { type: 'user', id: params.actorId } }, tx);
    await persistAtomicAudit(tx, { ...actor, action: command.action === 'confirm' ? 'deadline.confirmed' : command.action === 'override' ? 'deadline.overridden' : 'deadline.superseded', resourceType: 'claim_deadlines', resourceId: current.id,
      details: { caseId: current.claim_id, priorDueDate: current.due_date, calculatedDueDate: current.calculated_due_date, dueDate: due.toISOString(), ...(command.action === 'override' ? { overrideReason: command.reason } : {}) } });
    return updated;
  });
}
