/**
 * Authority store — trusteeship (temporary authority over an organization), platform 0099.
 *
 *   propose   → a `pending` trusteeship naming the trustee, scope, source instrument, reason, effective period and the
 *               officer mandates it will suspend, plus a governance approval request bound to it. Proposing changes nothing.
 *   activate  → only inside the effective period and only when the kernel's `governance:approve` has satisfied that
 *               request through an approver who is still an active member and is neither the trustee, the proposer nor an
 *               officer whose mandate is suspended (those officers are adverse parties to the request). In ONE transaction
 *               every named mandate is suspended through the kernel's governed `changeMandate` (the activator must be
 *               eligible under the organization's active suspend rule for that mandate) and the trusteeship becomes `active`.
 *   end       → a second approval request (`trusteeship_end`), satisfied the same way, and an explicit disposition of
 *               EVERY suspended mandate: restored (resumed) or revoked, each again through `changeMandate` under the active
 *               suspend or revoke rule. Nothing is restored or ended silently; the database
 *               refuses an ending whose dispositions do not exactly cover the suspended set.
 *
 * A trusteeship past its `expires_at` confers nothing and reads as `expired`, but the mandates it suspended stay
 * suspended until it is explicitly ended. A role title alone decides no step. Every step writes its audit record through
 * the caller's transaction, and the mandate changes are audited by the kernel's own writer in the same transaction.
 */
import { randomUUID } from 'node:crypto'
import type { EnforcementDeps } from './enforce'
import { AuthorityStoreError, bindSessionActor, parsePgTextArray, type SqlExecutor } from './executor'
import { loadIssuanceApproval } from './facts'
import { changeMandate } from './lifecycle'
import { openApprovalRequest, requirePrincipals, requireUuids } from './mutations'
import type { AppointmentAudit } from './steward-appointment'

type Row = Record<string, unknown>

export const TRUSTEESHIP_SUBJECT = 'trusteeship'
export const TRUSTEESHIP_END_SUBJECT = 'trusteeship_end'
export const MAX_TRUSTEESHIP_DAYS = 730
const DAY_MS = 86_400_000

export interface TrusteeshipScope {
  /** What the trusteeship covers, as recorded for the institution. It confers no kernel power by itself. */
  powers: readonly string[]
  unitIds?: readonly string[]
}

async function activeMember(exec: SqlExecutor, deps: EnforcementDeps, org: string, user: string): Promise<boolean> {
  const rows = (await deps.memberships(exec, org, [user])).filter((m) => m.userId === user && m.organizationId === org)
  return rows.length === 1 && rows[0].status === 'active'
}

const now = (deps: EnforcementDeps) => (deps.now ?? (() => new Date()))()
const iso = (v: unknown) => (v === null || v === undefined ? null : (v instanceof Date ? v : new Date(String(v))).toISOString())
const uuids = (v: unknown): string[] => (v === null || v === undefined ? [] : parsePgTextArray(v))

export interface TrusteeshipView {
  id: string
  trusteeUserId: string
  scope: TrusteeshipScope
  sourceInstrument: string
  reason: string
  effectiveAt: string
  expiresAt: string
  suspendedMandateIds: string[]
  proposedBy: string
  approvalRequestId: string
  status: 'pending' | 'active' | 'ended'
  /** The kernel's reading now: an active trusteeship outside its period confers nothing. */
  state: 'pending' | 'in_force' | 'not_yet_effective' | 'expired' | 'ended'
  activatedBy: string | null
  activatedAt: string | null
  endedBy: string | null
  endedAt: string | null
  endReason: string | null
  restoredMandateIds: string[]
  revokedMandateIds: string[]
  /** The latest live (open or satisfied) end request of an active trusteeship, so the end can cite it. */
  endRequest?: { id: string; status: string } | null
}

