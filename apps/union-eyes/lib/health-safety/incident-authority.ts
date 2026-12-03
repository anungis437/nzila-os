import { sql } from 'drizzle-orm'
import { ApiError } from '@/lib/api/errors'
import { type RLSTx } from '@/lib/db/with-rls-context'
import { decideCase } from '@/lib/authority/store/route-adapter'
export const INCIDENT_SCOPE='current_restricted_case_authority' as const
export type IncidentActor={organizationId:string;userId:string}
export type IncidentCaseBinding={kind:'claim'|'grievance';id:string}
export function assertIncidentOrganization(request:Request,organizationId:string){
 const requested=request.headers.get('x-ue-expected-organization')??new URL(request.url).searchParams.get('organizationId')
 if(requested&&requested!==organizationId)throw ApiError.conflict('Organization changed; reload the incident view')
}
export async function requireIncidentProgram(tx:Pick<RLSTx,'execute'>){
 const rows=await tx.execute(sql`SELECT to_regprocedure('public.ue_hs_incident_authorized(uuid,uuid,text)') IS NOT NULL AND to_regprocedure('public.ue_hs_next_incident_number(uuid)') IS NOT NULL
  AND to_regprocedure('public.ue_hs_incident_audit_immutable()') IS NOT NULL AS present`)
 if((rows as unknown as Array<{present:boolean}>)[0]?.present!==true)throw ApiError.capabilityUnavailable('Governed health and safety incident storage is unavailable in this environment')
}
export async function requireRestrictedCaseHandling(tx:RLSTx,actor:IncidentActor,binding:IncidentCaseBinding){
 for(const action of ['case:read_third_party_restricted','case:write_notes'] as const){
  const typed=await tx.execute(sql`SELECT public.ue_hs_case_authorized(${actor.organizationId}::uuid,${binding.id}::uuid,${action},${binding.kind}) AS allowed`)
  if((typed as unknown as Array<{allowed:boolean}>)[0]?.allowed!==true)throw ApiError.forbidden('A current same-organization typed case binding is required')
  const decision=await decideCase(tx,{...actor,caseId:binding.id,action})
  if(decision.effect!=='allow')throw ApiError.forbidden('Current restricted case handling authority is required')
 }
}
export async function incidentAllowed(tx:Pick<RLSTx,'execute'>,actor:IncidentActor,id:string,action:'case:read_third_party_restricted'|'case:write_notes'|'case:transition'='case:read_third_party_restricted'){
 const rows=await tx.execute(sql`SELECT public.ue_hs_incident_authorized(${actor.organizationId}::uuid,${id}::uuid,${action}) AS allowed`)
 return (rows as unknown as Array<{allowed:boolean}>)[0]?.allowed===true
}
