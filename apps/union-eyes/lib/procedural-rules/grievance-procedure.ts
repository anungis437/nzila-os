/**
 * Grievance procedural integration: the facts a grievance records for rule selection (binding), its procedural facts
 * (triggers, pauses, extensions, level hearings, level waivers), and the calculation that fills
 * `grievance_deadlines.calculated_due_date` with evidence — or raises a reviewable exception and writes no date.
 *
 * A computed deadline is written as SYSTEM_CALCULATED: it is a calculation from adopted rules, not a human confirmation, and
 * goes through the existing confirmation flow (lib/services/deadline-confirmation-service.ts) like any other calculated
 * deadline. A recalculation never moves a date a human has confirmed or overridden; a difference becomes an exception.
 *
 * Authority: the authority kernel decides per grievance (case:read_internal to read, case:transition to record facts or
 * calculate). A grievance the caller cannot read answers 404, whatever the reason.
 */
import { caseKindOf, loadProcedureParentIn, deadlineParentScope, deadlineTableOf, deadlineTableSql, parentValues, procedureParentScope, requireProcedureCaseIn, type ProcedureCaseActor } from './case-source';
import { AgreementSourceRecordSchema } from '@/lib/documents/agreement-source-contract';
import { verifyAdmittedAgreementSourceIn } from '@/lib/documents/agreement-target';
import { sql } from 'drizzle-orm';
import { ApiError } from '@/lib/api/errors';
import { decideCase } from '@/lib/authority/store/route-adapter';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { loadOrganizationTimeZone } from '@/lib/deadline-engine/organization-time-zone';
import { scheduleGrievanceDeadlineReminders } from '@/lib/deadline-engine/reminder-scheduler';
import { lockReminderPlanAuditIn } from '@/lib/deadline-engine/reminder-recovery';
import { isTerminalDeadlineStatus } from '@/lib/deadline-engine/deadline-semantics';
import { calculateProceduralDeadline, digestOf, type ProceduralEvidence } from './engine';
import { FACT_PAYLOAD_SCHEMAS, type FactKind, type ProcedureBindingInputSchema } from './definition-schema';
import { assertCaseAgreementEditionIn, assertCaseApplicabilityFactsIn } from './agreement-edition';
import { selectRuleSet } from './selection';
import { decideStageTransition, decisionMakerConflicts } from './stages';
import { loadRulesForSelectionIn, queryRows } from './store';
import type { ExtensionRecord, MatterFacts, PauseRecord, ProceduralException, TriggerFact } from './types';
import type { z } from 'zod';

export type ProcedureBindingInput = z.infer<typeof ProcedureBindingInputSchema>;

export type GrievanceProcedureActor = ProcedureCaseActor;

export interface GrievanceProcedureDeps {
  loadTimeZone: (organizationId: string) => Promise<{ timeZone: string }>;
}

const defaultDeps: GrievanceProcedureDeps = { loadTimeZone: loadOrganizationTimeZone };

export const PROCEDURAL_DEADLINE_TYPE_PREFIX = 'procedural:';

/** Lock and authorize one grievance. Unreadable → 404 (existence is not disclosed); readable but not permitted → 403. */
async function requireGrievance(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string, action: 'case:read_internal' | 'case:transition'): Promise<void> {
  await requireProcedureCaseIn(tx, actor, grievanceId, action);
}

interface BindingRow {
  id: string;
  agreement_id: string | null;
  regime: string | null;
  procedure_route: string | null;
  employer_ref: string | null;
  bargaining_group: string | null;
  classification: string | null;
  matter_category: string | null;
  reference_day: unknown;
  determinations: Record<string, boolean>;
}

interface FactRow {
  id: string;
  fact_kind: FactKind;
  payload: Record<string, unknown>;
  recorded_by: string;
  recorded_at: unknown;
  voided_at: unknown;
}

const dayText = (v: unknown) => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10));

export async function currentBinding(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string): Promise<BindingRow | null> {
  const [row] = await queryRows<BindingRow>(tx, sql`SELECT * FROM grievance_procedure_bindings
    WHERE ${procedureParentScope(actor, grievanceId)} AND superseded_at IS NULL`);
  return row ?? null;
}

export async function activeFacts(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string): Promise<FactRow[]> {
  return queryRows<FactRow>(tx, sql`SELECT id::text, fact_kind, payload, recorded_by, recorded_at, voided_at FROM grievance_procedural_facts
    WHERE ${procedureParentScope(actor, grievanceId)} AND voided_at IS NULL ORDER BY recorded_at, id`);
}

function matterOf(binding: BindingRow | null): MatterFacts {
  return {
    regime: binding?.regime ?? null,
    procedureRoute: binding?.procedure_route ?? null,
    employerId: binding?.employer_ref ?? null,
    bargainingGroup: binding?.bargaining_group ?? null,
    classification: binding?.classification ?? null,
    determinations: binding?.determinations ?? {},
  };
}

