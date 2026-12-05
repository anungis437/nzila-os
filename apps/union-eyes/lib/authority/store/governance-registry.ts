/**
 * Authority store — the organization's governance register, as a member reads it.
 *
 *   listIssuanceRules  → every issuance rule of the organization (draft, active and retired) with its version, issuer
 *                        conditions, ceilings and source instrument. Adopted rules are the organization's own governing
 *                        configuration; any active member may read them. Nothing here grants or decides anything.
 *   listRecusals       → the caller's own recusals (with their reason) and the active recusals of others that the active
 *                        recusal/lift rule would let the caller lift (without the reason, which stays with its declarer).
 *   listDormantAuthority → for a principal whose membership is not active: the mandates, delegations (held or issued) and
 *                        explicit case assignments the membership end left dormant. Reinstatement is refused while any
 *                        remain, so each must be disposed of through governance first. Only the items the caller could end
 *                        right now (the kernel's own revoke verdict, advisory) are described; the rest are only counted.
 *   listApprovalQueue  → the open approval requests that name the caller (as proposer or named approver) or that the
 *                        caller could decide, and the caller's own satisfied requests of the last 30 days (ready to be
 *                        applied by the route that consumes them, which checks again), each open one with the kernel's own `governance:approve` verdict for the caller at the
 *                        time of reading. The verdict is advisory for the screen: the decision route decides again.
 *
 * A caller who is not an active member of the organization reads nothing (NOT_AN_ACTIVE_MEMBER).
 */
import type { EnforcementDeps } from './enforce'
import { enforceAuthority } from './enforce'
import { AuthorityStoreError, bindSessionActor, parsePgTextArray, type SqlExecutor } from './executor'
import { canLiftRecusal, canRevokeInstrument } from './lifecycle'
import type { IssuanceDomain } from '../issuance'
import { requirePrincipals, requireUuids } from './mutations'
import type { ResourceType } from '../ontology'

type Row = Record<string, unknown>

const iso = (v: unknown) => (v === null || v === undefined ? null : (v instanceof Date ? v : new Date(String(v))).toISOString())
const texts = (v: unknown): string[] => (v === null || v === undefined ? [] : Array.isArray(v) ? v.map(String) : parsePgTextArray(v))

async function requireActiveMember(exec: SqlExecutor, deps: EnforcementDeps, organizationId: string, userId: string) {
  const rows = (await deps.memberships(exec, organizationId, [userId])).filter((m) => m.userId === userId && m.organizationId === organizationId)
  if (rows.length !== 1 || rows[0].status !== 'active') throw new AuthorityStoreError('DENIED', 'NOT_AN_ACTIVE_MEMBER')
  return rows[0]
}

export interface IssuanceRuleView {
  id: string
  domain: string
  operation: string
  version: number
  status: 'draft' | 'active' | 'retired'
  issuerCapacities: string[]
  issuerMandateKind: string | null
  issuerMandatePower: string | null
  allowedPowers: string[]
  maxTermDays: number | null
  requiresAcceptance: boolean
  requiredIndependentApprovals: number
  sourceInstrument: string
  draftedBy: string
  approvedBy: string[]
  createdAt: string
  activatedAt: string | null
  retiredAt: string | null
  /** The live (open or satisfied) adoption request bound to a draft, if one exists. */
  adoptionRequestId: string | null
  adoptionStatus: string | null
}

