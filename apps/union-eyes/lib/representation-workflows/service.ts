/**
 * Representation workflows on a grievance (platform migration 0091, RLS scoped 0064), institution-neutral:
 *
 *   - Group grievances: each participant's own consent (form and evidence) is recorded per member. Every participant must
 *     work in the same portion of the employer administration (an incompatible cohort is refused), a group matter is
 *     not ready to file until it has at least two consenting participants, and one participant's withdrawal leaves the
 *     matter and every other participant (and its own history) intact.
 *   - Filing paths: an employer-initiated filing keeps the employer's own case identifier and the form it arrived in; a
 *     union policy filing routes to the final level and needs the approvals it names, from distinct people holding distinct
 *     executive offices, none of them the requester.
 *   - Final-level handoff: recorded by an executive office holder (the signatory) with the packet and receiving component;
 *     its receipt is acknowledged by someone else.
 *   - Abandonment and beyond-control exceptions are findings on the record. No record here closes or changes a grievance:
 *     closure stays a separate human decision.
 *
 * Authority: the authority kernel decides per grievance (case:read_internal to read, case:transition to record). A grievance
 * the caller cannot read answers 404. Offices are read from the caller's active membership on the server, never from input.
 */
import { signingDelegationRefusalIn } from './signing-delegation'
import { prepareCaseDecisionIn, lockCaseDecisionReadSetIn } from './case-decisions'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { decideCase } from '@/lib/authority/store/route-adapter'
import { requireProcedureCaseIn } from '@/lib/procedural-rules/case-source'
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context'
import { liveMembershipRoleIn } from '@/lib/authority/store/live-membership-role'
import { selectedWorkflowRuleIn } from '@/lib/procedural-rules/grievance-procedure'
import {
  ParticipantInputSchema,
  WithdrawalInputSchema,
  RECORD_PAYLOAD_SCHEMAS,
  type RecordKind,
} from './definition-schema'
export {
  ParticipantInputSchema,
  WithdrawalInputSchema,
  RECORD_PAYLOAD_SCHEMAS,
  RECORD_KINDS,
  type RecordKind,
} from './definition-schema'

/** Membership roles that count as an executive office for approvals and handoff signature. */
export const EXECUTIVE_OFFICES = [
  'president',
  'vice_president',
  'secretary_treasurer',
  'national_officer',
] as const

export interface RepresentationActor {
  userId: string
  organizationId: string
}

async function queryRows<T>(tx: RLSTx, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = (await tx.execute(query)) as unknown
  if (Array.isArray(result)) return result as T[]
  return ((result as { rows?: T[] })?.rows ?? []) as T[]
}

async function requireGrievance(
  tx: RLSTx,
  actor: RepresentationActor,
  grievanceId: string,
  action: 'case:read_internal' | 'case:transition',
) {
  // The shared adapter checks the real request actor through the kernel (principal/resource locks) BEFORE
  // its typed physical-parent lock and rechecks the action afterwards. No authority is decided as another actor.
  await requireProcedureCaseIn(tx, { ...actor, caseKind: 'grievance' }, grievanceId, action)
  const [found] = await queryRows<{ is_group_grievance: boolean | null; type: string }>(
    tx,
    sql`SELECT is_group_grievance,type::text FROM grievances
    WHERE id=${grievanceId}::uuid AND organization_id=${actor.organizationId}::uuid`,
  )
  if (!found) throw ApiError.notFound('Grievance')
  return { isGroup: found.is_group_grievance === true, type: found.type }
}

async function officeOf(tx: RLSTx, actor: RepresentationActor): Promise<string | null> {
  const role = await liveMembershipRoleIn(tx, actor.organizationId, actor.userId)
  return role && (EXECUTIVE_OFFICES as readonly string[]).includes(role) ? role : null
}

interface ParticipantRow {
  id: string
  member_user_id: string
  employer_portion_ref: string
  consent_form: string
  consent_evidence_ref: string
  consented_at: unknown
  withdrawn_at: unknown
  withdrawal_reason: string | null
}