export async function selectionContext(tx: RLSTx, actor: GrievanceProcedureActor, binding: BindingRow | null) {
  const matter = matterOf(binding);
  const loaded = matter.regime && matter.procedureRoute ? await loadRulesForSelectionIn(tx, actor.organizationId, matter.regime, matter.procedureRoute) : { ruleSets: [], calendars: [] };
  return { matter, referenceDay: dayText(binding?.reference_day), ...loaded };
}

// ---------------------------------------------------------------------------------------------------------------------------

export async function recordProcedureBinding(actor: GrievanceProcedureActor, grievanceId: string, input: ProcedureBindingInput) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    await requireGrievance(tx, actor, grievanceId, 'case:transition');
    return recordProcedureBindingIn(tx, actor, grievanceId, input);
  });
}

/** Caller owns the case-creation/transition authority and transaction. */
export async function recordProcedureBindingIn(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string, input: ProcedureBindingInput) {
  await assertCaseApplicabilityFactsIn(tx, actor.organizationId, grievanceId, input.employerRef, caseKindOf(actor));
  if (input.agreementId) {
    const [agreement] = await queryRows<{ document_hash: string | null; source: unknown }>(tx, sql`SELECT document_hash, structured_data->'proceduralSource' AS source FROM collective_agreements WHERE id=${input.agreementId}::uuid AND organization_id=${actor.organizationId}::uuid FOR SHARE`);
    const source = AgreementSourceRecordSchema.safeParse(agreement?.source);
    if (!source.success || source.data.contentHash !== agreement.document_hash || !(await verifyAdmittedAgreementSourceIn(tx, actor.organizationId, input.agreementId, source.data))) throw ApiError.conflict('An admitted agreement source in this organization is required.');
  }
  if (input.referenceDay && input.regime && input.procedureRoute) {
    const { ruleSets } = await loadRulesForSelectionIn(tx, actor.organizationId, input.regime, input.procedureRoute);
    const selected = selectRuleSet(ruleSets, { regime: input.regime, procedureRoute: input.procedureRoute, employerId: input.employerRef,
      bargainingGroup: input.bargainingGroup, classification: input.classification, determinations: input.determinations }, input.referenceDay);
    if (selected.ok) await assertCaseAgreementEditionIn(tx, actor.organizationId, grievanceId, selected.ruleSet, input, caseKindOf(actor));
  }
  const prior = await currentBinding(tx, actor, grievanceId);
  if (prior) {
    await tx.execute(sql`UPDATE grievance_procedure_bindings SET superseded_by = ${actor.userId}, superseded_at = now()
      WHERE id = ${prior.id}::uuid AND organization_id = ${actor.organizationId}::uuid AND superseded_at IS NULL`);
  }
  const [row] = await queryRows<{ id: string }>(tx, sql`INSERT INTO grievance_procedure_bindings
    (organization_id, case_kind, claim_id, grievance_id, agreement_id, regime, procedure_route, employer_ref, bargaining_group, classification, matter_category, reference_day, determinations, recorded_by)
    VALUES (${actor.organizationId}::uuid, ${parentValues(actor, grievanceId)}, ${input.agreementId ?? null}::uuid, ${input.regime}, ${input.procedureRoute}, ${input.employerRef}, ${input.bargainingGroup},
      ${input.classification}, ${input.matterCategory}, ${input.referenceDay}::date, ${JSON.stringify(input.determinations)}::jsonb, ${actor.userId})
    RETURNING id::text`);
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.userId,
    action: 'grievance_procedure.bind',
    resourceType: caseKindOf(actor) === 'claim' ? 'claims' : 'grievances',
    resourceId: grievanceId,
    details: { bindingId: row.id, supersededBindingId: prior?.id ?? null, regime: input.regime, procedureRoute: input.procedureRoute },
  });
  await recalculateRecordedClocksIn(tx, actor, grievanceId);
  return { bindingId: row.id, supersededBindingId: prior?.id ?? null };
}

export type FactRecordResult = {
  factId: string;
  decisionMakerCheck: 'passed' | 'not_required' | 'unavailable';
  unavailableReason?: string;
};