function view(r: Row, at: Date): TrusteeshipView {
  const status = r.status as TrusteeshipView['status']
  const effective = new Date(String(iso(r.effective_at)))
  const expires = new Date(String(iso(r.expires_at)))
  const state: TrusteeshipView['state'] =
    status === 'pending' ? 'pending' : status === 'ended' ? 'ended'
      : at < effective ? 'not_yet_effective' : at >= expires ? 'expired' : 'in_force'
  return {
    id: String(r.id), trusteeUserId: String(r.trustee_user_id), scope: r.scope as TrusteeshipScope,
    sourceInstrument: String(r.source_instrument), reason: String(r.reason),
    effectiveAt: String(iso(r.effective_at)), expiresAt: String(iso(r.expires_at)),
    suspendedMandateIds: uuids(r.suspended_mandate_ids), proposedBy: String(r.proposed_by),
    approvalRequestId: String(r.approval_request_id), status, state,
    activatedBy: (r.activated_by as string | null) ?? null, activatedAt: iso(r.activated_at),
    endedBy: (r.ended_by as string | null) ?? null, endedAt: iso(r.ended_at), endReason: (r.end_reason as string | null) ?? null,
    restoredMandateIds: uuids(r.restored_mandate_ids), revokedMandateIds: uuids(r.revoked_mandate_ids),
  }
}

