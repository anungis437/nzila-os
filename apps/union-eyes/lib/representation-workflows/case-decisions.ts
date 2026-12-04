/** Source-bound case decisions. A saved finding never changes status, calculates a legal conclusion,
 * or grants institutional authority. Actual commands recheck the adopted source and every required mandate. */
import { sql } from 'drizzle-orm'
import { ApiError } from '@/lib/api/errors'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { selectedWorkflowRuleIn, computeGrievanceDeadlineIn } from '@/lib/procedural-rules/grievance-procedure'
import { queryRows } from '@/lib/procedural-rules/store'
import { ProcedureDispositionSchema, ProcedureAdjudicationSchema } from '@/lib/procedural-rules/definition-schema'
import type { ProcedureAuthorityRequirement } from '@/lib/procedural-rules/types'
import { assessMandate, ACTIVE_RECUSAL_SQL, ACTIVE_CASE_RESPONDENT_SQL } from '@/lib/authority/common'
import { loadHolderMandates, loadActiveIssuanceRule } from '@/lib/authority/store/facts'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { ruleIntegrityProblem } from '@/lib/authority/issuance'
import type { RecordKind } from './definition-schema'

type Actor = { userId: string; organizationId: string }
export interface CaseDecisionRow {
  id: string; record_kind: string; parent_record_id: string | null
  payload: Record<string, unknown>; recorded_by: string; decision_sequence: string | null
}
type Selected = NonNullable<Awaited<ReturnType<typeof selectedWorkflowRuleIn>>>
const relevantKinds = new Set(['abandonment', 'beyond_control_exception', 'abandonment_review',
  'adjudicability_finding', 'adjudication_approval', 'adjudication_representation'])
function conflict(code: string, message: string): never { throw ApiError.conflict(message, { code }) }

export type DispositionBasis = 'ordinary' | 'documentary_abandonment' | 'beyond_control_recovery'
const TERMINAL = new Set(['settled','withdrawn','denied','closed','closed_no_case'])
/** An administrative outcome never asserts legal abandonment. Documentary actions are explicit, source-bound commands. */
export function dispositionActionFor(priorStatus: string, targetStatus: string, basis: DispositionBasis = 'ordinary') {
  if (basis === 'ordinary') return null
  const action = TERMINAL.has(priorStatus) && !TERMINAL.has(targetStatus) ? 'reopen'
    : TERMINAL.has(targetStatus) ? 'close' : targetStatus === 'escalated' ? 'escalate' : null
  if (targetStatus === 'arbitration' || (basis === 'documentary_abandonment' && action !== 'close') ||
    (basis === 'beyond_control_recovery' && action !== 'reopen' && action !== 'escalate'))
    conflict('documentary_disposition_action_mismatch', 'Use this documentary decision only for its explicit closure, escalation or reopening action.')
  return action
}

export function currentDecision(row: CaseDecisionRow, selected: Selected): boolean {
  return typeof row.decision_sequence === 'string' && /^[1-9][0-9]*$/.test(row.decision_sequence) && row.payload.procedureBindingId === selected.binding.id && row.payload.ruleSetId === selected.ruleSet.id &&
    row.payload.ruleSetVersion === selected.ruleSet.version && row.payload.ruleSourceId === selected.ruleSet.source.id
}
export function dispositionReviewFor(rows: CaseDecisionRow[], selected: Selected, reviewId: string | null, action: 'close'|'escalate'|'reopen') {
  const findings = rows.filter(row => row.record_kind === 'abandonment' && currentDecision(row, selected))
  if (!findings.length) return null
  const review = rows.find(row => row.id === reviewId && row.record_kind === 'abandonment_review' && currentDecision(row, selected))
  const latest = findings.at(-1)!
  const latestReview = rows.filter(row => row.record_kind === 'abandonment_review' && row.parent_record_id === latest.id && currentDecision(row, selected)).at(-1)
  if (latestReview?.id !== reviewId) conflict('latest_abandonment_review_required', 'Use the latest review of this abandonment finding.')
  if (!review || review.parent_record_id !== latest.id) conflict('current_abandonment_review_required', 'Select an explicit review of the current abandonment finding before this action.')
  const expected = action === 'close' ? 'confirm_abandonment' : action === 'reopen' ? 'reopen' : 'resume_escalation'
  if (review.payload.outcome !== expected) conflict('abandonment_review_outcome_mismatch', 'The selected review does not authorize this disposition.')
  const beyond = rows.filter(row => row.record_kind === 'beyond_control_exception' && currentDecision(row, selected) &&
    (row.payload.affectedDeadlineId === latest.payload.missedDeadlineId || row.payload.affectedDeadlineId === null))
  if (expected === 'confirm_abandonment') {
    // A later contrary finding must be reviewed explicitly, rather than silently discarded by an older closure review.
    if (beyond.length && review.payload.beyondControlRecordId !== beyond.at(-1)!.id)
      conflict('beyond_control_review_required', 'Review the latest relevant beyond-control finding before closure.')
  } else if (!beyond.some(row => row.id === review.payload.beyondControlRecordId)) {
    conflict('beyond_control_finding_required', 'This review must identify a current same-case beyond-control finding.')
  }
  return review
}

