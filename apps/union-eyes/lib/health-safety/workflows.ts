import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {and,desc,eq,ne,sql} from 'drizzle-orm'
import {healthSafetyCommitteeCaseContexts as contexts,healthSafetyIntakeFollowups as followups} from '@/db/schema/health-safety-workflows'
import {healthSafetyIncidentBindings as bindings,workplaceIncidents as incidents} from '@/db/schema/domains/health-safety/health-safety-schema'
import {withRLSContext,type RLSTx} from '@/lib/db/with-rls-context'
import {persistAtomicAudit} from '@/lib/audit/atomic-audit'
import {ApiError} from '@/lib/api/errors'
import {requireOperationalAdministrator} from '@/lib/operations/control-authority'
import {operationalApiError} from '@/lib/operations/control-api'
import {requireRestrictedCaseHandling,type IncidentActor,type IncidentCaseBinding} from './incident-authority'
import {committeeContextAction,committeeContextInput,intakeFollowupAction,typedIncidentCase} from './workflow-contract'
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function recordId(id:string){if(!idPattern.test(id))throw ApiError.notFound('Health and safety workflow');return id}
function parse<T>(schema:{safeParse:(body:unknown)=>{success:true;data:T}|{success:false;error:{issues:Array<{path:PropertyKey[];message:string}>}}},body:unknown):T{const result=schema.safeParse(body);if(!result.success)throw ApiError.fromZod(result.error);return result.data}
export async function requireHealthSafetyWorkflowProgramme(tx:Pick<RLSTx,'execute'>){
 const result=await tx.execute(sql`SELECT to_regprocedure('public.ue_hs_metadata_administrator(uuid)') IS NOT NULL
  AND to_regprocedure('public.ue_hs_committee_options(uuid,uuid,text)') IS NOT NULL
  AND to_regprocedure('public.ue_hs_workflow_audit_guard()') IS NOT NULL AND to_regprocedure('public.ue_hs_intake_completion_guard()') IS NOT NULL AS present`)
 if((result as unknown as Array<{present:boolean}>)[0]?.present!==true)throw ApiError.capabilityUnavailable('Source-reviewed committee context and unbound intake follow-through are unavailable in this environment')
}
async function requireWorkflowAdministrator(tx:RLSTx,actor:IncidentActor){
 await requireOperationalAdministrator(tx,actor)
 const result=await tx.execute(sql`SELECT public.ue_hs_metadata_administrator(${actor.organizationId}::uuid) AS allowed`)
 if((result as unknown as Array<{allowed:boolean}>)[0]?.allowed!==true)throw ApiError.forbidden('Current canonical operational metadata authority is required')
}
/** Called only after the real new incident insert, in the same canonical transaction. No reporter identity is stored here. */
export async function openUnboundIncidentFollowup(tx:RLSTx,actor:IncidentActor,input:{incidentId:string;incidentNumber:string;anonymous:boolean}){
 await requireHealthSafetyWorkflowProgramme(tx)
 const id=randomUUID()
 await tx.insert(followups).values({id,organizationId:actor.organizationId,incidentId:input.incidentId,incidentNumber:input.incidentNumber})
 await persistAtomicAudit(tx,{organizationId:actor.organizationId,userId:input.anonymous?null:actor.userId,action:'health_safety.followup.opened',resourceType:'ue_hs_intake_followups',resourceId:id,details:{version:1,authorityState:'authority_pending'}})
 return {id,authorityState:'authority_pending' as const,ownerAssigned:false,acknowledged:false}
}
const bindingFromContext=(context:typeof contexts.$inferSelect):IncidentCaseBinding=>{
 const id=context.claimId??context.grievanceId
 if(!id)throw ApiError.capabilityUnavailable('The recorded source context has no valid typed case')
 return {kind:context.claimId?'claim':'grievance',id}
}
async function currentCommittee(tx:RLSTx,actor:IncidentActor,committeeId:string,binding:IncidentCaseBinding){
 const result=await tx.execute(sql`SELECT public.ue_hs_committee_current(${actor.organizationId}::uuid,${committeeId}::uuid,${binding.id}::uuid,${binding.kind}) AS allowed`)
 if((result as unknown as Array<{allowed:boolean}>)[0]?.allowed!==true)throw ApiError.notFound('Current committee context')
}
export async function listCommitteeContexts(actor:IncidentActor,input:unknown){
 const binding=parse(typedIncidentCase,input)
 return withRLSContext(actor,async tx=>{
  await requireHealthSafetyWorkflowProgramme(tx);await requireRestrictedCaseHandling(tx,actor,binding)
  const data=await tx.select().from(contexts).where(and(eq(contexts.organizationId,actor.organizationId),binding.kind==='claim'?eq(contexts.claimId,binding.id):eq(contexts.grievanceId,binding.id))).orderBy(desc(contexts.proposedAt),desc(contexts.id)).limit(50)
  const result=await tx.execute(sql`SELECT public.ue_hs_committee_options(${actor.organizationId}::uuid,${binding.id}::uuid,${binding.kind}) AS options`)
  const parsed=z.array(z.object({options:z.array(z.object({id:z.string().uuid(),name:z.string().min(1).refine(value=>value.trim().length>0),workplace:z.string()}).strict()).max(50)
   .refine(options=>new Set(options.map(option=>option.id)).size===options.length)}).strict()).length(1).safeParse(result)
  if(!parsed.success)throw ApiError.capabilityUnavailable('Current committee source options could not be verified')
  const committees=parsed.data[0].options.map(option=>({id:option.id,name:option.name,workplace:option.workplace}))
  await persistAtomicAudit(tx,{...actor,action:'health_safety.committee_context.list_read',resourceType:'ue_hs_committee_case_contexts',details:{returnedIds:data.map(row=>row.id),scope:'source_context_filter_only'}})
  return {data,committees,limit:50,scope:'source_context_filter_only'}
 })
}
export async function proposeCommitteeContext(actor:IncidentActor,body:unknown){
 const input=parse(committeeContextInput,body)
 return withRLSContext(actor,async tx=>{
  await requireHealthSafetyWorkflowProgramme(tx);await requireRestrictedCaseHandling(tx,actor,input.caseBinding);await currentCommittee(tx,actor,input.committeeId,input.caseBinding)
  const [prior]=await tx.select({id:contexts.id}).from(contexts).where(and(eq(contexts.organizationId,actor.organizationId),eq(contexts.committeeId,input.committeeId),ne(contexts.status,'revoked'),input.caseBinding.kind==='claim'?eq(contexts.claimId,input.caseBinding.id):eq(contexts.grievanceId,input.caseBinding.id))).limit(1)
  if(prior)throw ApiError.conflict('A live source context already exists; review or revoke that record before proposing a replacement')
  const [row]=await tx.insert(contexts).values({id:randomUUID(),organizationId:actor.organizationId,committeeId:input.committeeId,...(input.caseBinding.kind==='claim'?{claimId:input.caseBinding.id}:{grievanceId:input.caseBinding.id}),sourceInstrument:input.sourceInstrument,proposedBy:actor.userId}).returning()
  if(!row)throw ApiError.conflict('No source context was recorded')
  await persistAtomicAudit(tx,{...actor,action:'health_safety.committee_context.proposed',resourceType:'ue_hs_committee_case_contexts',resourceId:row.id,details:{version:row.version,scope:'source_context_filter_only'}})
  return {data:row,scope:'source_context_filter_only'}
 })
}
export async function handleCommitteeContext(actor:IncidentActor,id:string,body:unknown){
 recordId(id);const input=parse(committeeContextAction,body)
 return withRLSContext(actor,async tx=>{
  await requireHealthSafetyWorkflowProgramme(tx)
  const [existing]=await tx.select().from(contexts).where(and(eq(contexts.id,id),eq(contexts.organizationId,actor.organizationId))).limit(1)
  if(!existing)throw ApiError.notFound('Committee source context')
  const binding=bindingFromContext(existing);await requireRestrictedCaseHandling(tx,actor,binding)
  if(existing.version!==input.expectedVersion)throw ApiError.conflict('The source context changed; reload before acting')
  if(input.action==='review'){if(existing.status!=='proposed')throw ApiError.conflict('Only a proposed source context can be reviewed');await currentCommittee(tx,actor,existing.committeeId,binding)}
  else if(existing.status==='revoked')throw ApiError.conflict('This source context is already revoked')
  const [row]=await tx.update(contexts).set(input.action==='review'?{status:'reviewed',reviewedBy:actor.userId}:{status:'revoked',revokedBy:actor.userId}).where(and(eq(contexts.id,id),eq(contexts.organizationId,actor.organizationId),eq(contexts.version,input.expectedVersion))).returning()
  if(!row)throw ApiError.conflict('The source context changed; reload before acting')
  await persistAtomicAudit(tx,{...actor,action:`health_safety.committee_context.${row.status}`,resourceType:'ue_hs_committee_case_contexts',resourceId:id,details:{version:row.version,scope:'source_context_filter_only'}})
  return {data:row,scope:'source_context_filter_only'}
 })
}
export async function readCommitteeContextIncidents(actor:IncidentActor,id:string){
 recordId(id)
 return withRLSContext(actor,async tx=>{
  await requireHealthSafetyWorkflowProgramme(tx)
  const [context]=await tx.select().from(contexts).where(and(eq(contexts.id,id),eq(contexts.organizationId,actor.organizationId))).for('share').limit(1)
  if(!context||context.status!=='reviewed')throw ApiError.notFound('Reviewed committee source context')
  const binding=bindingFromContext(context);await requireRestrictedCaseHandling(tx,actor,binding);await currentCommittee(tx,actor,context.committeeId,binding)
  const rows=await tx.select({incident:incidents}).from(incidents).innerJoin(bindings,and(eq(bindings.incidentId,incidents.id),eq(bindings.organizationId,incidents.organizationId))).where(and(eq(incidents.organizationId,actor.organizationId),ne(incidents.status,'archived'),binding.kind==='claim'?eq(bindings.claimId,binding.id):eq(bindings.grievanceId,binding.id),sql`public.ue_hs_incident_authorized(${incidents.organizationId},${incidents.id},'case:read_third_party_restricted')`)).orderBy(desc(incidents.createdAt),desc(incidents.id)).limit(50)
  await persistAtomicAudit(tx,{...actor,action:'health_safety.committee_context.incidents_read',resourceType:'ue_hs_committee_case_contexts',resourceId:id,details:{returnedIds:rows.map(row=>row.incident.id),scope:'reviewed_context_intersected_with_current_case_authority'}})
  await currentCommittee(tx,actor,context.committeeId,binding)
  return {data:rows.map(row=>row.incident),limit:50,scope:'reviewed_context_intersected_with_current_case_authority'}
 })
}
/** Permission-only discovery: no incident/receipt rows are read. */
export async function intakeFollowupEntry(actor:IncidentActor){
 return withRLSContext(actor,async tx=>{
  await requireHealthSafetyWorkflowProgramme(tx);await requireWorkflowAdministrator(tx,actor)
  return {scope:'operational_receipt_metadata_entry',eligible:true,contentAccess:false}
 }).catch(operationalApiError)
}
export async function listIntakeFollowups(actor:IncidentActor){
 return withRLSContext(actor,async tx=>{
  await requireHealthSafetyWorkflowProgramme(tx);await requireWorkflowAdministrator(tx,actor)
  const data=await tx.select().from(followups).where(eq(followups.organizationId,actor.organizationId)).orderBy(desc(followups.createdAt),desc(followups.id)).limit(50)
  await persistAtomicAudit(tx,{...actor,action:'health_safety.followup.list_read',resourceType:'ue_hs_intake_followups',details:{returnedIds:data.map(row=>row.id),scope:'operational_receipt_metadata_only'}})
  return {data,actorUserId:actor.userId,limit:50,scope:'operational_receipt_metadata_only',contentAccess:false,clinicalResolution:false}
 }).catch(operationalApiError)
}
export async function handleIntakeFollowup(actor:IncidentActor,id:string,body:unknown){
 recordId(id)
 if(body&&typeof body==='object'&&'action' in body&&['resolve','read_content','link_case'].includes(String(body.action)))throw ApiError.capabilityUnavailable('Standalone clinical handling, later case linking and clinical resolution are unavailable; this queue records operational ownership and acknowledgment only')
 const input=parse(intakeFollowupAction,body)
 return withRLSContext(actor,async tx=>{
  await requireHealthSafetyWorkflowProgramme(tx);await requireWorkflowAdministrator(tx,actor)
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue.case-mail.resource:${id}`},0))`)
  const [existing]=await tx.select().from(followups).where(and(eq(followups.id,id),eq(followups.organizationId,actor.organizationId))).for('update').limit(1)
  if(!existing)throw ApiError.notFound('Intake follow-through')
  if(existing.version!==input.expectedVersion)throw ApiError.conflict('Ownership or acknowledgment changed; reload before acting')
  if(input.action==='take_ownership'&&existing.ownerUserId===actor.userId)throw ApiError.conflict('You already own this operational receipt')
  if(input.action==='acknowledge'){
   if(existing.ownerUserId!==actor.userId)throw ApiError.forbidden('Only the current operational owner may acknowledge receipt')
   if(existing.acknowledgedBy!==null)throw ApiError.conflict('This receipt is already acknowledged by its current owner')
  }
  const [row]=await tx.update(followups).set(input.action==='take_ownership'?{ownerUserId:actor.userId}:{acknowledgedBy:actor.userId}).where(and(eq(followups.id,id),eq(followups.organizationId,actor.organizationId),eq(followups.version,input.expectedVersion))).returning()
  if(!row)throw ApiError.conflict('Ownership or acknowledgment changed; reload before acting')
  await persistAtomicAudit(tx,{...actor,action:input.action==='take_ownership'?'health_safety.followup.ownership_taken':'health_safety.followup.acknowledged',resourceType:'ue_hs_intake_followups',resourceId:id,details:{version:row.version,authorityState:'authority_pending'}})
  return {data:row,scope:'operational_receipt_metadata_only',contentAccess:false,clinicalResolution:false}
 }).catch(operationalApiError)
}