export const MIN_GROUP_PARTICIPANTS = 2

function readiness(rows: ParticipantRow[]) {
  const active = rows.filter((r) => r.withdrawn_at === null)
  const portions = [...new Set(active.map((r) => r.employer_portion_ref))]
  const reasons: string[] = []
  if (active.length < MIN_GROUP_PARTICIPANTS) reasons.push('fewer_than_two_consenting_participants')
  if (portions.length > 1) reasons.push('participants_span_more_than_one_employer_portion')
  return {
    readyToFile: reasons.length === 0,
    reasons,
    activeParticipants: active.length,
    withdrawnParticipants: rows.length - active.length,
    employerPortion: portions.length === 1 ? portions[0] : null,
  }
}

async function participants(tx: RLSTx, actor: RepresentationActor, grievanceId: string) {
  return queryRows<ParticipantRow>(
    tx,
    sql`SELECT id::text, member_user_id, employer_portion_ref, consent_form, consent_evidence_ref, consented_at, withdrawn_at, withdrawal_reason
    FROM grievance_group_participants WHERE grievance_id = ${grievanceId}::uuid AND organization_id = ${actor.organizationId}::uuid ORDER BY recorded_at, id`,
  )
}

export async function addGroupParticipant(
  actor: RepresentationActor,
  grievanceId: string,
  input: z.infer<typeof ParticipantInputSchema>,
) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const { isGroup } = await requireGrievance(tx, actor, grievanceId, 'case:transition')
    if (!isGroup)
      throw ApiError.conflict('Participants are recorded only on a group grievance.', {
        code: 'not_a_group_grievance',
      })
    const member = await queryRows<{ user_id: string }>(
      tx,
      sql`SELECT user_id FROM organization_members
      WHERE organization_id = ${actor.organizationId}::uuid AND user_id = ${input.memberUserId} AND status = 'active' AND deleted_at IS NULL LIMIT 1`,
    )
    if (!member[0])
      throw ApiError.conflict('The participant is not an active member of this organization.', {
        code: 'not_an_active_member',
      })
    const current = (await participants(tx, actor, grievanceId)).filter(
      (r) => r.withdrawn_at === null,
    )
    if (current.some((r) => r.member_user_id === input.memberUserId))
      throw ApiError.conflict('This member already participates.', {
        code: 'already_participating',
      })
    const portion = current[0]?.employer_portion_ref
    if (portion !== undefined && portion !== input.employerPortionRef) {
      await persistAtomicAudit(
        tx,
        {
          organizationId: actor.organizationId,
          userId: actor.userId,
          action: 'grievance_group.participant.add',
          resourceType: 'grievances',
          resourceId: grievanceId,
          details: { refused: 'incompatible_cohort' },
        },
        'failure',
      )
      throw ApiError.conflict(
        'Every participant in a group grievance must work in the same portion of the employer administration.',
        { code: 'incompatible_cohort', groupPortion: portion },
      )
    }
    const [row] = await queryRows<{ id: string }>(
      tx,
      sql`INSERT INTO grievance_group_participants
      (organization_id, grievance_id, member_user_id, employer_portion_ref, consent_form, consent_evidence_ref, consented_at, recorded_by)
      VALUES (${actor.organizationId}::uuid, ${grievanceId}::uuid, ${input.memberUserId}, ${input.employerPortionRef}, ${input.consentForm},
        ${input.consentEvidenceRef}, ${input.consentedAt}::timestamptz, ${actor.userId}) RETURNING id::text`,
    )
    await persistAtomicAudit(tx, {
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: 'grievance_group.participant.add',
      resourceType: 'grievances',
      resourceId: grievanceId,
      details: { participantId: row.id, consentForm: input.consentForm },
    })
    return { participantId: row.id, ...readiness(await participants(tx, actor, grievanceId)) }
  })
}

