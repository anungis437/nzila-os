/**
 * Authority store — steward appointment.
 *
 * A steward appointment is a governed subject, not a table write. It is proposed, decided through the kernel's own
 * `governance:approve` on an approval request bound to the exact appointment row, and only then made effective:
 *
 *   propose  → a `pending_approval` steward_assignments row plus an approval request (subject `steward_appointment`).
 *              Proposing confers nothing: the directory shows members active rows only, and no case authority is
 *              derived from an assignment row.
 *   decide   → each vote is `recordApprovalDecision` (named approver, or a live executive-office mandate carrying
 *              `approve`; one person one vote; recusal, adverse party and self-approval refused by the kernel).
 *   activate → the row becomes `active` only when the request bound to it is satisfied by at least one approving
 *              authority line that is still an active member and is neither the appointee nor the proposer.
 *   end      → the appointee may surrender; anyone else needs a live executive-office mandate with `approve`.
 *
 * A role title alone never decides any step. Every step writes its audit record through the caller's transaction, so
 * the mutation and its audit commit or roll back together.
 */
import { randomUUID } from 'node:crypto'
import { assessMandate, hasCapacity } from '../common'
import type { Capacity } from '../ontology'
import type { EnforcementDeps } from './enforce'
import { auditAuthorityMutation } from './audit'
import { AuthorityStoreError, bindSessionActor, type SqlExecutor } from './executor'
import { loadAuthorityFacts, loadIssuanceApproval } from './facts'
import { openApprovalRequest, requirePrincipals, requireUuids } from './mutations'

type Row = Record<string, unknown>

/** The audit sink of the caller's transaction (persistAtomicAudit bound to the same transaction). */
export type AppointmentAudit = (entry: {
  organizationId: string
  userId: string
  action: string
  resourceType: string
  resourceId: string
  details: Record<string, unknown>
}) => Promise<void>

export const STEWARD_APPOINTMENT_SUBJECT = 'steward_appointment'
export const STEWARD_TYPES = ['chief_steward', 'steward', 'alternate_steward'] as const
export type StewardType = (typeof STEWARD_TYPES)[number]

/** The capacities that make a member eligible to be appointed. Eligibility only: the approval is the authority. */
export const STEWARD_HOLDER_CAPACITIES: readonly Capacity[] = ['steward', 'chief_steward']

/** No appointment is open-ended: every term ends, and none runs longer than this. */
export const MAX_STEWARD_TERM_DAYS = 1095

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DAY_MS = 86_400_000

function parseDate(value: string, field: string): Date {
  if (!DATE.test(value)) throw new AuthorityStoreError('PRECONDITION', `${field} must be a calendar date (YYYY-MM-DD)`)
  const d = new Date(`${value}T00:00:00Z`)
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new AuthorityStoreError('PRECONDITION', `${field} is not a valid date`)
  }
  return d
}

async function activeMember(exec: SqlExecutor, deps: EnforcementDeps, org: string, user: string) {
  const rows = (await deps.memberships(exec, org, [user])).filter((m) => m.userId === user && m.organizationId === org)
  return rows.length === 1 && rows[0].status === 'active' ? rows[0] : null
}

export interface ProposeStewardAppointmentInput {
  organizationId: string
  proposerUserId: string
  stewardUserId: string
  stewardType: StewardType
  unitId?: string | null
  worksiteId?: string | null
  department?: string | null
  area?: string | null
  startDate: string
  endDate: string
  isInterim?: boolean
  /** Named approvers. When empty, only holders of a live executive-office mandate with `approve` may decide. */
  namedApproverIds?: readonly string[]
}