export async function recordProceduralFact(actor: GrievanceProcedureActor, grievanceId: string, kind: FactKind, payload: unknown): Promise<FactRecordResult> {
  return withRLSContext({ organizationId: actor.organizationId }, tx => recordProceduralFactIn(tx, actor, grievanceId, kind, payload));
}
export async function recordProceduralFactIn(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string, kind: FactKind, payload: unknown): Promise<FactRecordResult> {
  const parsed = FACT_PAYLOAD_SCHEMAS[kind].safeParse(payload);
  if (!parsed.success) throw ApiError.fromZod(parsed.error);
  const data = parsed.data as Record<string, unknown>;
    await requireGrievance(tx, actor, grievanceId, 'case:transition');
    let check: FactRecordResult['decisionMakerCheck'] = 'not_required';
    let unavailableReason: string | undefined;

    // Empowered procedural decisions (an extension decision, an abeyance) need the same-case institutional mandate the
    // governing rule set names; the engine then only counts what such a decision recorded.
    if ((kind === 'extension' && data.decision) || (kind === 'pause' && data.kind === 'abeyance')) {
      const binding = await currentBinding(tx, actor, grievanceId);
      const ctx = await selectionContext(tx, actor, binding);
      const selected = ctx.referenceDay ? selectRuleSet(ctx.ruleSets, ctx.matter, ctx.referenceDay) : null;
      if (!selected?.ok) throw ApiError.conflict('No single adopted rule set governs this case; an empowered decision cannot be validated.', { code: selected ? selected.exception.code : 'missing_reference_day' });
      const requirement = kind === 'extension'
        ? selected.ruleSet.clocks.find((c) => c.key === data.clockKey)?.extension.decisionAuthority
        : selected.ruleSet.pauseGovernance?.abeyanceAuthority ?? undefined;
      if (!requirement) throw ApiError.conflict('The governing rule set names no empowered authority for this decision.', { code: 'decision_authority_not_defined' });
      const mandateId = kind === 'extension' ? (data.decision as { mandateId?: unknown }).mandateId : data.mandateId;
      // Loaded at the point of use: case-decisions depends on this module.
      const { requireDecisionMandateIn } = await import('@/lib/representation-workflows/case-decisions');
      await requireDecisionMandateIn(tx, { userId: actor.userId, organizationId: actor.organizationId }, grievanceId, actor.userId, mandateId, requirement);
    }

    if (kind === 'level_hearing' || kind === 'level_waiver') {
      const binding = await currentBinding(tx, actor, grievanceId);
      const ctx = await selectionContext(tx, actor, binding);
      const selected = ctx.referenceDay ? selectRuleSet(ctx.ruleSets, ctx.matter, ctx.referenceDay) : null;
      if (kind === 'level_waiver') {
        // Eliminating a level is a governed decision: it needs the governing rule set to permit it.
        if (!selected?.ok) throw ApiError.conflict('No single adopted rule set governs this grievance; a level waiver cannot be validated.', { code: selected ? selected.exception.code : 'missing_reference_day' });
        const decision = decideStageTransition(selected.ruleSet, String(data.fromStageKey), String(data.toStageKey), {
          waiver: { unionPartyRef: String(data.unionPartyRef), employerPartyRef: String(data.employerPartyRef), agreedOnDay: String(data.agreedOnDay) },
        });
        if (!decision.ok || decision.kind !== 'waive_intermediate') {
          throw ApiError.conflict(decision.ok ? 'This transition does not skip a level.' : decision.message, { code: decision.ok ? 'not_a_waiver' : decision.code });
        }
      } else if (!selected?.ok) {
        check = 'unavailable';
        unavailableReason = selected ? selected.exception.code : 'missing_reference_day';
      } else if (selected.ruleSet.distinctDecisionMakerPerLevel) {
        const hearings = (await activeFacts(tx, actor, grievanceId))
          .filter((f) => f.fact_kind === 'level_hearing')
          .map((f) => ({ stageKey: String(f.payload.stageKey), employerDecisionMakerRef: String(f.payload.employerDecisionMakerRef) }));
        hearings.push({ stageKey: String(data.stageKey), employerDecisionMakerRef: String(data.employerDecisionMakerRef) });
        const conflicts = decisionMakerConflicts(selected.ruleSet, hearings);
        if (conflicts.length > 0) {
          await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId, action: 'grievance_procedure.fact.level_hearing', resourceType: caseKindOf(actor) === 'claim' ? 'claims' : 'grievances', resourceId: grievanceId, details: { refused: 'decision_maker_conflict', conflicts } }, 'failure');
          throw ApiError.conflict('The same employer decision-maker cannot hear this grievance at more than one level under the governing rules.', { code: 'decision_maker_conflict', conflicts });
        }
        check = 'passed';
      }
    }

    const [row] = await queryRows<{ id: string }>(tx, sql`INSERT INTO grievance_procedural_facts (organization_id, case_kind, claim_id, grievance_id, fact_kind, payload, recorded_by)
      VALUES (${actor.organizationId}::uuid, ${parentValues(actor, grievanceId)}, ${kind}, ${JSON.stringify(data)}::jsonb, ${actor.userId}) RETURNING id::text`);
    await persistAtomicAudit(tx, {
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: `grievance_procedure.fact.${kind}`,
      resourceType: caseKindOf(actor) === 'claim' ? 'claims' : 'grievances',
      resourceId: grievanceId,
      details: { factId: row.id, payloadDigest: digestOf(data) },
    });
    await recalculateRecordedClocksIn(tx, actor, grievanceId);
    return { factId: row.id, decisionMakerCheck: check, ...(unavailableReason ? { unavailableReason } : {}) };
}