export async function withdrawGroupParticipant(
  actor: RepresentationActor,
  grievanceId: string,
  participantId: string,
  input: z.infer<typeof WithdrawalInputSchema>,
) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    await requireGrievance(tx, actor, grievanceId, 'case:transition')
    const updated = await queryRows<{ id: string }>(
      tx,
      sql`UPDATE grievance_group_participants
      SET withdrawn_at = now(), withdrawn_recorded_by = ${actor.userId}, withdrawal_reason = ${input.reason}, withdrawal_evidence_ref = ${input.evidenceRef}
      WHERE id = ${participantId}::uuid AND grievance_id = ${grievanceId}::uuid AND organization_id = ${actor.organizationId}::uuid AND withdrawn_at IS NULL RETURNING id::text`,
    )
    if (!updated[0]) throw ApiError.notFound('Active participant')
    await persistAtomicAudit(tx, {
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: 'grievance_group.participant.withdraw',
      resourceType: 'grievances',
      resourceId: grievanceId,
      details: { participantId },
    })
    return {
      participantId,
      withdrawn: true,
      ...readiness(await participants(tx, actor, grievanceId)),
    }
  })
}

export async function readGroupParticipants(actor: RepresentationActor, grievanceId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const { isGroup } = await requireGrievance(tx, actor, grievanceId, 'case:read_internal')
    const rows = await participants(tx, actor, grievanceId)
    const canManage =
      (await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:transition' }))
        .effect === 'allow'
    return {
      isGroupGrievance: isGroup,
      participants: rows,
      ...readiness(rows),
      permissions: { canManage },
    }
  })
}

// ---------------------------------------------------------------------------------------------------------------------------
// Representation records

interface RecordRow {
  id: string
  record_kind: RecordKind
  parent_record_id: string | null
  actor_office: string | null
  payload: Record<string, unknown>
  recorded_by: string
  recorded_at: unknown
  decision_sequence: string | null
}

async function records(tx: RLSTx, actor: RepresentationActor, grievanceId: string) {
  return queryRows<RecordRow>(
    tx,
    sql`SELECT id::text, record_kind, parent_record_id::text, actor_office, payload, recorded_by, recorded_at, decision_sequence::text AS decision_sequence
    FROM grievance_representation_records WHERE grievance_id = ${grievanceId}::uuid AND organization_id = ${actor.organizationId}::uuid
    AND record_kind NOT IN ('packet_executive_attestation','packet_recipient_receipt') ORDER BY recorded_at, id`,
  )
}

/** Approval state of each policy filing: approvals from distinct people holding distinct offices, none of them the requester. */
export function approvalState(all: RecordRow[]) {
  return all
    .filter((r) => r.record_kind === 'policy_filing')
    .map((filing) => {
      const approvals = all.filter(
        (r) => r.record_kind === 'filing_approval' && r.parent_record_id === filing.id,
      )
      const offices = new Set(approvals.map((a) => a.actor_office))
      const required = Number(filing.payload.requiredApprovals)
      return {
        recordId: filing.id,
        required,
        approvals: approvals.length,
        distinctOffices: offices.size,
        approved: approvals.length >= required && offices.size >= required,
      }
    })
}

