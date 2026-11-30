/** Connect real grievance mutations to adopted procedural data. No receipt is inferred from a lifecycle status:
 * clocks read the separate recorded trigger facts, and missing facts produce reviewable exceptions. */
import { assertDispositionActionIn, assertAdjudicationReadyIn, dispositionActionFor, type DispositionBasis } from '@/lib/representation-workflows/case-decisions';
import { caseKindOf, loadProcedureParentIn } from './case-source';
import { sql } from 'drizzle-orm';
import { ApiError } from '@/lib/api/errors';
import type { RLSTx } from '@/lib/db/with-rls-context';
import { assertRepresentationReadyIn } from '@/lib/representation-workflows/service';
import { activeFacts, computeGrievanceDeadlineIn, selectedWorkflowRuleIn, type GrievanceProcedureActor, type ComputeOutcome } from './grievance-procedure';
import { decideStageTransition } from './stages';
import { queryRows } from './store';

const DRAFT = new Set(['draft', 'new']);
const TERMINAL = new Set(['settled', 'withdrawn', 'denied', 'closed', 'closed_no_case']);

export interface WorkflowGrievance {
  id: string;
  status: string;
  type: string;
  isGroupGrievance?: boolean | null;
}

export interface CaseProcedurePreparation {
  allowed: boolean;
  mode: 'legacy' | 'adopted' | 'draft_or_closure';
  calculations: ComputeOutcome[];
  refusal?: string;
  ruleSet?: { id: string; version: number; sourceId: string };
  stages?: { from: string; to: string };
}

export async function prepareGrievanceWorkflowIn(
  tx: RLSTx, actor: GrievanceProcedureActor, grievance: WorkflowGrievance, targetStatus: string,
  decision: { dispositionReviewId?: string | null; dispositionBasis?: DispositionBasis } = {},
): Promise<CaseProcedurePreparation> {
  if (caseKindOf(actor) === 'grievance') {
    const action = dispositionActionFor(grievance.status, targetStatus, decision.dispositionBasis);
    if (action) await assertDispositionActionIn(tx, actor, grievance.id, action, decision.dispositionReviewId ?? null);
    if (targetStatus === 'arbitration') await assertAdjudicationReadyIn(tx, actor, grievance.id);
  }
  // Closure remains a separate human action after any applicable documentary review; missing filing consent is not a closure veto.
  if (targetStatus === 'draft' || TERMINAL.has(targetStatus) || (caseKindOf(actor) === 'claim' && ['resolved','rejected'].includes(targetStatus))) return { allowed: true, mode: 'draft_or_closure', calculations: [] };
  const filing = DRAFT.has(grievance.status) || grievance.status === 'converted';
  if (filing && caseKindOf(actor) === 'grievance') await assertRepresentationReadyIn(tx, actor, grievance);
  const selected = await selectedWorkflowRuleIn(tx, actor, grievance.id);
  if (!selected) {
    const [adopted] = await queryRows<{ id: string }>(tx, sql`SELECT id::text FROM procedural_rule_sets
      WHERE organization_id = ${actor.organizationId}::uuid AND status = 'adopted' LIMIT 1`);
    if (adopted) throw ApiError.conflict('Record procedural applicability before this grievance proceeds.', { code: 'procedure_binding_required' });
    return { allowed: true, mode: 'legacy', calculations: [] };
  }
  const { ruleSet, binding } = selected;
  const workflow = ruleSet.workflow;
  if (!workflow) throw ApiError.conflict('The adopted rule requires a reviewed operational workflow mapping.', { code: 'procedure_workflow_required' });
  const targetStage = workflow.statusStages[targetStatus];
  if (!targetStage) throw ApiError.conflict('The adopted rule does not map this case status to a procedural stage.', { code: 'procedure_status_not_mapped', targetStatus });
  const priorStage = workflow.statusStages[grievance.status];
  const firstStage = [...ruleSet.stages].sort((a, b) => a.level - b.level)[0].key;
  const fromStage = filing ? firstStage : priorStage;
  if (!fromStage) throw ApiError.conflict('The current case status has no adopted procedural stage.', { code: 'procedure_current_stage_missing' });
  if (fromStage !== targetStage) {
    const facts = await activeFacts(tx, actor, grievance.id);
    const waiver = facts.find(f => f.fact_kind === 'level_waiver' && f.payload.fromStageKey === fromStage && f.payload.toStageKey === targetStage);
    const transition = decideStageTransition(ruleSet, fromStage, targetStage, {
      matterCategory: binding.matter_category,
      waiver: waiver ? { unionPartyRef: String(waiver.payload.unionPartyRef), employerPartyRef: String(waiver.payload.employerPartyRef), agreedOnDay: String(waiver.payload.agreedOnDay) } : null,
    });
    if (!transition.ok) throw ApiError.conflict(transition.message, { code: transition.code });
    if (grievance.type === 'policy' && filing && (!ruleSet.stages.find(s => s.key === targetStage)?.isFinal || transition.kind !== 'direct_route')) {
      throw ApiError.conflict('The adopted policy filing must route directly to the final level.', { code: 'policy_final_level_required' });
    }
  } else if (grievance.type === 'policy' && filing && !ruleSet.stages.find(s => s.key === targetStage)?.isFinal) {
    throw ApiError.conflict('The adopted policy filing must route to the final level.', { code: 'policy_final_level_required' });
  }
  const clocks = workflow.statusClocks[targetStatus];
  if (!clocks) throw ApiError.conflict('The adopted workflow must explicitly name its clocks, including an empty list if none apply.', { code: 'procedure_status_clocks_missing' });
  const calculations: ComputeOutcome[] = [];
  for (const clockKey of clocks) calculations.push(await computeGrievanceDeadlineIn(tx, actor, grievance.id, clockKey));
  // The caller returns a conflict without changing status, so raised exceptions and their audit persist for review.
  return { allowed: calculations.every(c => c.status === 'computed'), mode: 'adopted', calculations, ruleSet: { id: ruleSet.id, version: ruleSet.version, sourceId: ruleSet.source.id }, stages: { from: fromStage, to: targetStage } };
}

/** Same engine and adopted mapping for the original primary claim; it never manufactures a formal grievance. */
export async function preparePrimaryCaseWorkflowIn(tx: RLSTx, actor: GrievanceProcedureActor, claim: { claimId: string; status: string; claimType?: string | null }, targetStatus: string) {
  const parent = await loadProcedureParentIn(tx, actor.organizationId, claim.claimId, 'claim', true);
  if (parent.governedFormalMirror) return { allowed: false, mode: 'draft_or_closure' as const, calculations: [], refusal: 'The original case has a governed formal grievance history. Continue work in the formal record; changing the archived primary phase requires explicit reconciliation.' };
  return prepareGrievanceWorkflowIn(tx, { ...actor, caseKind: 'claim' }, { id: claim.claimId, status: claim.status, type: claim.claimType ?? 'other' }, targetStatus);
}