export async function proposeStewardAppointment(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: ProposeStewardAppointmentInput,
  audit: AppointmentAudit,
): Promise<{ assignmentId: string; approvalRequestId: string }> {
  requireUuids(i.organizationId, i.unitId, i.worksiteId)
  requirePrincipals(i.proposerUserId, i.stewardUserId, ...(i.namedApproverIds ?? []))
  await bindSessionActor(exec, i.proposerUserId, 'proposer')
  if (!STEWARD_TYPES.includes(i.stewardType)) throw new AuthorityStoreError('PRECONDITION', 'unknown steward type')
  const start = parseDate(i.startDate, 'startDate')
  const end = parseDate(i.endDate, 'endDate')
  if (end.getTime() <= start.getTime()) throw new AuthorityStoreError('PRECONDITION', 'endDate must follow startDate')
  if (end.getTime() - start.getTime() > MAX_STEWARD_TERM_DAYS * DAY_MS) {
    throw new AuthorityStoreError('PRECONDITION', `EXCEEDS_RULE_CEILING: a steward term cannot exceed ${MAX_STEWARD_TERM_DAYS} days`)
  }
  const named = [...new Set(i.namedApproverIds ?? [])]
  if (named.includes(i.stewardUserId) || named.includes(i.proposerUserId)) {
    throw new AuthorityStoreError('DENIED', 'SELF_APPROVAL: the appointee or the proposer cannot be a named approver')
  }
  if (!(await activeMember(exec, deps, i.organizationId, i.proposerUserId))) {
    throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the proposer is not an active member of this organization')
  }
  const holder = await activeMember(exec, deps, i.organizationId, i.stewardUserId)
  if (!holder) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the appointee is not an active member of this organization')
  if (!hasCapacity(holder, STEWARD_HOLDER_CAPACITIES)) {
    throw new AuthorityStoreError('DENIED', 'CAPACITY_NOT_ELIGIBLE: the appointee is not eligible to hold a steward appointment')
  }
  for (const approver of named) {
    if (!(await activeMember(exec, deps, i.organizationId, approver))) {
      throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: a named approver is not an active member of this organization')
    }
  }
  const open = await exec.query(
    `SELECT 1 FROM public.steward_assignments
      WHERE organization_id = $1 AND steward_id = $2 AND status = 'pending_approval' AND unit_id IS NOT DISTINCT FROM $3::uuid`,
    [i.organizationId, i.stewardUserId, i.unitId ?? null],
  )
  if (open.rows.length > 0) throw new AuthorityStoreError('PRECONDITION', 'this member already has a pending appointment for this unit')

  const assignmentId = randomUUID()
  await exec.query(
    `INSERT INTO public.steward_assignments
       (id, organization_id, steward_id, steward_type, status, unit_id, worksite_id, department, area, start_date, end_date,
        is_interim, created_by, updated_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,'pending_approval',$5,$6,$7,$8,$9::date,$10::date,$11,$12,$12,now(),now())`,
    [
      assignmentId, i.organizationId, i.stewardUserId, i.stewardType, i.unitId ?? null, i.worksiteId ?? null,
      i.department ?? null, i.area ?? null, i.startDate, i.endDate, i.isInterim ?? false, i.proposerUserId,
    ],
  )
  const approvalRequestId = await openApprovalRequest(exec, {
    organizationId: i.organizationId,
    subjectType: STEWARD_APPOINTMENT_SUBJECT,
    subjectId: assignmentId,
    proposedBy: i.proposerUserId,
    subjectAuthorId: i.stewardUserId,
    requiredApprovals: 1,
    riskClass: 'medium',
    namedApproverIds: named,
  })
  await audit({
    organizationId: i.organizationId,
    userId: i.proposerUserId,
    action: 'stewards.appointment.propose',
    resourceType: 'steward_assignments',
    resourceId: assignmentId,
    details: { stewardUserId: i.stewardUserId, stewardType: i.stewardType, unitId: i.unitId ?? null, startDate: i.startDate, endDate: i.endDate, approvalRequestId },
  })
  return { assignmentId, approvalRequestId }
}

async function loadAssignmentForUpdate(exec: SqlExecutor, organizationId: string, assignmentId: string): Promise<Row> {
  const row = (
    await exec.query<Row>(
      `SELECT id::text AS id, steward_id, status, created_by, end_date::text AS end_date FROM public.steward_assignments
        WHERE organization_id = $1 AND id = $2 FOR UPDATE`,
      [organizationId, assignmentId],
    )
  ).rows[0]
  if (!row) throw new AuthorityStoreError('NOT_FOUND', 'steward appointment not found in this organization')
  return row
}

export async function activateStewardAppointment(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; actorUserId: string; assignmentId: string },
  audit: AppointmentAudit,
): Promise<{ assignmentId: string; approvalRequestId: string; approvers: string[] }> {
  requireUuids(i.organizationId, i.assignmentId)
  requirePrincipals(i.actorUserId)
  await bindSessionActor(exec, i.actorUserId, 'activator')
  if (!(await activeMember(exec, deps, i.organizationId, i.actorUserId))) {
    throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the activator is not an active member of this organization')
  }
  const row = await loadAssignmentForUpdate(exec, i.organizationId, i.assignmentId)
  if (row.status !== 'pending_approval') throw new AuthorityStoreError('ALREADY_TERMINAL', `the appointment is ${String(row.status)}, not pending approval`)
  const steward = String(row.steward_id)
  const requests = (
    await exec.query<Row>(
      `SELECT id::text AS id, proposed_by FROM public.ue_authority_approval_requests
        WHERE organization_id = $1 AND subject_type = $2 AND subject_id = $3`,
      [i.organizationId, STEWARD_APPOINTMENT_SUBJECT, i.assignmentId],
    )
  ).rows
  if (requests.length !== 1) throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: no single approval request is bound to this appointment')
  const requestId = String(requests[0].id)
  const proposer = String(requests[0].proposed_by)
  const approval = await loadIssuanceApproval(exec, i.organizationId, requestId)
  if (!approval || approval.status !== 'satisfied' || approval.subjectType !== STEWARD_APPOINTMENT_SUBJECT || approval.subjectId !== i.assignmentId) {
    throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: the approval bound to this appointment is not satisfied')
  }
  // A vote outlives the voter's membership; only approvers who are still active members, and independent of the
  // appointee and the proposer, count.
  const approvers: string[] = []
  for (const line of new Set(approval.approvingLines)) {
    if (line === steward || line === proposer) continue
    if (await activeMember(exec, deps, i.organizationId, line)) approvers.push(line)
  }
  if (approvers.length < 1) throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: no independent approver remains an active member')
  const holder = await activeMember(exec, deps, i.organizationId, steward)
  if (!holder || !hasCapacity(holder, STEWARD_HOLDER_CAPACITIES)) {
    throw new AuthorityStoreError('DENIED', 'CAPACITY_NOT_ELIGIBLE: the appointee is no longer an eligible active member')
  }
  const updated = await exec.query(
    `UPDATE public.steward_assignments SET status = 'active', appointed_by = $3, updated_by = $4, updated_at = now()
      WHERE organization_id = $1 AND id = $2 AND status = 'pending_approval' RETURNING id`,
    [i.organizationId, i.assignmentId, `approval_request:${requestId}`, i.actorUserId],
  )
  if (updated.rows.length !== 1) throw new AuthorityStoreError('ALREADY_TERMINAL', 'the appointment is no longer pending approval')
  await audit({
    organizationId: i.organizationId,
    userId: i.actorUserId,
    action: 'stewards.appointment.activate',
    resourceType: 'steward_assignments',
    resourceId: i.assignmentId,
    details: { stewardUserId: steward, approvalRequestId: requestId, approvers },
  })
  return { assignmentId: i.assignmentId, approvalRequestId: requestId, approvers }
}