export async function recordRepresentation(
  actor: RepresentationActor,
  grievanceId: string,
  kind: RecordKind,
  payload: unknown,
  parentRecordId: string | null,
) {
  const parsed = RECORD_PAYLOAD_SCHEMAS[kind].safeParse(payload)
  if (!parsed.success) throw ApiError.fromZod(parsed.error)
  const data = parsed.data as Record<string, unknown>
  const needsParent = ['filing_approval', 'handoff_receipt', 'abandonment_review', 'adjudication_approval', 'adjudication_representation'].includes(kind)
  if (needsParent !== (parentRecordId !== null))
    throw ApiError.badRequest(
      needsParent ? 'This record answers a parent record.' : 'This record takes no parent record.',
    )

  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    if (['abandonment', 'beyond_control_exception', 'abandonment_review', 'adjudicability_finding', 'adjudication_approval', 'adjudication_representation'].includes(kind))
      await lockCaseDecisionReadSetIn(tx, actor, grievanceId)
    await requireGrievance(tx, actor, grievanceId, 'case:transition')
    const existing = await records(tx, actor, grievanceId)
    let office: string | null = null
    const refuse = async (
      code: string,
      message: string,
      status: 'conflict' | 'forbidden' = 'conflict',
    ) => {
      await persistAtomicAudit(
        tx,
        {
          organizationId: actor.organizationId,
          userId: actor.userId,
          action: `grievance_representation.${kind}`,
          resourceType: 'grievances',
          resourceId: grievanceId,
          details: { refused: code },
        },
        'failure',
      )
      throw status === 'forbidden'
        ? ApiError.forbidden(message)
        : ApiError.conflict(message, { code })
    }

    if (kind === 'policy_filing') {
      const selected = await selectedWorkflowRuleIn(tx, actor, grievanceId)
      const requiredOffices = selected?.ruleSet.workflow?.policyApprovalOffices
      if (!selected || !requiredOffices || requiredOffices.length < 2) {
        throw ApiError.conflict(
          'An adopted procedural rule must specify the policy filing approval offices.',
          { code: 'policy_approval_rule_required' },
        )
      }
      if (
        data.requiredApprovals !== undefined &&
        data.requiredApprovals !== requiredOffices.length
      ) {
        throw ApiError.conflict('The adopted rule determines the required approvals.', {
          code: 'policy_approval_count_mismatch',
        })
      }
      data.requiredApprovals = requiredOffices.length
      data.requiredOffices = requiredOffices
      data.ruleSetId = selected.ruleSet.id
      data.ruleSetVersion = selected.ruleSet.version
    }
    if (parentRecordId !== null) {
      const parent = existing.find((r) => r.id === parentRecordId)
      if (!parent) throw ApiError.notFound('Parent record')
      if (kind === 'filing_approval') {
        if (parent.record_kind !== 'policy_filing')
          await refuse('parent_not_approvable', 'Only a policy filing takes approvals.')
        if (parent.recorded_by === actor.userId)
          await refuse(
            'self_approval',
            'The requester cannot approve their own filing.',
            'forbidden',
          )
        office = await officeOf(tx, actor)
        if (!office)
          await refuse(
            'approver_holds_no_executive_office',
            'An approval needs a holder of an executive office.',
            'forbidden',
          )
        const requiredOffices = parent.payload.requiredOffices
        if (!Array.isArray(requiredOffices) || !requiredOffices.includes(office))
          await refuse(
            'office_not_required_by_policy',
            'This office is not an approval office in the adopted filing policy.',
            'forbidden',
          )
        const prior = existing.filter(
          (r) => r.record_kind === 'filing_approval' && r.parent_record_id === parentRecordId,
        )
        if (prior.some((r) => r.recorded_by === actor.userId))
          await refuse('already_approved', 'This approver has already approved.')
        if (prior.some((r) => r.actor_office === office))
          await refuse(
            'office_already_approved',
            'This office has already approved; the next approval must come from another office.',
          )
      } else if (kind === 'handoff_receipt') {
        if (parent.record_kind !== 'final_level_handoff')
          await refuse('parent_not_a_handoff', 'Only a final-level handoff takes a receipt.')
        if (parent.recorded_by === actor.userId)
          await refuse(
            'self_receipt',
            'The receipt must be acknowledged by someone other than the signatory.',
            'forbidden',
          )
        if (
          existing.some(
            (r) => r.record_kind === 'handoff_receipt' && r.parent_record_id === parentRecordId,
          )
        )
          await refuse('already_received', 'This handoff has already been acknowledged.')
      }
    }
    if (kind === 'final_level_handoff') {
      office = await officeOf(tx, actor)
      if (!office)
        await refuse(
          'signatory_holds_no_executive_office',
          'A final-level handoff is signed by a holder of an executive office.',
          'forbidden',
        )
      // The office title alone never signs for the union: the signatory names their explicit signing delegation.
      const signing = await signingDelegationRefusalIn(tx, actor, data.signingDelegationId)
      if (signing)
        await refuse(
          signing,
          'A final-level handoff is signed under the signatory\'s own live, accepted signing delegation from a current executive office.',
          'forbidden',
        )
    }
    if (kind === 'abandonment' && data.missedDeadlineId) {
      const [deadline] = await queryRows<{ id: string; past: boolean; open: boolean }>(
        tx,
        sql`SELECT id::text, due_date < now() AS past, status NOT IN ('completed','met') AS open
        FROM grievance_deadlines WHERE id = ${String(data.missedDeadlineId)}::uuid AND grievance_id = ${grievanceId}::uuid`,
      )
      if (!deadline)
        await refuse(
          'deadline_not_on_grievance',
          'The missed deadline is not a deadline of this grievance.',
        )
      else if (!deadline.past || !deadline.open)
        await refuse(
          'deadline_not_missed',
          'A missed-escalation finding needs a deadline that has passed without being met.',
        )
    }

    if (kind === 'beyond_control_exception' && data.affectedDeadlineId) {
      const [deadline] = await queryRows<{ id: string }>(
        tx,
        sql`SELECT id::text FROM grievance_deadlines
        WHERE id=${String(data.affectedDeadlineId)}::uuid AND grievance_id=${grievanceId}::uuid`,
      )
      if (!deadline)
        await refuse(
          'deadline_not_on_grievance',
          'The affected deadline is not a deadline of this grievance.',
        )
    }

    await prepareCaseDecisionIn(tx, actor, grievanceId, kind, data, parentRecordId, existing)

    const [row] = await queryRows<{ id: string; decision_sequence: string | null }>(
      tx,
      sql`INSERT INTO grievance_representation_records
      (organization_id, grievance_id, record_kind, parent_record_id, actor_office, payload, recorded_by)
      VALUES (${actor.organizationId}::uuid, ${grievanceId}::uuid, ${kind}, ${parentRecordId}::uuid, ${office}, ${JSON.stringify(data)}::jsonb, ${actor.userId})
      RETURNING id::text,decision_sequence::text AS decision_sequence`,
    )
    await persistAtomicAudit(tx, {
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: `grievance_representation.${kind}`,
      resourceType: 'grievances',
      resourceId: grievanceId,
      details: { recordId: row.id, parentRecordId, office, ...(['abandonment', 'beyond_control_exception', 'abandonment_review', 'adjudicability_finding', 'adjudication_approval', 'adjudication_representation'].includes(kind) ? { decision: data, decisionSequence: row.decision_sequence } : {}) },
    })
    const after = await records(tx, actor, grievanceId)
    return { recordId: row.id, kind, approvals: approvalState(after) }
  })
}

