/**
 * Deadline Overdue Detector Cron — Wave 1 Phase A
 *
 * Scans `grievance_deadlines` for rows whose due_date has passed and whose
 * status is not completed/cancelled. For each such deadline, schedules an
 * `overdue` reminder (offset = 0) if one is not already pending/sent.
 *
 * Capability: UE-DEADLINE-OVERDUE (state: PARTIALLY_IMPLEMENTED).
 */
import { randomUUID } from 'node:crypto'
import { NextResponse } from 'next/server'
import { sql } from 'drizzle-orm'
import { withApi } from '@/lib/api/framework'
import { withSystemContext } from '@/lib/db/with-rls-context'
import { organizationTimeZone, scheduleGrievanceDeadlineReminders, writeDeadlineAuditEvent } from '@/lib/deadline-engine'
import { createLogger } from '@nzila/os-core/telemetry'

const logger = createLogger('union-eyes.cron.deadline-overdue')

export const dynamic = 'force-dynamic'
export const maxDuration = 60

interface OverdueRow {
  id: string
  source_table: 'claim_deadlines' | 'grievance_deadlines'
  grievance_id: string
  organization_id: string
  due_date: string
  org_settings: Record<string, unknown> | null
  org_province_territory: string | null
  org_address: { province?: string | null } | null
}

export const POST = withApi(
  {
    auth: { cron: true },
    openapi: {
      tags: ['Cron'],
      summary: 'Detect overdue deadlines and enqueue overdue reminders',
    },
  },
  async () => {
    const runId = randomUUID()
    const startedAt = new Date()

    // Find deadlines that are past due and don't yet have an overdue
    // reminder in flight (pending or sent within the last 24h).
    const overdueRows = (await withSystemContext((tx) =>
      tx.execute(sql`
      WITH sources AS (
        SELECT gd.id, 'grievance_deadlines'::text AS source_table, gd.grievance_id AS grievance_id, g.organization_id, gd.due_date, gd.deadline_type, 'grievance'::text AS case_kind
        FROM grievance_deadlines gd JOIN grievances g ON g.id=gd.grievance_id
        WHERE gd.due_date<now() AND gd.status NOT IN('completed','cancelled','met','waived','superseded') AND gd.superseded_at IS NULL
        UNION ALL
        SELECT cd.id, 'claim_deadlines'::text, cd.claim_id, cd.organization_id, cd.due_date, cd.deadline_type, 'claim'::text
        FROM claim_deadlines cd JOIN claims c ON c.claim_id=cd.claim_id AND c.organization_id=cd.organization_id
        WHERE cd.due_date<now() AND cd.status NOT IN('completed','cancelled','met','waived','superseded') AND cd.superseded_at IS NULL
          AND cd.confirmation_status IN('SYSTEM_CALCULATED','HUMAN_CONFIRMED','OVERRIDDEN')
          -- Conservative archival suppression only; the bounded source capability verifies the exact governed phase before admission.
          AND coalesce(c.metadata->>'escalatedGrievanceId','')='' AND coalesce(c.metadata->>'escalationKernelIdentity','')=''
      )
      SELECT s.id,s.source_table,s.grievance_id,s.organization_id,s.due_date,
        o.settings AS org_settings,o.province_territory AS org_province_territory,o.address AS org_address
      FROM sources s LEFT JOIN organizations o ON o.id=s.organization_id
      WHERE NOT EXISTS(SELECT 1 FROM deadline_reminders r WHERE r.organization_id=s.organization_id AND r.source_table=s.source_table AND r.source_deadline_id=s.id
        AND r.reminder_kind='overdue' AND (r.status IN('pending','claimed') OR (r.status='sent' AND r.sent_at>now()-interval '24 hours') OR (r.status IN('failed','dead_letter') AND (coalesce(r.delivery_intent->>'dueAt','')='' OR r.delivery_intent->>'dueAt'=to_char(s.due_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))))
      ORDER BY s.due_date,s.source_table,s.id LIMIT 200
    `),
    )) as unknown as OverdueRow[]

    let scheduled = 0
    let failed = 0
    const errors: Array<{ deadlineId: string; error: string }> = []

    for (const row of overdueRows) {
      try {
        // Queue write and audit event share one SYSTEM transaction (scheduled-job work state only).
        const result = await withSystemContext(async (tx) => {
          const scheduledReminders = await scheduleGrievanceDeadlineReminders({
            sourceDeadlineId: row.id,
            grievanceId: row.grievance_id,
            sourceTable: row.source_table,
            organizationId: row.organization_id,
            dueDate: new Date(row.due_date),
            reminderOffsetsInDays: [0],
            reminderKind: 'overdue',
            // Recorded on the reminder row: the zone the organization keeps its deadline days in.
            timezone: organizationTimeZone({
              settings: row.org_settings,
              provinceTerritory: row.org_province_territory,
              address: row.org_address,
            }).timeZone,
            actor: { type: 'system', id: 'cron:deadline-overdue' },
            correlationId: runId,
          }, tx)

          await writeDeadlineAuditEvent(
            {
              organizationId: row.organization_id,
              sourceTable: row.source_table,
              sourceDeadlineId: row.id,
              eventType: 'overdue.detected',
              actorType: 'system',
              actorId: 'cron:deadline-overdue',
              correlationId: runId,
              metadata: {
                scheduled_count: scheduledReminders.scheduled.length,
                due_date: row.due_date,
              },
            },
            tx,
          )
          return scheduledReminders
        })
        scheduled += result.scheduled.length
      } catch (error) {
        failed++
        const message = error instanceof Error ? error.message : String(error)
        errors.push({ deadlineId: row.id, error: message })
        logger.error('deadline-overdue: failed to schedule overdue reminder', {
          runId,
          deadlineId: row.id,
          error: message,
        })
      }
    }

    const finishedAt = new Date()
    const payload = {
      runId,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      overdueCount: overdueRows.length,
      remindersScheduled: scheduled,
      failed,
      errors: errors.slice(0, 25),
    }

    logger.info('deadline-overdue: run finished', payload)
    return NextResponse.json(payload)
  },
)