export async function voidProceduralFact(actor: GrievanceProcedureActor, grievanceId: string, factId: string, reason: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    await requireGrievance(tx, actor, grievanceId, 'case:transition');
    const updated = await queryRows<{ id: string }>(tx, sql`UPDATE grievance_procedural_facts SET voided_by = ${actor.userId}, voided_at = now(), void_reason = ${reason}
      WHERE id = ${factId}::uuid AND ${procedureParentScope(actor, grievanceId)} AND voided_at IS NULL RETURNING id::text`);
    if (!updated[0]) throw ApiError.notFound('Procedural fact');
    await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId, action: 'grievance_procedure.fact.void', resourceType: caseKindOf(actor) === 'claim' ? 'claims' : 'grievances', resourceId: grievanceId, details: { factId, reason } });
    await recalculateRecordedClocksIn(tx, actor, grievanceId);
    return { factId, voided: true };
  });
}

export async function readGrievanceProcedure(actor: GrievanceProcedureActor, grievanceId: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    const parent = await requireProcedureCaseIn(tx, actor, grievanceId, 'case:read_internal');
    const primaryArchived = parent.kind === 'claim' && parent.governedFormalMirror;
    const canManage = !primaryArchived && (await decideCase(tx, { ...actor, caseId: grievanceId, action: 'case:transition' })).effect === 'allow';
    const binding = await currentBinding(tx, actor, grievanceId);
    const facts = await queryRows<FactRow & { voided_by: string | null; void_reason: string | null }>(tx, sql`SELECT id::text, fact_kind, payload, recorded_by, recorded_at, voided_at, voided_by, void_reason
      FROM grievance_procedural_facts WHERE ${procedureParentScope(actor, grievanceId)} ORDER BY recorded_at, id`);
    const exceptions = await queryRows<Record<string, unknown>>(tx, sql`SELECT id::text, clock_key, codes, evidence_digest, status, raised_at, resolved_by, resolved_at, resolution
      FROM grievance_procedural_exceptions WHERE ${procedureParentScope(actor, grievanceId)} ORDER BY raised_at DESC, id`);
    const deadlines = await queryRows<Record<string, unknown>>(tx, sql`SELECT id::text, deadline_type, due_date, calculated_due_date, confirmation_status, status, calculation_provenance->>'evidenceDigest' AS evidence_digest
      FROM ${deadlineTableSql(actor)} WHERE ${deadlineParentScope(actor, grievanceId)} AND deadline_type LIKE ${PROCEDURAL_DEADLINE_TYPE_PREFIX + '%'} ORDER BY created_at, id`);
    return { binding: binding ? { ...binding, reference_day: dayText(binding.reference_day) } : null, facts, exceptions, deadlines, permissions: { canManage, primaryArchived } };
  });
}

export type ComputeOutcome =
  | { status: 'computed'; deadlineId: string; dueDay: string; dueAt: string; written: 'created' | 'recalculated' | 'unchanged'; evidence: ProceduralEvidence }
  | { status: 'exception'; exceptionId: string; exceptions: Array<{ code: string; message: string; detail?: Record<string, unknown> }>; evidence: ProceduralEvidence };

interface DeadlineRow {
  id: string;
  status: string;
  confirmation_status: string;
  override_due_date: unknown;
  evidence_digest: string | null;
  calculated_due_date: unknown;
  calculation_provenance: unknown;
}

async function holdPendingRemindersIn(tx: RLSTx, actor: GrievanceProcedureActor, deadlineId: string, reason: string) {
  // Phase-zero claim/recovery also takes the audit lock before a queue row.
  await lockReminderPlanAuditIn(tx, actor.organizationId);
  const cancelled = await queryRows<{ id: string }>(tx, sql`UPDATE deadline_reminders SET status = 'cancelled', cancelled_reason = ${reason}, lease_owner = NULL, lease_expires_at = NULL
    WHERE organization_id = ${actor.organizationId}::uuid AND source_table = ${deadlineTableOf(actor)} AND source_deadline_id = ${deadlineId}::uuid
      AND status IN ('pending','claimed') RETURNING id::text`);
  if (cancelled.length) await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId,
    action: 'grievance_procedure.reminders.retire', resourceType: deadlineTableOf(actor), resourceId: deadlineId,
    details: { reason, reminderIds: cancelled.map(row => row.id) } });
}

async function raiseException(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string, clockKey: string, exceptions: Array<{ code: string; message: string; detail?: Record<string, unknown> }>, evidence: ProceduralEvidence): Promise<ComputeOutcome> {
  const digest = digestOf({ exceptions, evidence });
  const [open] = await queryRows<{ id: string; evidence_digest: string }>(tx, sql`SELECT id::text, evidence_digest FROM grievance_procedural_exceptions
    WHERE ${procedureParentScope(actor, grievanceId)} AND clock_key = ${clockKey} AND status = 'open'`);
  if (open && open.evidence_digest === digest) return { status: 'exception', exceptionId: open.id, exceptions, evidence };
  if (open) {
    await tx.execute(sql`UPDATE grievance_procedural_exceptions SET status = 'superseded', resolved_by = ${actor.userId}, resolved_at = now(), resolution = 'superseded by a later calculation'
      WHERE id = ${open.id}::uuid AND organization_id = ${actor.organizationId}::uuid AND status = 'open'`);
  }
  const codes = `{${exceptions.map((e) => e.code).join(',')}}`;
  const [row] = await queryRows<{ id: string }>(tx, sql`INSERT INTO grievance_procedural_exceptions (organization_id, case_kind, claim_id, grievance_id, clock_key, codes, evidence, evidence_digest, raised_by)
    VALUES (${actor.organizationId}::uuid, ${parentValues(actor, grievanceId)}, ${clockKey}, ${codes}::text[], ${JSON.stringify({ exceptions, evidence })}::jsonb, ${digest}, ${actor.userId}) RETURNING id::text`);
  await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId, action: 'grievance_procedure.exception.raise', resourceType: caseKindOf(actor) === 'claim' ? 'claims' : 'grievances', resourceId: grievanceId, details: { exceptionId: row.id, clockKey, codes: exceptions.map((e) => e.code) } });
  return { status: 'exception', exceptionId: row.id, exceptions, evidence };
}