export async function readRepresentationRecords(actor: RepresentationActor, grievanceId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const source = await requireGrievance(tx, actor, grievanceId, 'case:read_internal')
    const all = await records(tx, actor, grievanceId)
    const handoffs = all
      .filter((r) => r.record_kind === 'final_level_handoff')
      .map((h) => ({
        recordId: h.id,
        received: all.some(
          (r) => r.record_kind === 'handoff_receipt' && r.parent_record_id === h.id,
        ),
      }))
    const canManage =
      (await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:transition' }))
        .effect === 'allow'
    const canAssemblePacket =
      (
        await decideCase(tx, {
          ...actor,
          caseId: grievanceId,
          action: 'case:export_sealed_evidence',
        })
      ).effect === 'allow'
    const office = await officeOf(tx, actor)
    const approvableRecordIds =
      canManage && office
        ? all
            .filter(
              (parent) =>
                parent.record_kind === 'policy_filing' &&
                parent.recorded_by !== actor.userId &&
                Array.isArray(parent.payload.requiredOffices) &&
                parent.payload.requiredOffices.includes(office) &&
                !all.some(
                  (row) =>
                    row.record_kind === 'filing_approval' &&
                    row.parent_record_id === parent.id &&
                    (row.recorded_by === actor.userId || row.actor_office === office),
                ),
            )
            .map((row) => row.id)
        : []
    const receivableRecordIds = canManage
      ? all
          .filter(
            (parent) =>
              parent.record_kind === 'final_level_handoff' &&
              parent.recorded_by !== actor.userId &&
              !all.some(
                (row) =>
                  row.record_kind === 'handoff_receipt' && row.parent_record_id === parent.id,
              ),
          )
          .map((row) => row.id)
      : []
    let currentFilingReadiness: { readyToFile: boolean; reasons: string[] } = {
      readyToFile: true,
      reasons: [],
    }
    try {
      await assertRepresentationReadyIn(tx, actor, {
        id: grievanceId,
        type: source.type,
        isGroupGrievance: source.isGroup,
      })
    } catch (error) {
      const known = [
        'group_not_ready_to_file',
        'policy_approval_rule_required',
        'current_policy_filing_required',
        'policy_approval_missing',
      ]
      if (
        !(error instanceof ApiError) ||
        error.code !== 'CONFLICT' ||
        !known.includes(String(error.details?.code))
      )
        throw error
      currentFilingReadiness = { readyToFile: false, reasons: [String(error.details?.code)] }
    }
    return {
      records: all,
      approvals: approvalState(all),
      handoffs,
      currentFilingReadiness,
      permissions: {
        canManage,
        canAssemblePacket,
        executiveOffice: office,
        canSignHandoff: canManage && office !== null,
        approvableRecordIds,
        receivableRecordIds,
      },
    }
  })
}

