import {openUnboundIncidentFollowup,requireHealthSafetyWorkflowProgramme} from './workflows'
import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import { z } from 'zod'
import { workplaceIncidents, healthSafetyIncidentBindings } from '@/db/schema/domains/health-safety/health-safety-schema'
import { ApiError } from '@/lib/api/errors'
import { assertClientWritableFields, assertGenericWritePayload } from '@/lib/api/crud-factory'
import { normalizeWriteValues } from '@/lib/api/crud-write-values'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { allocateOrganizationRecordNumber } from '@/lib/records/organization-record-number'
import { buildIncidentCreateValues, preprocessIncidentCreateBody } from './incident-input'
import { requireIncidentProgram, requireRestrictedCaseHandling, type IncidentActor } from './incident-authority'
const bindingSchema=z.object({kind:z.enum(['claim','grievance']),id:z.string().uuid()}).strict()
const fields=['incidentType','severity','locationDescription','description','departmentName','rootCauseAnalysis','correctiveActionsSummary','isAnonymous','reportedByName','workplaceName','whatHappened','witnessesPresent','witnessNames','witnessStatements','injuredPersonName','bodyPartAffected','injuryNature','treatmentProvided','immediateActionsToken','incidentDate']
export async function submitIncident(actor:IncidentActor,body:unknown){
 if(!body||typeof body!=='object'||Array.isArray(body))throw ApiError.badRequest('A JSON object is required')
 const {caseBinding,...input}=body as Record<string,unknown>
 const parsed=caseBinding===undefined?undefined:bindingSchema.safeParse(caseBinding)
 if(parsed&&!parsed.success)throw ApiError.fromZod(parsed.error)
 const binding=parsed?.success?parsed.data:undefined
 const values=assertGenericWritePayload(preprocessIncidentCreateBody(input),workplaceIncidents,{primaryKey:'id'})
 assertClientWritableFields(values,fields)
 const normalized=normalizeWriteValues(values,workplaceIncidents)
 const anonymous=normalized.isAnonymous===true
 if(anonymous&&binding)throw ApiError.capabilityUnavailable('Anonymous reports cannot be linked to a case while preserving the current anonymity and provenance contract; submit without a case link')
 const prepared=buildIncidentCreateValues(normalized)
 return withRLSContext(actor,async tx=>{
  await requireIncidentProgram(tx)
  if(!binding)await requireHealthSafetyWorkflowProgramme(tx)
  if(binding)await requireRestrictedCaseHandling(tx,actor,binding)
  const id=randomUUID(),incidentNumber=await allocateOrganizationRecordNumber(tx,'incident',actor.organizationId)
  const write={...prepared,id,status:'reported',organizationId:actor.organizationId,createdBy:anonymous?'anonymous':actor.userId,incidentNumber}
  // No INSERT RETURNING: an unbound report confers no read authority and a binding does not exist yet.
  await tx.insert(workplaceIncidents).values(write as typeof workplaceIncidents.$inferInsert)
  if(binding)await tx.insert(healthSafetyIncidentBindings).values({incidentId:id,organizationId:actor.organizationId,boundBy:actor.userId,...(binding.kind==='claim'?{claimId:binding.id}:{grievanceId:binding.id})})
  const followup=binding?undefined:await openUnboundIncidentFollowup(tx,actor,{incidentId:id,incidentNumber,anonymous})
  await persistAtomicAudit(tx,{organizationId:actor.organizationId,userId:anonymous?null:actor.userId,action:'health_safety.incident.submitted',resourceType:'workplace_incidents',resourceId:id,details:{reportingMode:anonymous?'anonymous':'attributed',caseBound:Boolean(binding),...(binding?{caseKind:binding.kind,caseId:binding.id}:{})}})
  // Receipt is derived from the actual insert. It returns no medical, witness, reporter or case narrative.
  return {receipt:{id,incidentNumber,submitted:true,caseBound:Boolean(binding),reportingMode:anonymous?'anonymous':'attributed',...(followup?{followup}:{})},scope:'submission_receipt'}
 })
}
export async function eligibleIncidentCases(actor:IncidentActor,search:string){
 if(search.length>80)throw ApiError.badRequest('Case reference search is too long')
 return withRLSContext(actor,async tx=>{
  await requireIncidentProgram(tx)
  const rows=await tx.execute(sql`
   SELECT * FROM (
    SELECT 'claim' AS kind,claim_id AS id,COALESCE(claim_number,claim_id::text) AS reference,organization_id FROM claims
     WHERE organization_id=${actor.organizationId}::uuid AND COALESCE(claim_number,claim_id::text) ILIKE ${'%'+search+'%'}
      AND public.ue_hs_case_authorized(organization_id,claim_id,'case:read_third_party_restricted','claim') AND public.ue_hs_case_authorized(organization_id,claim_id,'case:write_notes','claim')
    UNION ALL
    SELECT 'grievance' AS kind,id,grievance_number AS reference,organization_id FROM grievances g
     WHERE organization_id=${actor.organizationId}::uuid AND grievance_number ILIKE ${'%'+search+'%'}
      AND NOT EXISTS(SELECT FROM claims c WHERE c.organization_id=g.organization_id AND c.claim_id=g.id)
      AND public.ue_hs_case_authorized(organization_id,id,'case:read_third_party_restricted','grievance') AND public.ue_hs_case_authorized(organization_id,id,'case:write_notes','grievance')
   ) eligible ORDER BY reference,kind,id LIMIT 50`)
  const parsed=z.array(z.object({kind:z.enum(['claim','grievance']),id:z.string().uuid(),reference:z.string().min(1).refine(value=>value.trim().length>0),organization_id:z.literal(actor.organizationId)}).strict()).max(50)
   .refine(options=>new Set(options.map(option=>option.kind+':'+option.id)).size===options.length).safeParse(rows)
  if(!parsed.success)throw ApiError.capabilityUnavailable('Current case reference source options could not be verified')
  const cases=parsed.data.map(option=>({kind:option.kind,id:option.id,reference:option.reference}))
  return {cases,scope:'current_restricted_case_handling_authority',limit:50}
 })
}

/** Eligibility is a current authority decision, never a case/incident content projection. */
export async function incidentCaseHandlingEligibility(actor:IncidentActor,input:unknown){
 const parsed=bindingSchema.safeParse(input)
 if(!parsed.success)throw ApiError.fromZod(parsed.error)
 const binding=parsed.data
 return withRLSContext(actor,async tx=>{
  await requireIncidentProgram(tx)
  try{await requireRestrictedCaseHandling(tx,actor,binding);return {eligible:true,scope:'current_restricted_case_handling_authority'}}
  catch(error){if(error instanceof ApiError&&error.code==='FORBIDDEN')return {eligible:false,scope:'current_restricted_case_handling_authority'};throw error}
 })
}