export async function listIssuanceRules(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; userId: string },
): Promise<IssuanceRuleView[]> {
  requireUuids(i.organizationId)
  requirePrincipals(i.userId)
  await bindSessionActor(exec, i.userId, 'reader')
  await requireActiveMember(exec, deps, i.organizationId, i.userId)
  const rows = (
    await exec.query<Row>(
      `SELECT r.*, a.id::text AS adoption_request_id, a.status AS adoption_status
         FROM public.ue_authority_issuance_rules r
         LEFT JOIN LATERAL (
           SELECT q.id, q.status FROM public.ue_authority_approval_requests q
            WHERE q.organization_id = r.organization_id AND q.subject_type = 'rule_adoption' AND q.subject_id = r.id
              AND q.status IN ('open', 'satisfied')
            ORDER BY q.created_at DESC, q.id LIMIT 1) a ON true
        WHERE r.organization_id = $1
        ORDER BY CASE r.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END, r.domain, r.operation, r.version DESC
        LIMIT 300`,
      [i.organizationId],
    )
  ).rows
  return rows.map((r) => ({
    id: String(r.id),
    domain: String(r.domain),
    operation: String(r.operation),
    version: Number(r.version),
    status: r.status as IssuanceRuleView['status'],
    issuerCapacities: texts(r.issuer_capacities),
    issuerMandateKind: (r.issuer_mandate_kind as string | null) ?? null,
    issuerMandatePower: (r.issuer_mandate_power as string | null) ?? null,
    allowedPowers: texts(r.allowed_powers),
    maxTermDays: r.max_term_days === null || r.max_term_days === undefined ? null : Number(r.max_term_days),
    requiresAcceptance: Boolean(r.requires_acceptance),
    requiredIndependentApprovals: Number(r.required_independent_approvals),
    sourceInstrument: String(r.source_instrument),
    draftedBy: String(r.drafted_by),
    approvedBy: texts(r.approved_by),
    createdAt: String(iso(r.created_at)),
    activatedAt: iso(r.activated_at),
    retiredAt: iso(r.retired_at),
    adoptionRequestId: (r.adoption_request_id as string | null) ?? null,
    adoptionStatus: (r.adoption_status as string | null) ?? null,
  }))
}

export interface ApprovalQueueItem {
  id: string
  subjectType: string
  subjectId: string
  proposedBy: string
  requiredApprovals: number
  approvals: number
  rejections: number
  riskClass: string
  status: string
  createdAt: string
  /** Why the caller sees this request. */
  relation: 'proposer' | 'named_approver' | 'eligible'
  /** The caller's own recorded decision, if any. */
  myDecision: 'approved' | 'rejected' | null
  /** The kernel's verdict for the caller right now; the decision route decides again. */
  canDecide: boolean
  denialReasons: string[]
}

export async function listApprovalQueue(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; userId: string },
): Promise<ApprovalQueueItem[]> {
  requireUuids(i.organizationId)
  requirePrincipals(i.userId)
  await bindSessionActor(exec, i.userId, 'reader')
  const member = await requireActiveMember(exec, deps, i.organizationId, i.userId)
  const capacities = [...member.capacities]
  const rows = (
    await exec.query<Row>(
      `SELECT q.*,
              (SELECT count(*)::int FROM public.ue_authority_approval_decisions d
                WHERE d.organization_id = q.organization_id AND d.approval_request_id = q.id AND d.decision = 'approved') AS approvals,
              (SELECT count(*)::int FROM public.ue_authority_approval_decisions d
                WHERE d.organization_id = q.organization_id AND d.approval_request_id = q.id AND d.decision = 'rejected') AS rejections,
              (SELECT d.decision FROM public.ue_authority_approval_decisions d
                WHERE d.organization_id = q.organization_id AND d.approval_request_id = q.id AND d.approver_user_id = $2
                ORDER BY d.decided_at DESC, d.id LIMIT 1) AS my_decision
         FROM public.ue_authority_approval_requests q
        WHERE q.organization_id = $1
          AND ((q.status = 'open'
                AND (q.proposed_by = $2 OR $2 = ANY (q.named_approver_ids::text[])
                     OR (cardinality(q.named_approver_ids) = 0 AND q.eligible_capacities && $3::text[])))
               OR (q.status = 'satisfied' AND q.proposed_by = $2 AND q.decided_at > now() - interval '30 days'))
        ORDER BY q.status, q.created_at, q.id
        LIMIT 100`,
      [i.organizationId, i.userId, capacities],
    )
  ).rows
  const out: ApprovalQueueItem[] = []
  for (const r of rows) {
    const id = String(r.id)
    const proposedBy = String(r.proposed_by)
    const named = texts(r.named_approver_ids)
    const relation: ApprovalQueueItem['relation'] = proposedBy === i.userId ? 'proposer' : named.includes(i.userId) ? 'named_approver' : 'eligible'
    const verdict = String(r.status) !== 'open' ? null : await enforceAuthority(
      exec,
      deps,
      { principalUserId: i.userId, organizationId: i.organizationId, action: 'governance:approve', resource: { type: 'approval_request', id, organizationId: i.organizationId } },
      { authenticated: true },
    )
    out.push({
      id,
      subjectType: String(r.subject_type),
      subjectId: String(r.subject_id),
      proposedBy,
      requiredApprovals: Number(r.required_approvals),
      approvals: Number(r.approvals),
      rejections: Number(r.rejections),
      riskClass: String(r.risk_class),
      status: String(r.status),
      createdAt: String(iso(r.created_at)),
      relation,
      myDecision: (r.my_decision as ApprovalQueueItem['myDecision']) ?? null,
      canDecide: verdict?.effect === 'allow',
      denialReasons: !verdict || verdict.effect === 'allow' ? [] : verdict.reasons.map((x) => x.code),
    })
  }
  return out
}