/**
 * Calculates one clock for a grievance from its recorded facts and the adopted rules, and writes the result: a
 * SYSTEM_CALCULATED grievance deadline with `calculated_due_date` and the evidence in `calculation_provenance`, or an open
 * reviewable exception (no date).
 */
export async function computeGrievanceDeadline(actor: GrievanceProcedureActor, grievanceId: string, clockKey: string, deps: GrievanceProcedureDeps = defaultDeps): Promise<ComputeOutcome> {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    await requireGrievance(tx, actor, grievanceId, 'case:transition');
    return computeGrievanceDeadlineIn(tx, actor, grievanceId, clockKey, deps);
  });
}

/** Same transaction as the authorized case mutation. Callers must lock and authorize the grievance first. */
export async function computeGrievanceDeadlineIn(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string, clockKey: string, deps: GrievanceProcedureDeps = defaultDeps): Promise<ComputeOutcome> {
  await requireProcedureCaseIn(tx, actor, grievanceId, 'case:transition');
  const { timeZone } = await deps.loadTimeZone(actor.organizationId);
  const binding = await currentBinding(tx, actor, grievanceId);
  const ctx = await selectionContext(tx, actor, binding);
  const facts = await activeFacts(tx, actor, grievanceId);
  const triggers: TriggerFact[] = facts.filter((f) => f.fact_kind === 'trigger').map((f) => f.payload as unknown as TriggerFact);
  const pauses: PauseRecord[] = facts.filter((f) => f.fact_kind === 'pause').map((f) => ({ id: f.id, ...(f.payload as Omit<PauseRecord, 'id'>) }));
  const extensions: ExtensionRecord[] = facts
    .filter((f) => f.fact_kind === 'extension' && f.payload.clockKey === clockKey)
    .map((f) => {
      const { clockKey: _clock, ...rest } = f.payload as Record<string, unknown>;
      return { id: f.id, ...(rest as Omit<ExtensionRecord, 'id'>) };
    });

  const selected = ctx.referenceDay ? selectRuleSet(ctx.ruleSets, ctx.matter, ctx.referenceDay) : null;
  let editionProblem: ProceduralException | undefined;
  if (selected?.ok) {
    try {
      await assertCaseAgreementEditionIn(tx, actor.organizationId, grievanceId, selected.ruleSet,
        { employerRef: binding?.employer_ref ?? null, referenceDay: ctx.referenceDay, agreementId: binding?.agreement_id ?? null }, caseKindOf(actor));
    } catch (error) {
      if (!(error instanceof ApiError) || !['CONFLICT', 'NOT_FOUND'].includes(error.code)) throw error;
      editionProblem = { code: 'agreement_source_requires_review', message: error.message,
        detail: { cause: error.details?.code ?? error.code } };
    }
  }
  const calculation = calculateProceduralDeadline({
    caseSource: { kind: caseKindOf(actor), publicId: grievanceId, organizationId: actor.organizationId, bindingId: binding?.id ?? null, factIds: facts.map(f => f.id) },
    ruleSets: ctx.ruleSets,
    holidayCalendars: ctx.calendars,
    matter: ctx.matter,
    referenceDay: ctx.referenceDay,
    clockKey,
    triggers,
    pauses,
    extensions,
    timeZone,
  });
  const result = editionProblem ? { status: 'exception' as const, exceptions: [editionProblem], evidence: calculation.evidence } : calculation;
  const [transferReview] = await queryRows<{ id: string; evidence: { exceptions: Array<{ code: string; message: string; detail?: Record<string, unknown> }> } }>(tx, sql`SELECT id::text,evidence FROM grievance_procedural_exceptions WHERE ${procedureParentScope(actor, grievanceId)} AND clock_key=${clockKey} AND status='open' AND 'confirmed_parent_deadline_transfer_requires_review'=ANY(codes)`);
  if (transferReview) return { status: 'exception', exceptionId: transferReview.id, exceptions: transferReview.evidence.exceptions, evidence: result.evidence };

  const deadlineType = `${PROCEDURAL_DEADLINE_TYPE_PREFIX}${clockKey}`;
  const [existing] = await queryRows<DeadlineRow>(tx, sql`SELECT id::text, status, confirmation_status, override_due_date, calculated_due_date, calculation_provenance, calculation_provenance->>'evidenceDigest' AS evidence_digest
    FROM ${deadlineTableSql(actor)} WHERE ${deadlineParentScope(actor, grievanceId)} AND deadline_type = ${deadlineType} AND superseded_at IS NULL
    ORDER BY created_at DESC, id LIMIT 1`);
  const live = existing && !isTerminalDeadlineStatus(existing.status) ? existing : undefined;

  if (result.status === 'exception') {
    const exceptions: ProceduralException[] = result.exceptions.map((e) => (live ? { ...e, detail: { ...(e.detail ?? {}), standingDeadlineId: live.id } } : e));
    if (live && live.confirmation_status === 'SYSTEM_CALCULATED' && live.override_due_date === null) await holdPendingRemindersIn(tx, actor, live.id, 'procedural_review_required');
    return raiseException(tx, actor, grievanceId, clockKey, exceptions, result.evidence);
  }

  const resolveOpen = async () => {
    return queryRows<{ id: string }>(tx, sql`UPDATE grievance_procedural_exceptions SET status = 'superseded', resolved_by = ${actor.userId}, resolved_at = now(), resolution = 'superseded by a computed deadline'
      WHERE ${procedureParentScope(actor, grievanceId)} AND clock_key IN (${clockKey},'case_applicability') AND status = 'open' RETURNING id::text`);
  };
  const provenance = JSON.stringify(result.evidence);
  const audit = (deadlineId: string, written: string) =>
    persistAtomicAudit(tx, {
      organizationId: actor.organizationId,
      userId: actor.userId,
      action: 'grievance_procedure.deadline.calculate',
      resourceType: deadlineTableOf(actor),
      resourceId: deadlineId,
      details: { grievanceId, clockKey, dueAt: result.dueAt, written, ...(written === 'recalculated' ? { previousCalculation: live?.calculation_provenance, previousCalculatedDueDate: live?.calculated_due_date } : {}), evidenceDigest: result.evidence.evidenceDigest, ruleSetId: result.evidence.ruleSet?.id, legal_calculation_claimed: false },
    });

  if (live && live.evidence_digest === result.evidence.evidenceDigest) {
    const resolved = await resolveOpen();
    if (resolved.length) await scheduleGrievanceDeadlineReminders({ sourceDeadlineId: live.id, grievanceId, sourceTable: deadlineTableOf(actor), organizationId: actor.organizationId, dueDate: new Date(result.dueAt), reminderOffsetsInDays: [7, 3, 1], timezone: timeZone, actor: { type: 'user', id: actor.userId } }, tx);
    return { status: 'computed', deadlineId: live.id, dueDay: result.dueDay, dueAt: result.dueAt, written: 'unchanged', evidence: result.evidence };
  }
  if (live && (live.confirmation_status !== 'SYSTEM_CALCULATED' || live.override_due_date !== null)) {
    // A human has confirmed or overridden this deadline: never move it. A different calculation is for a reviewer.
    return raiseException(tx, actor, grievanceId, clockKey, [{
      code: 'confirmed_deadline_differs',
      message: 'A recalculation differs from a deadline a person has confirmed or overridden; a reviewer must decide.',
      detail: { standingDeadlineId: live.id, recalculatedDueAt: result.dueAt },
    }], result.evidence);
  }
  if (live) {
    await holdPendingRemindersIn(tx, actor, live.id, 'procedural_recalculation');
    await tx.execute(sql`UPDATE ${deadlineTableSql(actor)} SET due_date = ${result.dueAt}::timestamptz, calculated_due_date = ${result.dueAt}::timestamptz,
        calculation_provenance = ${provenance}::jsonb, updated_at = now()
      WHERE id = ${live.id}::uuid AND confirmation_status = 'SYSTEM_CALCULATED' AND override_due_date IS NULL`);
    await resolveOpen();
    await audit(live.id, 'recalculated');
    await scheduleGrievanceDeadlineReminders({ sourceDeadlineId: live.id, grievanceId, sourceTable: deadlineTableOf(actor), organizationId: actor.organizationId, dueDate: new Date(result.dueAt), reminderOffsetsInDays: [7, 3, 1], timezone: timeZone, actor: { type: 'user', id: actor.userId } }, tx);
    return { status: 'computed', deadlineId: live.id, dueDay: result.dueDay, dueAt: result.dueAt, written: 'recalculated', evidence: result.evidence };
  }
  const clock = result.evidence.clock!;
  const [row] = caseKindOf(actor) === 'claim'
    ? await queryRows<{ id: string }>(tx, sql`INSERT INTO claim_deadlines
      (claim_id,organization_id,deadline_name,deadline_type,event_date,original_deadline,due_date,status,confirmation_status,calculated_due_date,calculation_provenance,reminder_days)
      VALUES (${grievanceId}::uuid,${actor.organizationId}::uuid,${`${clock.kind}: ${clock.sourceClause}`.slice(0,255)},${deadlineType},now(),${result.dueAt}::timestamptz,${result.dueAt}::timestamptz,'pending','SYSTEM_CALCULATED',${result.dueAt}::timestamptz,${provenance}::jsonb,ARRAY[7,3,1]) RETURNING id::text`)
    : await queryRows<{ id: string }>(tx, sql`INSERT INTO grievance_deadlines
      (grievance_id,deadline_type,description,due_date,status,confirmation_status,calculated_due_date,calculation_provenance,reminder_days)
      VALUES (${grievanceId}::uuid,${deadlineType},${`${clock.kind}: ${clock.sourceClause}`.slice(0,500)},${result.dueAt}::timestamptz,'pending','SYSTEM_CALCULATED',${result.dueAt}::timestamptz,${provenance}::jsonb,ARRAY[7,3,1]) RETURNING id::text`);
  await resolveOpen();
  await audit(row.id, 'created');
  await scheduleGrievanceDeadlineReminders({ sourceDeadlineId: row.id, grievanceId, sourceTable: deadlineTableOf(actor), organizationId: actor.organizationId, dueDate: new Date(result.dueAt), reminderOffsetsInDays: [7, 3, 1], timezone: timeZone, actor: { type: 'user', id: actor.userId } }, tx);
  return { status: 'computed', deadlineId: row.id, dueDay: result.dueDay, dueAt: result.dueAt, written: 'created', evidence: result.evidence };
}

