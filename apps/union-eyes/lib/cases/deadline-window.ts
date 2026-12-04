/**
 * The organization's pending claim deadlines in a time window, limited to the cases the caller may read.
 *
 * claim_deadlines has no owner column: a deadline belongs to a case, so the canonical kernel decides it on that case
 * (case:read), and a member-visible decision exposes only the member-visible deadline type, exactly as the per-case
 * reader does (lib/cases/case-deadlines.ts). Role and organization membership are eligibility only.
 */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { decideCase } from '@/lib/authority/store/route-adapter'
import { MEMBER_VISIBLE_DEADLINE_TYPE } from './case-deadline-contract'

export type DeadlineWindow = 'upcoming' | 'overdue'

export interface DeadlineWindowRow {
  id: string
  claimId: string
  deadlineName: string
  deadlineType: string
  dueDate: string
  priority: string | null
  status: string
}

/** Rows read before authority filtering; a caller whose readable deadlines lie beyond this many is told the list is truncated. */
export const DEADLINE_WINDOW_SCAN_LIMIT = 2000

export async function listAuthorizedDeadlineWindow(
  tx: RLSTx,
  actor: { organizationId: string; userId: string },
  window: DeadlineWindow,
  page: { page: number; limit: number; offset: number },
) {
  const condition = window === 'upcoming'
    ? sql`due_date >= now() AND due_date < now() + interval '30 days'`
    : sql`due_date < now()`
  const scanned = (await tx.execute(sql`SELECT id::text, claim_id::text AS "claimId", deadline_name AS "deadlineName",
      deadline_type AS "deadlineType", due_date AS "dueDate", priority, status
    FROM claim_deadlines
    WHERE organization_id=${actor.organizationId}::uuid AND status='pending' AND ${condition}
    ORDER BY due_date ASC, id ASC LIMIT ${DEADLINE_WINDOW_SCAN_LIMIT + 1}`)) as unknown as Array<Omit<DeadlineWindowRow, 'dueDate'> & { dueDate: Date | string }>

  const decisions = new Map<string, 'all' | 'member_visible' | 'none'>()
  for (const claimId of [...new Set(scanned.slice(0, DEADLINE_WINDOW_SCAN_LIMIT).map((row) => row.claimId))].sort()) {
    const decision = await decideCase(tx, { ...actor, caseId: claimId, action: 'case:read' })
    decisions.set(claimId, decision.effect !== 'allow' ? 'none' : decision.scope?.visibility === 'member_visible' ? 'member_visible' : 'all')
  }
  const readable = scanned.slice(0, DEADLINE_WINDOW_SCAN_LIMIT).filter((row) => {
    const scope = decisions.get(row.claimId)
    return scope === 'all' || (scope === 'member_visible' && row.deadlineType === MEMBER_VISIBLE_DEADLINE_TYPE)
  }).map((row): DeadlineWindowRow => ({ ...row, dueDate: new Date(row.dueDate).toISOString() }))

  return {
    data: readable.slice(page.offset, page.offset + page.limit),
    pagination: { page: page.page, limit: page.limit, total: readable.length, totalPages: Math.ceil(readable.length / page.limit) },
    truncated: scanned.length > DEADLINE_WINDOW_SCAN_LIMIT,
  }
}