/** Historical signatories are checked as stored facts, never impersonated as the session actor. */
export async function requireDecisionMandateIn(tx: RLSTx, actor: Actor, caseId: string, principal: string,
  mandateId: unknown, requirement: ProcedureAuthorityRequirement) {
  if (typeof mandateId !== 'string') conflict('decision_mandate_required', 'An explicit accepted mandate is required for this decision.')
  const exec = drizzleExecutor(tx)
  await lockAuthorityReadSet(exec, { principalUserId: actor.userId, relatedPrincipalIds: [principal], organizationId: actor.organizationId, resourceIds: [caseId] })
  const memberships = (await activeMembershipSource(exec, actor.organizationId, [principal])).filter(row => row.userId === principal && row.organizationId === actor.organizationId)
  const now = new Date()
  const rule = await loadActiveIssuanceRule(exec, actor.organizationId, 'executive_office', 'issue')
  if (!rule || ruleIntegrityProblem(rule) || !rule.requiresAcceptance || !rule.allowedPowers.includes(requirement.power))
    conflict('decision_authority_rule_required', 'Adopt an explicit institutional issuance rule for this decision power.')
  const mandates = await loadHolderMandates(exec, actor.organizationId, principal)
  const mandate = mandates.find(row => row.id === mandateId && row.kind === 'executive_office' &&
    row.powers.includes(requirement.power) && row.sourceInstrument === requirement.sourceInstrument &&
    Object.keys(row.scope).length === 1 && row.scope.resourceIds?.length === 1 && row.scope.resourceIds[0] === caseId &&
    row.powers.every(power => rule.allowedPowers.includes(power)) && row.requiresAcceptance === true && assessMandate(row, actor.organizationId, now).effective)
  const [source] = await queryRows<{ issuance_rule_id: string; adverse: boolean; recused: boolean }>(tx, sql`
    SELECT m.issuance_rule_id::text,
      EXISTS(SELECT FROM ue_authority_recusals WHERE organization_id=${actor.organizationId}::uuid
        AND principal_user_id=${principal} AND resource_type='case' AND resource_id=${caseId}::uuid AND ${sql.raw(ACTIVE_RECUSAL_SQL)}) AS recused,
      EXISTS(SELECT FROM case_respondents respondent JOIN case_authority_scopes scoped ON scoped.id=respondent.scope_id
        AND scoped.organization_id=respondent.organization_id WHERE respondent.organization_id=${actor.organizationId}::uuid
        AND respondent.respondent_user_id=${principal} AND scoped.case_id=${caseId}::uuid AND ${sql.raw(ACTIVE_CASE_RESPONDENT_SQL)}) AS adverse
    FROM ue_authority_mandates m WHERE m.organization_id=${actor.organizationId}::uuid AND m.id=${mandateId}::uuid`)
  if (memberships.length !== 1 || memberships[0].status !== 'active' || !mandate ||
    source?.issuance_rule_id !== rule.id || source.adverse || source.recused)
    throw ApiError.forbidden('A current independent, accepted, same-case institutional mandate is required.')
  return mandate.id
}