export async function resolveProceduralException(actor: GrievanceProcedureActor, grievanceId: string, exceptionId: string, resolution: string) {
  return withRLSContext({ organizationId: actor.organizationId }, async (tx) => {
    await requireGrievance(tx, actor, grievanceId, 'case:transition');
    const updated = await queryRows<{ id: string }>(tx, sql`UPDATE grievance_procedural_exceptions SET status = 'resolved', resolved_by = ${actor.userId}, resolved_at = now(), resolution = ${resolution}
      WHERE id = ${exceptionId}::uuid AND ${procedureParentScope(actor, grievanceId)} AND status = 'open' RETURNING id::text`);
    if (!updated[0]) throw ApiError.notFound('Open procedural exception');
    await persistAtomicAudit(tx, { organizationId: actor.organizationId, userId: actor.userId, action: 'grievance_procedure.exception.resolve', resourceType: caseKindOf(actor) === 'claim' ? 'claims' : 'grievances', resourceId: grievanceId, details: { exceptionId } });
    return { exceptionId, status: 'resolved' as const };
  });
}

/** Select the authoritative adopted version for an operational action. Missing applicability is an explicit refusal. */
export async function selectedWorkflowRuleIn(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string) {
  const binding = await currentBinding(tx, actor, grievanceId);
  if (!binding) return null;
  const ctx = await selectionContext(tx, actor, binding);
  if (!ctx.referenceDay) throw ApiError.conflict('Record the procedural reference day before proceeding.', { code: 'missing_reference_day' });
  const selection = selectRuleSet(ctx.ruleSets, ctx.matter, ctx.referenceDay);
  if (!selection.ok) throw ApiError.conflict(selection.exception.message, { code: selection.exception.code });
  await assertCaseAgreementEditionIn(tx, actor.organizationId, grievanceId, selection.ruleSet,
    { employerRef: binding.employer_ref, referenceDay: ctx.referenceDay, agreementId: binding.agreement_id }, caseKindOf(actor));
  return { ruleSet: selection.ruleSet, binding };
}