export async function endStewardAppointment(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; actorUserId: string; assignmentId: string; reason: string },
  audit: AppointmentAudit,
): Promise<{ assignmentId: string; status: 'ended' | 'withdrawn'; authority: 'surrender' | 'office_mandate'; mandateId: string | null }> {
  requireUuids(i.organizationId, i.assignmentId)
  requirePrincipals(i.actorUserId)
  await bindSessionActor(exec, i.actorUserId, 'actor')
  if (typeof i.reason !== 'string' || i.reason.trim().length < 3) throw new AuthorityStoreError('PRECONDITION', 'a reason is required')
  const row = await loadAssignmentForUpdate(exec, i.organizationId, i.assignmentId)
  if (row.status !== 'active' && row.status !== 'pending_approval') {
    throw new AuthorityStoreError('ALREADY_TERMINAL', `the appointment is already ${String(row.status)}`)
  }
  let authority: 'surrender' | 'office_mandate' = 'surrender'
  let mandateId: string | null = null
  if (String(row.steward_id) !== i.actorUserId) {
    const now = (deps.now ?? (() => new Date()))()
    const facts = await loadAuthorityFacts(exec, deps.memberships, { organizationId: i.organizationId, principalUserId: i.actorUserId, authenticated: true, now })
    const me = facts.memberships.filter((m) => m.userId === i.actorUserId && m.organizationId === i.organizationId)
    if (me.length !== 1 || me[0].status !== 'active') throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the actor is not an active member of this organization')
    const office = facts.mandates.find(
      (m) => m.principalUserId === i.actorUserId && m.kind === 'executive_office' && m.powers.includes('approve') && assessMandate(m, i.organizationId, now).effective,
    )
    if (!office) throw new AuthorityStoreError('DENIED', 'NO_SOURCE_OF_AUTHORITY: ending another member’s appointment needs a live executive-office mandate with approve')
    authority = 'office_mandate'
    mandateId = office.id
  }
  const status = row.status === 'active' ? 'ended' : 'withdrawn'
  await exec.query(
    `UPDATE public.steward_assignments
        SET status = $3, end_date = CASE WHEN $3 = 'ended' THEN LEAST(COALESCE(end_date, current_date), current_date) ELSE end_date END,
            completed_at = now(), updated_by = $4, updated_at = now()
      WHERE organization_id = $1 AND id = $2`,
    [i.organizationId, i.assignmentId, status, i.actorUserId],
  )
  if (status === 'withdrawn') {
    await exec.query(
      `UPDATE public.ue_authority_approval_requests SET status = 'withdrawn', decided_at = now()
        WHERE organization_id = $1 AND subject_type = $2 AND subject_id = $3 AND status = 'open'`,
      [i.organizationId, STEWARD_APPOINTMENT_SUBJECT, i.assignmentId],
    )
    await auditAuthorityMutation(exec, {
      organizationId: i.organizationId, action: 'approval.withdraw', resourceType: 'ue_authority_approval_requests', resourceId: i.assignmentId,
      details: { subjectType: STEWARD_APPOINTMENT_SUBJECT, actor: i.actorUserId },
    })
  }
  await audit({
    organizationId: i.organizationId,
    userId: i.actorUserId,
    action: status === 'ended' ? 'stewards.appointment.end' : 'stewards.appointment.withdraw',
    resourceType: 'steward_assignments',
    resourceId: i.assignmentId,
    details: { stewardUserId: String(row.steward_id), authority, mandateId, reason: i.reason },
  })
  return { assignmentId: i.assignmentId, status, authority, mandateId }
}