/** Filing gate called by the real create, convert and status routes inside their locked mutation transaction.
 * The caller has already established case authority. Approvals are rechecked against live memberships, never just
 * descriptive labels retained on old receipts. Draft creation and closure do not require new consent or approvals. */
export async function assertRepresentationReadyIn(
  tx: RLSTx,
  actor: RepresentationActor,
  grievance: { id: string; type: string; isGroupGrievance?: boolean | null },
) {
  if (grievance.isGroupGrievance === true || grievance.type === 'group') {
    const state = readiness(await participants(tx, actor, grievance.id))
    if (!state.readyToFile)
      throw ApiError.conflict('The group grievance is not ready to file.', {
        code: 'group_not_ready_to_file',
        reasons: state.reasons,
      })
  }
  if (grievance.type !== 'policy') return
  const selected = await selectedWorkflowRuleIn(tx, actor, grievance.id)
  const offices = selected?.ruleSet.workflow?.policyApprovalOffices
  if (!selected || !offices || offices.length < 2)
    throw ApiError.conflict('An adopted policy approval rule is required.', {
      code: 'policy_approval_rule_required',
    })
  const all = await records(tx, actor, grievance.id)
  const filing = all.filter((r) => r.record_kind === 'policy_filing').at(-1)
  if (
    !filing ||
    filing.payload.ruleSetId !== selected.ruleSet.id ||
    filing.payload.ruleSetVersion !== selected.ruleSet.version
  ) {
    throw ApiError.conflict('Record a policy filing under the applicable adopted rule.', {
      code: 'current_policy_filing_required',
    })
  }
  const approvals = all.filter(
    (r) =>
      r.record_kind === 'filing_approval' &&
      r.parent_record_id === filing.id &&
      r.recorded_by !== filing.recorded_by,
  )
  const seenUsers = new Set<string>()
  for (const office of offices) {
    let matched = false
    for (const approval of approvals) {
      if (approval.actor_office !== office || seenUsers.has(approval.recorded_by)) continue
      const live =
        (await liveMembershipRoleIn(tx, actor.organizationId, approval.recorded_by)) === office
      if (live) {
        seenUsers.add(approval.recorded_by)
        matched = true
        break
      }
    }
    if (!matched)
      throw ApiError.conflict(
        'Every required policy office must approve through a distinct current holder.',
        { code: 'policy_approval_missing', office },
      )
  }
}