/** Fact/binding corrections refresh existing procedural clocks and clocks whose evidenced trigger is present. Legacy
 * deadlines are never selected. Old calculation provenance is retained in the mandatory immutable audit on each change. */
async function recalculateRecordedClocksIn(tx: RLSTx, actor: GrievanceProcedureActor, grievanceId: string) {
  const binding = await currentBinding(tx, actor, grievanceId);
  const ctx = await selectionContext(tx, actor, binding);
  const prior = await queryRows<{ deadline_type: string }>(tx, sql`SELECT DISTINCT deadline_type FROM ${deadlineTableSql(actor)}
    WHERE ${deadlineParentScope(actor, grievanceId)} AND deadline_type LIKE ${PROCEDURAL_DEADLINE_TYPE_PREFIX + '%'} AND superseded_at IS NULL`);
  const keys = new Set(prior.map(row => row.deadline_type.slice(PROCEDURAL_DEADLINE_TYPE_PREFIX.length)));
  const selected = ctx.referenceDay ? selectRuleSet(ctx.ruleSets, ctx.matter, ctx.referenceDay) : null;
  if (selected?.ok) {
    const triggers = new Set((await activeFacts(tx, actor, grievanceId)).filter(f => f.fact_kind === 'trigger').map(f => f.payload.event));
    for (const clock of selected.ruleSet.clocks) if (triggers.has(clock.triggerEvent)) keys.add(clock.key);
  }
  for (const key of keys) await computeGrievanceDeadlineIn(tx, actor, grievanceId, key);
}

/** Accepted member intake is preserved when source/applicability facts are unknown. This is called ONLY inside
 * the freshly-created claim's authorized/audited transaction; it writes no invented trigger or legal deadline. */