export async function prepareCaseDecisionIn(tx: RLSTx, actor: Actor, caseId: string, kind: RecordKind,
  data: Record<string, unknown>, parentId: string | null, rows: CaseDecisionRow[]) {
  if (!relevantKinds.has(kind)) return
  const selected = await selectedWorkflowRuleIn(tx, actor, caseId)
  if (!selected) conflict('decision_procedure_required', 'Bind the case to its applicable adopted procedure before recording this decision.')
  const dispositionResult = ProcedureDispositionSchema.safeParse(selected.ruleSet.workflow?.disposition)
  const adjudicationResult = ProcedureAdjudicationSchema.safeParse(selected.ruleSet.workflow?.adjudication)
  const disposition = dispositionResult.success ? dispositionResult.data : null
  const adjudication = adjudicationResult.success ? adjudicationResult.data : null
  if (['abandonment', 'beyond_control_exception', 'abandonment_review'].includes(kind)) {
    if (!disposition) conflict('disposition_rule_required', 'The adopted procedure must explicitly define abandonment and beyond-control review.')
    if (kind === 'abandonment' && data.basis === 'missed_escalation_finding') {
      const [deadline] = await queryRows<{ id: string }>(tx, sql`SELECT d.id::text FROM grievance_deadlines d
        JOIN grievances deadline_parent ON deadline_parent.id=d.grievance_id
        WHERE deadline_parent.organization_id=${actor.organizationId}::uuid AND d.grievance_id=${caseId}::uuid AND d.id=${String(data.missedDeadlineId)}::uuid
        AND d.superseded_at IS NULL AND d.status NOT IN ('completed','met','waived','cancelled','superseded') AND d.due_date<clock_timestamp()
        AND d.calculation_provenance->'caseSource'->>'bindingId'=${selected.binding.id}
        AND d.calculation_provenance->'ruleSet'->>'id'=${selected.ruleSet.id}
        AND d.calculation_provenance->'ruleSet'->>'version'=${String(selected.ruleSet.version)}
        AND d.deadline_type IN (${sql.join(disposition.escalationClockKeys.map(key => sql`${`procedural:${key}`}`), sql`, `)}) FOR SHARE OF d`)
      if (!deadline) conflict('current_escalation_deadline_required', 'A missed-escalation finding requires a current missed deadline from this exact adopted procedure.')
    }
    if (kind === 'abandonment_review') {
      const parent = rows.find(row => row.id === parentId && row.record_kind === 'abandonment' && currentDecision(row, selected))
      if (!parent) conflict('current_abandonment_finding_required', 'Review a current same-case abandonment finding.')
      if (data.beyondControlRecordId !== null && !rows.some(row => row.id === data.beyondControlRecordId &&
        row.record_kind === 'beyond_control_exception' && currentDecision(row, selected) &&
        (row.payload.affectedDeadlineId === parent.payload.missedDeadlineId || row.payload.affectedDeadlineId === null)))
        conflict('current_beyond_control_finding_required', 'The exception must concern this finding and the current case procedure.')
      if (disposition.reviewIndependent && parent.recorded_by === actor.userId) throw ApiError.forbidden('The adopted procedure requires an independent abandonment reviewer.')
      await requireDecisionMandateIn(tx, actor, caseId, actor.userId, data.mandateId, disposition.reviewAuthority)
    }
    data.sourceClause = kind === 'beyond_control_exception' ? disposition.beyondControlClause : disposition.abandonmentClause
  } else {
    if (!adjudication) conflict('adjudication_rule_required', 'The adopted procedure must explicitly define adjudicability and applicable approval/representation requirements.')
    if (kind === 'adjudicability_finding') {
      if (data.decision === 'eligible' && (!selected.binding.matter_category || !adjudication.eligibleCategories.includes(selected.binding.matter_category)))
        conflict('matter_not_adjudicable', 'The current matter category has no adopted adjudication route.')
      await requireDecisionMandateIn(tx, actor, caseId, actor.userId, data.mandateId, adjudication.determinationAuthority)
      data.matterCategory = selected.binding.matter_category
    } else {
      const parent = rows.find(row => row.id === parentId && row.record_kind === 'adjudicability_finding' && currentDecision(row, selected) && row.payload.decision === 'eligible')
      if (!parent) conflict('eligible_finding_required', 'This decision must answer a current eligible adjudicability finding.')
      if (kind === 'adjudication_approval' && parent.recorded_by === actor.userId) throw ApiError.forbidden('The adjudicability author cannot provide their own independent institutional approval.')
      const requirement = kind === 'adjudication_approval' ? adjudication.parentApproval : adjudication.representationAuthority
      if (!requirement) conflict('decision_not_required_by_rule', 'This adopted procedure does not request this institutional decision.')
      await requireDecisionMandateIn(tx, actor, caseId, actor.userId, data.mandateId, requirement)
      if (kind === 'adjudication_approval') { data.parentPartyRef = adjudication.parentApproval!.partyRef; data.parentRecordingMode = adjudication.parentApproval!.recordingMode }
    }
    data.sourceClause = adjudication.sourceClause
  }
  Object.assign(data, { procedureBindingId: selected.binding.id, ruleSetId: selected.ruleSet.id,
    ruleSetVersion: selected.ruleSet.version, ruleSourceId: selected.ruleSet.source.id })
}

export async function lockCaseDecisionReadSetIn(tx: RLSTx, actor: Actor, caseId: string) {
  const rows = await queryRows<{ recorded_by: string }>(tx, sql`SELECT DISTINCT recorded_by FROM grievance_representation_records
    WHERE organization_id=${actor.organizationId}::uuid AND grievance_id=${caseId}::uuid
      AND record_kind IN ('abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation')`)
  if (!rows.length) return null
  return lockAuthorityReadSet(drizzleExecutor(tx), { principalUserId: actor.userId, organizationId: actor.organizationId,
    relatedPrincipalIds: rows.map(row => row.recorded_by), resourceIds: [caseId] })
}