export async function listTrusteeships(exec: SqlExecutor, deps: EnforcementDeps, i: { organizationId: string; userId: string }): Promise<TrusteeshipView[]> {
  requireUuids(i.organizationId)
  requirePrincipals(i.userId)
  await bindSessionActor(exec, i.userId, 'reader')
  if (!(await activeMember(exec, deps, i.organizationId, i.userId))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER')
  const rows = (await exec.query<Row>(`SELECT * FROM public.ue_governance_trusteeships WHERE organization_id = $1 ORDER BY proposed_at DESC LIMIT 100`, [i.organizationId])).rows
  const at = now(deps)
  const ends = new Map(
    (await exec.query<Row>(
      `SELECT DISTINCT ON (subject_id) subject_id::text AS subject_id, id::text AS id, status FROM public.ue_authority_approval_requests
        WHERE organization_id = $1 AND subject_type = $2 AND status IN ('open','satisfied') ORDER BY subject_id, created_at DESC, id`,
      [i.organizationId, TRUSTEESHIP_END_SUBJECT],
    )).rows.map((r) => [String(r.subject_id), { id: String(r.id), status: String(r.status) }]),
  )
  return rows.map((r) => {
    const t = view(r, at)
    return { ...t, endRequest: t.status === 'active' ? (ends.get(t.id) ?? null) : null }
  })
}

async function loadForUpdate(exec: SqlExecutor, org: string, id: string): Promise<Row> {
  const row = (await exec.query<Row>(`SELECT * FROM public.ue_governance_trusteeships WHERE organization_id = $1 AND id = $2 FOR UPDATE`, [org, id])).rows[0]
  if (!row) throw new AuthorityStoreError('NOT_FOUND', 'trusteeship not found in this organization')
  return row
}

/** Approving lines of a satisfied request bound to this subject that are still active members and independent of `excluded`. */
async function independentApprovers(
  exec: SqlExecutor, deps: EnforcementDeps, org: string, requestId: string | null, subjectType: string, subjectId: string, excluded: readonly string[],
): Promise<string[]> {
  if (!requestId) return []
  const approval = await loadIssuanceApproval(exec, org, requestId)
  if (!approval || approval.status !== 'satisfied' || approval.subjectType !== subjectType || approval.subjectId !== subjectId) return []
  const out: string[] = []
  for (const line of new Set(approval.approvingLines)) {
    if (!excluded.includes(line) && (await activeMember(exec, deps, org, line))) out.push(line)
  }
  return out.sort()
}

export interface ProposeTrusteeshipInput {
  organizationId: string
  proposerUserId: string
  trusteeUserId: string
  scope: TrusteeshipScope
  sourceInstrument: string
  reason: string
  effectiveAt: Date
  expiresAt: Date
  suspendMandateIds: readonly string[]
  namedApproverIds?: readonly string[]
}

export async function proposeTrusteeship(exec: SqlExecutor, deps: EnforcementDeps, i: ProposeTrusteeshipInput, audit: AppointmentAudit) {
  requireUuids(i.organizationId, ...i.suspendMandateIds)
  requirePrincipals(i.proposerUserId, i.trusteeUserId, ...(i.namedApproverIds ?? []))
  await bindSessionActor(exec, i.proposerUserId, 'proposer')
  const at = now(deps)
  if (!(i.expiresAt.getTime() > i.effectiveAt.getTime())) throw new AuthorityStoreError('PRECONDITION', 'INSTRUMENT_INVALID: expiry must follow the effective date')
  if (i.expiresAt.getTime() <= at.getTime()) throw new AuthorityStoreError('PRECONDITION', 'INSTRUMENT_INVALID: the period has already ended')
  if (i.expiresAt.getTime() - i.effectiveAt.getTime() > MAX_TRUSTEESHIP_DAYS * DAY_MS) {
    throw new AuthorityStoreError('PRECONDITION', `EXCEEDS_RULE_CEILING: a trusteeship cannot exceed ${MAX_TRUSTEESHIP_DAYS} days`)
  }
  if (i.trusteeUserId === i.proposerUserId) throw new AuthorityStoreError('DENIED', 'SELF_APPROVAL: the proposer cannot be the trustee')
  if (!(await activeMember(exec, deps, i.organizationId, i.proposerUserId))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the proposer is not an active member of this organization')
  if (!(await activeMember(exec, deps, i.organizationId, i.trusteeUserId))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the trustee is not an active member of this organization')
  const suspend = [...new Set(i.suspendMandateIds)]
  const holders: string[] = []
  for (const id of suspend) {
    const m = (await exec.query<Row>(`SELECT principal_user_id, status, revoked_at FROM public.ue_authority_mandates WHERE organization_id = $1 AND id = $2`, [i.organizationId, id])).rows[0]
    if (!m) throw new AuthorityStoreError('NOT_FOUND', 'a mandate to suspend is not in this organization')
    if (m.status !== 'active' || m.revoked_at) throw new AuthorityStoreError('PRECONDITION', 'a mandate to suspend is not active')
    if (String(m.principal_user_id) === i.trusteeUserId) throw new AuthorityStoreError('PRECONDITION', 'the trustee’s own mandate cannot be suspended by their trusteeship')
    holders.push(String(m.principal_user_id))
  }
  const named = [...new Set(i.namedApproverIds ?? [])]
  for (const u of named) {
    if (u === i.trusteeUserId || u === i.proposerUserId || holders.includes(u)) throw new AuthorityStoreError('DENIED', 'SELF_APPROVAL: the trustee, the proposer and a suspended officer cannot be named approvers')
    if (!(await activeMember(exec, deps, i.organizationId, u))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: a named approver is not an active member of this organization')
  }
  const live = await exec.query(`SELECT 1 FROM public.ue_governance_trusteeships WHERE organization_id = $1 AND status IN ('pending','active')`, [i.organizationId])
  if (live.rows.length > 0) throw new AuthorityStoreError('PRECONDITION', 'this organization already has a pending or active trusteeship')

  const id = randomUUID()
  const approvalRequestId = randomUUID()
  await exec.query(
    `INSERT INTO public.ue_governance_trusteeships
       (id, organization_id, trustee_user_id, scope, source_instrument, reason, effective_at, expires_at, suspended_mandate_ids, proposed_by, approval_request_id)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6,$7,$8,$9::uuid[],$10,$11)`,
    [id, i.organizationId, i.trusteeUserId, JSON.stringify(i.scope), i.sourceInstrument, i.reason, i.effectiveAt, i.expiresAt, suspend, i.proposerUserId, approvalRequestId],
  )
  await openApprovalRequest(exec, {
    id: approvalRequestId, organizationId: i.organizationId, subjectType: TRUSTEESHIP_SUBJECT, subjectId: id,
    proposedBy: i.proposerUserId, subjectAuthorId: i.trusteeUserId, requiredApprovals: 1, riskClass: 'medium',
    namedApproverIds: named, adverseUserIds: [...new Set(holders)],
  })
  await audit({
    organizationId: i.organizationId, userId: i.proposerUserId, action: 'trusteeship.propose', resourceType: 'ue_governance_trusteeships', resourceId: id,
    details: { trusteeUserId: i.trusteeUserId, effectiveAt: i.effectiveAt.toISOString(), expiresAt: i.expiresAt.toISOString(), suspendMandateIds: suspend, approvalRequestId },
  })
  return { trusteeshipId: id, approvalRequestId }
}

export async function activateTrusteeship(exec: SqlExecutor, deps: EnforcementDeps, i: { organizationId: string; actorUserId: string; trusteeshipId: string }, audit: AppointmentAudit) {
  requireUuids(i.organizationId, i.trusteeshipId)
  requirePrincipals(i.actorUserId)
  await bindSessionActor(exec, i.actorUserId, 'activator')
  if (!(await activeMember(exec, deps, i.organizationId, i.actorUserId))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the activator is not an active member of this organization')
  const t = view(await loadForUpdate(exec, i.organizationId, i.trusteeshipId), now(deps))
  if (t.status !== 'pending') throw new AuthorityStoreError('ALREADY_TERMINAL', `the trusteeship is ${t.status}, not pending`)
  const at = now(deps)
  if (at < new Date(t.effectiveAt)) throw new AuthorityStoreError('PRECONDITION', 'NOT_YET_EFFECTIVE: the trusteeship period has not begun')
  if (at >= new Date(t.expiresAt)) throw new AuthorityStoreError('PRECONDITION', 'INSTRUMENT_EXPIRED_OR_REVOKED: the trusteeship period has ended')
  const holders = (await exec.query<Row>(`SELECT principal_user_id FROM public.ue_authority_mandates WHERE organization_id = $1 AND id = ANY($2::uuid[])`, [i.organizationId, t.suspendedMandateIds])).rows.map((r) => String(r.principal_user_id))
  const approvers = await independentApprovers(exec, deps, i.organizationId, t.approvalRequestId, TRUSTEESHIP_SUBJECT, t.id, [t.trusteeUserId, t.proposedBy, ...holders])
  if (approvers.length < 1) throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: the trusteeship has no satisfied, independent approval')
  // Each suspension is itself decided by the kernel: the activator must be eligible under the organization's active
  // suspend rule for that mandate's domain (lib/authority/issuance.ts), and the database re-checks the issuer.
  for (const mandateId of t.suspendedMandateIds) await changeMandate(exec, deps, { organizationId: i.organizationId, issuerUserId: i.actorUserId, mandateId, change: 'suspend' })
  await exec.query(
    `UPDATE public.ue_governance_trusteeships SET status = 'active', activated_at = now(), activated_by = $3 WHERE organization_id = $1 AND id = $2 AND status = 'pending'`,
    [i.organizationId, i.trusteeshipId, i.actorUserId],
  )
  await audit({
    organizationId: i.organizationId, userId: i.actorUserId, action: 'trusteeship.activate', resourceType: 'ue_governance_trusteeships', resourceId: t.id,
    details: { trusteeUserId: t.trusteeUserId, approvers, suspendedMandateIds: t.suspendedMandateIds, expiresAt: t.expiresAt },
  })
  return { trusteeshipId: t.id, status: 'active' as const, approvers, suspendedMandateIds: t.suspendedMandateIds }
}

export async function requestTrusteeshipEnd(
  exec: SqlExecutor, deps: EnforcementDeps,
  i: { organizationId: string; actorUserId: string; trusteeshipId: string; namedApproverIds?: readonly string[] },
) {
  requireUuids(i.organizationId, i.trusteeshipId)
  requirePrincipals(i.actorUserId, ...(i.namedApproverIds ?? []))
  await bindSessionActor(exec, i.actorUserId, 'requester')
  if (!(await activeMember(exec, deps, i.organizationId, i.actorUserId))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the requester is not an active member of this organization')
  const t = view(await loadForUpdate(exec, i.organizationId, i.trusteeshipId), now(deps))
  if (t.status !== 'active') throw new AuthorityStoreError('ALREADY_TERMINAL', `the trusteeship is ${t.status}, not active`)
  const named = [...new Set(i.namedApproverIds ?? [])]
  if (named.includes(t.trusteeUserId) || named.includes(i.actorUserId)) throw new AuthorityStoreError('DENIED', 'SELF_APPROVAL: the trustee and the requester cannot be named approvers')
  for (const u of named) if (!(await activeMember(exec, deps, i.organizationId, u))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: a named approver is not an active member of this organization')
  const open = await exec.query(`SELECT 1 FROM public.ue_authority_approval_requests WHERE organization_id = $1 AND subject_type = $2 AND subject_id = $3 AND status = 'open'`, [i.organizationId, TRUSTEESHIP_END_SUBJECT, t.id])
  if (open.rows.length > 0) throw new AuthorityStoreError('PRECONDITION', 'an end request for this trusteeship is already open')
  const approvalRequestId = await openApprovalRequest(exec, {
    organizationId: i.organizationId, subjectType: TRUSTEESHIP_END_SUBJECT, subjectId: t.id, proposedBy: i.actorUserId,
    subjectAuthorId: t.trusteeUserId, requiredApprovals: 1, riskClass: 'medium', namedApproverIds: named,
  })
  return { trusteeshipId: t.id, approvalRequestId }
}

export async function endTrusteeship(
  exec: SqlExecutor, deps: EnforcementDeps,
  i: { organizationId: string; actorUserId: string; trusteeshipId: string; approvalRequestId: string; restore: readonly string[]; revoke: readonly string[]; reason: string },
  audit: AppointmentAudit,
) {
  requireUuids(i.organizationId, i.trusteeshipId, i.approvalRequestId, ...i.restore, ...i.revoke)
  requirePrincipals(i.actorUserId)
  await bindSessionActor(exec, i.actorUserId, 'ending actor')
  if (!(await activeMember(exec, deps, i.organizationId, i.actorUserId))) throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER: the actor is not an active member of this organization')
  if (typeof i.reason !== 'string' || i.reason.trim().length < 3) throw new AuthorityStoreError('PRECONDITION', 'a reason is required')
  const t = view(await loadForUpdate(exec, i.organizationId, i.trusteeshipId), now(deps))
  if (t.status !== 'active') throw new AuthorityStoreError('ALREADY_TERMINAL', `the trusteeship is ${t.status}, not active`)
  const restore = [...new Set(i.restore)].sort()
  const revoke = [...new Set(i.revoke)].sort()
  const named = [...restore, ...revoke].sort()
  if (restore.some((m) => revoke.includes(m)) || named.join() !== [...t.suspendedMandateIds].sort().join()) {
    throw new AuthorityStoreError('PRECONDITION', 'DISPOSITION_INCOMPLETE: every suspended mandate must be named exactly once, to be restored or revoked')
  }
  const approvers = await independentApprovers(exec, deps, i.organizationId, i.approvalRequestId, TRUSTEESHIP_END_SUBJECT, t.id, [t.trusteeUserId])
  if (approvers.length < 1) throw new AuthorityStoreError('PRECONDITION', 'APPROVAL_NOT_SATISFIED: ending the trusteeship has no satisfied, independent approval')
  for (const m of restore) await changeMandate(exec, deps, { organizationId: i.organizationId, issuerUserId: i.actorUserId, mandateId: m, change: 'resume' })
  for (const m of revoke) await changeMandate(exec, deps, { organizationId: i.organizationId, issuerUserId: i.actorUserId, mandateId: m, change: 'revoke' })
  await exec.query(
    `UPDATE public.ue_governance_trusteeships
        SET status = 'ended', end_approval_request_id = $3, ended_at = now(), ended_by = $4, end_reason = $5,
            restored_mandate_ids = $6::uuid[], revoked_mandate_ids = $7::uuid[]
      WHERE organization_id = $1 AND id = $2 AND status = 'active'`,
    [i.organizationId, t.id, i.approvalRequestId, i.actorUserId, i.reason, restore, revoke],
  )
  await audit({
    organizationId: i.organizationId, userId: i.actorUserId, action: 'trusteeship.end', resourceType: 'ue_governance_trusteeships', resourceId: t.id,
    details: { approvers, approvalRequestId: i.approvalRequestId, restored: restore, revoked: revoke, reason: i.reason },
  })
  return { trusteeshipId: t.id, status: 'ended' as const, approvers, restored: restore, revoked: revoke }
}