export async function recordIntakeProcedureReviewIn(tx: RLSTx, actor: GrievanceProcedureActor, claimId: string) {
  const primaryActor = { ...actor, caseKind: 'claim' as const };
  await loadProcedureParentIn(tx, actor.organizationId, claimId, 'claim');
  const { timeZone } = await loadOrganizationTimeZone(actor.organizationId);
  const calculation = calculateProceduralDeadline({ caseSource: { kind: 'claim', publicId: claimId, organizationId: actor.organizationId, bindingId: null, factIds: [] }, ruleSets: [], holidayCalendars: [], matter: { regime: null, procedureRoute: null, employerId: null, bargainingGroup: null, classification: null, determinations: {} }, referenceDay: null, clockKey: 'case_applicability', triggers: [], pauses: [], extensions: [], timeZone });
  return raiseException(tx, primaryActor, claimId, 'case_applicability', [{ code: 'missing_matter_fact', message: 'A case handler must review the applicable source, reference date and evidenced procedural facts. Intake was accepted; no procedural deadline has been calculated.' }], calculation.evidence);
}

/** Existing governed claim→formal bridge only: preserve originals, revalidate inputs and write explicit copy provenance.
 * This transfers recorded facts, never consent, approval authority or a human-confirmed deadline. */
export async function transferPrimaryProcedureIn(tx: RLSTx, actor: GrievanceProcedureActor, caseId: string, suppliedBinding?: ProcedureBindingInput, suppliedFacts: Array<{ kind: FactKind; payload: unknown }> = []) {
  const primary = { ...actor, caseKind: 'claim' as const }; const formal = { ...actor, caseKind: 'grievance' as const };
  await requireProcedureCaseIn(tx, primary, caseId, 'case:read_internal');
  await requireProcedureCaseIn(tx, formal, caseId, 'case:transition');
  const binding = await currentBinding(tx, primary, caseId);
  const input = suppliedBinding ?? (binding ? { agreementId: binding.agreement_id, regime: binding.regime, procedureRoute: binding.procedure_route, employerRef: binding.employer_ref, bargainingGroup: binding.bargaining_group, classification: binding.classification, matterCategory: binding.matter_category, referenceDay: dayText(binding.reference_day), determinations: binding.determinations } : undefined);
  const bound = input ? await recordProcedureBindingIn(tx, formal, caseId, input) : null;
  const facts = suppliedFacts.length ? suppliedFacts.map(f => ({ ...f, originalId: null as string | null })) : (await activeFacts(tx, primary, caseId)).map(f => ({ kind: f.fact_kind, payload: f.payload, originalId: f.id as string | null }));
  const copied = [];
  for (const fact of facts) { const result = await recordProceduralFactIn(tx, formal, caseId, fact.kind, fact.payload); copied.push({ originalClaimFactId: fact.originalId, formalFactId: result.factId, kind: fact.kind }); }
  const standing = await queryRows<{ id: string; deadline_type: string; due_date: unknown; confirmation_status: string; calculation_provenance: unknown }>(tx, sql`SELECT id::text,deadline_type,due_date,confirmation_status,calculation_provenance FROM claim_deadlines WHERE claim_id=${caseId}::uuid AND organization_id=${actor.organizationId}::uuid
    AND deadline_type LIKE 'procedural:%' AND confirmation_status IN('HUMAN_CONFIRMED','OVERRIDDEN') AND superseded_at IS NULL AND status NOT IN('completed','met','waived','cancelled','superseded')`);
  for (const original of standing) {
    const clockKey = original.deadline_type.slice(PROCEDURAL_DEADLINE_TYPE_PREFIX.length);
    const derived = await computeGrievanceDeadlineIn(tx, formal, caseId, clockKey);
    await raiseException(tx, formal, caseId, clockKey, [{ code: 'confirmed_parent_deadline_transfer_requires_review', message: 'A human-confirmed primary deadline remains on the original record. Review its relationship to the formal calculation; its confirmation was not transferred.', detail: { originalSource: 'claim_deadlines', originalDeadlineId: original.id, originalDueDate: String(original.due_date), originalConfirmationStatus: original.confirmation_status, originalCalculation: original.calculation_provenance } }], derived.evidence);
    if (derived.status === 'computed') await holdPendingRemindersIn(tx, formal, derived.deadlineId, 'confirmed_primary_deadline_requires_review');
  }
  await persistAtomicAudit(tx, { ...actor, action: 'grievance_procedure.formalization.transfer', resourceType: 'grievances', resourceId: caseId,
    details: { originalSource: 'claims', originalClaimId: caseId, originalBindingId: suppliedBinding ? null : binding?.id ?? null, formalBindingId: bound?.bindingId ?? null, explicitFormalBinding: Boolean(suppliedBinding), explicitFormalFacts: suppliedFacts.length > 0, facts: copied, consentTransferred: false, approvalsTransferred: false, confirmationsTransferred: false } });
  return { bindingId: bound?.bindingId ?? null, copiedFacts: copied.length };
}
