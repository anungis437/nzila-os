/** A formal referral is continuation, not settlement. Only the existing governed same-id bridge may archive its
 * original primary phase. No client flag can invoke an ordinary transition while skipping its FSM. */
import { and,eq } from 'drizzle-orm'
import { claims,claimUpdates } from '@/db/schema/claims-schema'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source'
import { prepareGrievanceWorkflowIn } from '@/lib/procedural-rules/case-workflow'
import { requireKernelCaseAction,type CaseActor } from './case-authorization'
import { grievances } from '@/db/schema/domains/claims/grievances'

export async function completePrimaryFormalizationIn(tx: RLSTx, actor: CaseActor, publicCaseId: string) {
  const parent=await loadProcedureParentIn(tx,actor.organizationId,publicCaseId,'claim',true)
  if(!parent.governedFormalMirror)throw ApiError.conflict('A governed formal grievance bridge is required.')
  for(const action of ['case:read_internal','case:transition','case:draft_action','case:disclose_to_member'] as const)await requireKernelCaseAction(tx,actor,publicCaseId,action)
  const [formal]=await tx.select().from(grievances).where(and(eq(grievances.id,publicCaseId),eq(grievances.organizationId,actor.organizationId))).limit(1)
  if(!formal)throw ApiError.notFound('Formal grievance')
  if(!['draft','filed'].includes(formal.status))throw ApiError.conflict('The formal grievance changed before referral completion.')
  if(formal.status==='filed'){
    const prepared=await prepareGrievanceWorkflowIn(tx,actor,{id:formal.id,status:'draft',type:formal.type,isGroupGrievance:formal.isGroupGrievance},'filed')
    if(!prepared.allowed)throw ApiError.conflict('The formal procedure requires review before filing.')
  }
  const [original]=await tx.select().from(claims).where(and(eq(claims.claimId,publicCaseId),eq(claims.organizationId,actor.organizationId))).limit(1)
  if(!original||['resolved','rejected','closed'].includes(original.status))throw ApiError.conflict('This primary case is not open for formal referral.')
  const [updated]=await tx.update(claims).set({status:'resolved',resolutionOutcome:'escalated_to_grievance',resolvedAt:new Date(),updatedAt:new Date()}).where(and(eq(claims.id,original.id),eq(claims.organizationId,actor.organizationId))).returning()
  // This exact state projection is required by the existing source-owned journal guard. It grants no new access.
  await tx.insert(claimUpdates).values({claimId:original.id,updateType:'status_change',message:`Status changed from '${original.status}' to 'resolved'`,createdBy:actor.userId,isInternal:false,visibilityScope:'member',metadata:{previousStatus:original.status,newStatus:'resolved'}})
  const [continuation]=await tx.insert(claimUpdates).values({claimId:original.id,updateType:'note',message:`Referred to formal grievance ${formal.grievanceNumber}. The matter continues in /dashboard/grievances/${formal.id}; this referral does not settle or close that formal matter.`,createdBy:actor.userId,isInternal:false,visibilityScope:'member',metadata:{event:'formal_grievance_continuation',formalGrievanceId:formal.id}}).returning()
  await persistAtomicAudit(tx,{organizationId:actor.organizationId,userId:actor.userId,action:'case.formalization.continuation',resourceType:'claim_updates',resourceId:continuation.id,details:{primaryCaseId:publicCaseId,formalGrievanceId:formal.id,formalStatus:formal.status,continues:true}})
  await persistAtomicAudit(tx,{organizationId:actor.organizationId,userId:actor.userId,action:'case.transition',resourceType:'claims',resourceId:publicCaseId,details:{from:original.status,to:'resolved',purpose:'governed_formal_referral',resolutionOutcome:'escalated_to_grievance',formalGrievanceId:formal.id,formalStatus:formal.status,settlementClaimed:false}})
  // Ordinary resolution email, closure survey and settlement/export UX are deliberately not invoked for this referral.
  return updated
}