export interface RecusalView {
  id: string
  principalUserId: string
  resourceType: string
  resourceId: string
  /** Present only on the caller's own recusals. */
  reason: string | null
  declaredAt: string
  liftedAt: string | null
  liftedBy: string | null
  own: boolean
  canLift: boolean
}

export async function listRecusals(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; userId: string },
): Promise<RecusalView[]> {
  requireUuids(i.organizationId)
  requirePrincipals(i.userId)
  await bindSessionActor(exec, i.userId, 'reader')
  await requireActiveMember(exec, deps, i.organizationId, i.userId)
  const rows = (
    await exec.query<Row>(
      `SELECT id::text AS id, principal_user_id, resource_type, resource_id::text AS resource_id, reason, declared_at, lifted_at, lifted_by
         FROM public.ue_authority_recusals
        WHERE organization_id = $1 AND (principal_user_id = $2 OR lifted_at IS NULL)
        ORDER BY declared_at DESC, id LIMIT 200`,
      [i.organizationId, i.userId],
    )
  ).rows
  const out: RecusalView[] = []
  for (const r of rows) {
    const own = String(r.principal_user_id) === i.userId
    const live = r.lifted_at === null || r.lifted_at === undefined
    const canLift = !own && live && (await canLiftRecusal(exec, deps, {
      organizationId: i.organizationId, issuerUserId: i.userId, principalUserId: String(r.principal_user_id),
      resourceType: r.resource_type as ResourceType, resourceId: String(r.resource_id),
    }))
    if (!own && !canLift) continue
    out.push({
      id: String(r.id),
      principalUserId: String(r.principal_user_id),
      resourceType: String(r.resource_type),
      resourceId: String(r.resource_id),
      reason: own ? String(r.reason) : null,
      declaredAt: String(iso(r.declared_at)),
      liftedAt: iso(r.lifted_at),
      liftedBy: (r.lifted_by as string | null) ?? null,
      own,
      canLift,
    })
  }
  return out
}

export interface DormantAuthorityItem {
  id: string
  instrumentType: 'mandate' | 'delegation' | 'case_assignment'
  /** How the dormant principal stands in the instrument. */
  role: 'holder' | 'delegator'
  /** Mandate kind, delegation office or case relation. */
  kind: string
  powers: string[]
  caseId: string | null
  status: string
  expiresAt: string | null
  /** The governed act that ends it: the mandate state change, the delegation revocation, or the case's own access/reassignment controls. */
  disposition: 'revoke_mandate' | 'revoke_delegation' | 'case_access'
}

