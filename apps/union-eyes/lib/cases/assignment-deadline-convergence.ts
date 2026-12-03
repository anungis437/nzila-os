/** Product assignment boundary: preserve the existing task store and derive the physical source on the server. */
import {randomUUID} from 'node:crypto'
import {sql} from 'drizzle-orm'
import {ApiError} from '@/lib/api/errors'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {loadProcedureParentIn,type ProcedureCaseKind} from '@/lib/procedural-rules/case-source'
import {requestAssignmentConvergence} from '@/lib/deadline-engine/assignment-sync'
import {persistAtomicAudit} from '@/lib/audit/atomic-audit'
import {lockReminderPlanAuditIn} from '@/lib/deadline-engine/reminder-recovery'
export async function assignmentDeadlineParentIn(tx:RLSTx,input:{organizationId:string;caseId:string;caseKind?:ProcedureCaseKind}){
  const kind=input.caseKind
  if(kind){const parent=await loadProcedureParentIn(tx,input.organizationId,input.caseId,kind,true);if(kind==='claim'&&parent.governedFormalMirror)throw ApiError.conflict('This primary phase continues in a formal grievance; assign the formal matter.');return parent}
  try{const primary=await loadProcedureParentIn(tx,input.organizationId,input.caseId,'claim',true);return primary.governedFormalMirror?loadProcedureParentIn(tx,input.organizationId,input.caseId,'grievance',true):primary}catch(error){if(!(error instanceof ApiError)||error.code!=='NOT_FOUND')throw error;return loadProcedureParentIn(tx,input.organizationId,input.caseId,'grievance',true)}
}
export async function enqueueAssignmentDeadlineConvergenceIn(tx:RLSTx,input:{organizationId:string;caseId:string;caseKind:ProcedureCaseKind;issuerUserId:string;previousUserId:string|null;newUserId:string|null}){
  const parent=await assignmentDeadlineParentIn(tx,input)
  // Retire outgoing handler envelopes in the same assignment transaction. Live dispatch locks also refuse revoked standing.
  await lockReminderPlanAuditIn(tx,input.organizationId)
  await tx.execute(sql`UPDATE deadline_reminders SET status='cancelled',cancelled_reason='assignment_changed',lease_owner=NULL,lease_expires_at=NULL
    WHERE organization_id=${input.organizationId}::uuid AND source_table=${parent.deadlineTable} AND status IN('pending','claimed') AND recipient_role IN('assigned_officer','assigned_steward')
      AND recipient_user_id IS DISTINCT FROM ${input.newUserId}
      AND source_deadline_id IN(SELECT id FROM ${sql.raw(parent.deadlineTable)} WHERE ${sql.raw(parent.kind==='claim'?'claim_id':'grievance_id')}=${parent.id}::uuid)`)
  const {taskId}=await requestAssignmentConvergence(tx as never,{organizationId:input.organizationId,grievanceId:parent.id,caseKind:parent.kind,previousAssigneeId:input.previousUserId,newAssigneeId:input.newUserId,correlationId:randomUUID()})
  await persistAtomicAudit(tx,{organizationId:input.organizationId,userId:input.issuerUserId,action:'deadline.assignment_convergence.requested',resourceType:parent.resourceType,resourceId:parent.id,details:{taskId,caseKind:parent.kind,previousAssigneeId:input.previousUserId,newAssigneeId:input.newUserId}})
  return taskId
}