async function decisionRowsIn(tx: RLSTx, actor: Actor, caseId: string) {
  return queryRows<CaseDecisionRow>(tx, sql`SELECT id::text,record_kind,parent_record_id::text,payload,recorded_by,decision_sequence::text AS decision_sequence
    FROM grievance_representation_records WHERE organization_id=${actor.organizationId}::uuid AND grievance_id=${caseId}::uuid
    ORDER BY decision_sequence ASC NULLS FIRST,recorded_at,id`)
}
export async function assertDispositionActionIn(tx: RLSTx, actor: Actor, caseId: string,
  action: 'close'|'escalate'|'reopen', reviewId: string | null) {
  const rows = await decisionRowsIn(tx, actor, caseId)
  if (!rows.some(row => row.record_kind === 'abandonment'))
    conflict('abandonment_finding_required', 'An explicit documentary abandonment or recovery decision requires its actual finding.')
  const selected = await selectedWorkflowRuleIn(tx, actor, caseId)
  const policy = ProcedureDispositionSchema.safeParse(selected?.ruleSet.workflow?.disposition)
  if (!selected || !policy.success)
    conflict('disposition_rule_required', 'Review the current applicable procedure before acting on an abandonment finding.')
  // Unbound historical findings are retained, but cannot silently disappear when a binding is changed.
  if (!rows.some(row => row.record_kind === 'abandonment' && currentDecision(row, selected)))
    conflict('abandonment_reconciliation_required', 'Reconcile the historical abandonment finding against the current applicable procedure.')
  const review = dispositionReviewFor(rows, selected, reviewId, action)
  if (review) await requireDecisionMandateIn(tx, actor, caseId, review.recorded_by, review.payload.mandateId, policy.data.reviewAuthority)
  return review?.id ?? null
}

export async function assertAdjudicationReadyIn(tx: RLSTx, actor: Actor, caseId: string, options: { checkReferralDeadline?: boolean } = {}) {
  const selected = await selectedWorkflowRuleIn(tx, actor, caseId)
  const parsedPolicy = ProcedureAdjudicationSchema.safeParse(selected?.ruleSet.workflow?.adjudication)
  if (!selected || !parsedPolicy.success) conflict('adjudication_rule_required', 'An explicit adopted adjudication route is required; case access alone cannot authorize referral.')
  const policy = parsedPolicy.data
  const rows = await decisionRowsIn(tx, actor, caseId)
  const finding = rows.filter(row => row.record_kind === 'adjudicability_finding' && currentDecision(row, selected)).at(-1)
  if (!finding || finding.payload.decision !== 'eligible' || finding.payload.matterCategory !== selected.binding.matter_category ||
    !selected.binding.matter_category || !policy.eligibleCategories.includes(selected.binding.matter_category))
    conflict('eligible_adjudication_finding_required', 'A current affirmative adjudicability finding is required. A final non-adjudicable decision is retained separately.')
  await requireDecisionMandateIn(tx, actor, caseId, finding.recorded_by, finding.payload.mandateId, policy.determinationAuthority)
  for (const [kind, requirement] of [['adjudication_approval', policy.parentApproval], ['adjudication_representation', policy.representationAuthority]] as const) {
    if (!requirement) continue
    const answer = rows.filter(row => row.record_kind === kind && row.parent_record_id === finding.id && currentDecision(row, selected)).at(-1)
    if (!answer || (kind === 'adjudication_approval' && answer.recorded_by === finding.recorded_by)) conflict('required_adjudication_decision_missing', 'Record every approval and representation required by the applicable adopted procedure.')
    if (kind === 'adjudication_approval' && (answer.payload.parentPartyRef !== policy.parentApproval?.partyRef || answer.payload.parentRecordingMode !== policy.parentApproval?.recordingMode))
      conflict('parent_approval_source_mismatch', 'The approval must come from the affiliated parent authority expressly named by the adopted procedure.')
    await requireDecisionMandateIn(tx, actor, caseId, answer.recorded_by, answer.payload.mandateId, requirement)
  }
  if (options.checkReferralDeadline !== false) {
    const calculation = await computeGrievanceDeadlineIn(tx, actor, caseId, policy.referralClockKey)
    if (calculation.status !== 'computed' || new Date(calculation.dueAt).getTime() < Date.now())
      conflict('referral_deadline_requires_review', 'The applicable referral deadline requires a current review before this write.')
  }
  return { findingId: finding.id, findingSequence: finding.decision_sequence, ruleSetId: selected.ruleSet.id, ruleSetVersion: selected.ruleSet.version }
}