export interface DormantAuthorityView {
  principalUserId: string
  /** Whether the principal's membership is active (then nothing is dormant: their authority is live and judged normally). */
  membershipActive: boolean
  /** Every dormant instrument; the same census reinstatement refuses on. */
  total: number
  items: DormantAuthorityItem[]
  /** Dormant instruments the caller could not end, so not described. */
  withheld: number
}

export async function listDormantAuthority(
  exec: SqlExecutor,
  deps: EnforcementDeps,
  i: { organizationId: string; userId: string; principalUserId: string },
): Promise<DormantAuthorityView> {
  requireUuids(i.organizationId)
  requirePrincipals(i.userId, i.principalUserId)
  await bindSessionActor(exec, i.userId, 'reader')
  await requireActiveMember(exec, deps, i.organizationId, i.userId)
  const target = (await deps.memberships(exec, i.organizationId, [i.principalUserId]))
    .filter((m) => m.userId === i.principalUserId && m.organizationId === i.organizationId)
  const membershipActive = target.length === 1 && target[0].status === 'active'
  if (membershipActive) return { principalUserId: i.principalUserId, membershipActive, total: 0, items: [], withheld: 0 }
  // The predicates are those of the reinstatement census (dormantAuthorityCount): what this lists is exactly what blocks it.
  const rows = (
    await exec.query<Row>(
      `SELECT 'mandate' AS instrument_type, id::text AS id, 'holder' AS role, kind::text AS kind, powers::text[] AS powers,
              NULL::text AS case_id, status::text AS status, expires_at, principal_user_id AS holder
         FROM public.ue_authority_mandates
        WHERE organization_id = $1 AND principal_user_id = $2
          AND revoked_at IS NULL AND status IN ('active', 'suspended') AND expires_at > now()
       UNION ALL
       SELECT 'delegation', id::text, CASE WHEN delegate_user_id = $2 THEN 'holder' ELSE 'delegator' END, office::text,
              actions::text[], NULL::text, status::text, expires_at, delegate_user_id
         FROM public.ue_authority_delegations
        WHERE organization_id = $1 AND (delegate_user_id = $2 OR delegator_user_id = $2)
          AND revoked_at IS NULL AND expires_at > now()
       UNION ALL
       SELECT 'case_assignment', id::text, 'holder', relation::text, permissions::text[], resource_id::text, status::text,
              expires_at, principal_user_id
         FROM public.ue_authority_resource_relationships
        WHERE organization_id = $1 AND principal_user_id = $2 AND resource_type = 'case'
          AND origin = 'explicit' AND relation IN ('owner', 'assignee', 'collaborator')
          AND status = 'active' AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())
        ORDER BY 1, 2
        LIMIT 500`,
      [i.organizationId, i.principalUserId],
    )
  ).rows
  const items: DormantAuthorityItem[] = []
  for (const r of rows) {
    const instrumentType = String(r.instrument_type) as DormantAuthorityItem['instrumentType']
    const domain = (instrumentType === 'mandate' ? String(r.kind) : instrumentType) as IssuanceDomain
    const caseId = r.case_id === null || r.case_id === undefined ? undefined : String(r.case_id)
    const allowed = await canRevokeInstrument(exec, deps, {
      organizationId: i.organizationId, issuerUserId: i.userId, holderUserId: String(r.holder), domain, caseId,
    })
    if (!allowed) continue
    items.push({
      id: String(r.id),
      instrumentType,
      role: String(r.role) as DormantAuthorityItem['role'],
      kind: String(r.kind),
      powers: texts(r.powers),
      caseId: caseId ?? null,
      status: String(r.status),
      expiresAt: iso(r.expires_at),
      disposition: instrumentType === 'mandate' ? 'revoke_mandate' : instrumentType === 'delegation' ? 'revoke_delegation' : 'case_access',
    })
  }
  return { principalUserId: i.principalUserId, membershipActive, total: rows.length, items, withheld: rows.length - items.length }
}
