import { and, count, desc, eq, ne, sql, type SQL } from 'drizzle-orm'
import { workplaceIncidents } from '@/db/schema/domains/health-safety/health-safety-schema'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { ApiError } from '@/lib/api/errors'
import { parseCrudPagination } from '@/lib/api/pagination'
import { assertClientWritableFields, assertGenericWritePayload, listFilterConditions } from '@/lib/api/crud-factory'
import { normalizeWriteValues } from '@/lib/api/crud-write-values'
import { incidentAllowed, INCIDENT_SCOPE, requireIncidentProgram, type IncidentActor } from './incident-authority'
const fields=['incidentType','severity','incidentDate','locationDescription','description','departmentName','whatHappened','taskBeingPerformed','equipmentInvolved','materialsInvolved','witnessesPresent','witnessNames','witnessStatements','injuredPersonName','bodyPartAffected','injuryNature','treatmentProvided','rootCauseAnalysis','correctiveActionsSummary','immediateActionsToken']
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const recordId=(id:string)=>{if(!uuid.test(id))throw ApiError.notFound('Incident');return id}
const readPredicate=sql`public.ue_hs_incident_authorized(${workplaceIncidents.organizationId},${workplaceIncidents.id},'case:read_third_party_restricted')`
const incidentListFilters={equals:{status:'status',severity:'severity',incidentType:'incidentType'},search:['incidentNumber','description','locationDescription','departmentName']}
const incidentReadStatuses=new Set(['reported','investigating','resolved','closed','open','archived'])
export async function listIncidents(actor:IncidentActor,params:URLSearchParams){
 const status=params.get('status')
 if(status!==null&&status!==''&&status!=='all'&&!incidentReadStatuses.has(status))throw ApiError.badRequest('Invalid status filter')
 const {page,limit,offset}=parseCrudPagination(params)
 const conditions:SQL[]=[eq(workplaceIncidents.organizationId,actor.organizationId),ne(workplaceIncidents.status,'archived'),readPredicate]
 conditions.push(...listFilterConditions(incidentListFilters,workplaceIncidents,params))
 return withRLSContext(actor,async tx=>{
  await requireIncidentProgram(tx)
  const rows=await tx.select().from(workplaceIncidents).where(and(...conditions)).orderBy(desc(workplaceIncidents.createdAt),desc(workplaceIncidents.id)).limit(limit).offset(offset)
  const [total]=await tx.select({total:count()}).from(workplaceIncidents).where(and(...conditions))
  await persistAtomicAudit(tx,{...actor,action:'health_safety.incident.list_read',resourceType:'workplace_incidents',details:{scope:INCIDENT_SCOPE,returnedIds:rows.map(row=>row.id)}})
  return {data:rows,pagination:{page,limit,total:total.total,totalPages:Math.ceil(total.total/limit)},scope:INCIDENT_SCOPE}
 })
}
export async function readIncident(actor:IncidentActor,id:string){
 recordId(id)
 return withRLSContext(actor,async tx=>{
  await requireIncidentProgram(tx)
  const [row]=await tx.select().from(workplaceIncidents).where(and(eq(workplaceIncidents.id,id),eq(workplaceIncidents.organizationId,actor.organizationId),ne(workplaceIncidents.status,'archived'),readPredicate)).limit(1)
  if(!row)throw ApiError.notFound('Incident')
  await persistAtomicAudit(tx,{...actor,action:'health_safety.incident.read',resourceType:'workplace_incidents',resourceId:id,details:{scope:INCIDENT_SCOPE}})
  return {data:row,scope:INCIDENT_SCOPE}
 })
}
export async function handleIncident(actor:IncidentActor,id:string,operation:'correct'|'close'|'archive',body?:unknown){
 recordId(id)
 let updates:Record<string,unknown>={}
 if(operation==='correct'){
  updates=assertGenericWritePayload(body,workplaceIncidents,{primaryKey:'id'})
  assertClientWritableFields(updates,fields);updates=normalizeWriteValues(updates,workplaceIncidents)
  if(Object.keys(updates).length===0)throw ApiError.badRequest('A correction must name a permitted field')
 }
 return withRLSContext(actor,async tx=>{
  await requireIncidentProgram(tx)
  if(!await incidentAllowed(tx,actor,id,'case:write_notes'))throw ApiError.notFound('Incident')
  if(operation!=='correct'&&!await incidentAllowed(tx,actor,id,'case:transition'))throw ApiError.forbidden('Current case transition authority is required')
  const [existing]=await tx.select({status:workplaceIncidents.status}).from(workplaceIncidents).where(and(eq(workplaceIncidents.id,id),eq(workplaceIncidents.organizationId,actor.organizationId))).for('update').limit(1)
  if(!existing||existing.status==='archived')throw ApiError.notFound('Incident')
  if(operation==='close'&&!['reported','investigating'].includes(existing.status))throw ApiError.conflict('This incident cannot be closed from its current state')
  const action=operation==='correct'?'corrected':operation==='close'?'closed':'archived'
  const [row]=await tx.update(workplaceIncidents).set(operation==='correct'?{...updates,updatedBy:actor.userId,updatedAt:sql`clock_timestamp()`}:{status:action,...(operation==='close'?{closedDate:sql`clock_timestamp()`}:{}),updatedBy:actor.userId,updatedAt:sql`clock_timestamp()`}).where(and(eq(workplaceIncidents.id,id),eq(workplaceIncidents.organizationId,actor.organizationId))).returning()
  if(!row)throw ApiError.notFound('Incident')
  await persistAtomicAudit(tx,{...actor,action:`health_safety.incident.${action}`,resourceType:'workplace_incidents',resourceId:id,details:{scope:INCIDENT_SCOPE,...(operation==='correct'?{fields:Object.keys(updates)}:{from:existing.status,to:action})}})
  // Archive returns only the retained transition receipt. Other readbacks already passed the same locked case boundary.
  return operation==='archive'?{data:{id:row.id,status:row.status},scope:INCIDENT_SCOPE}:{data:row,scope:INCIDENT_SCOPE}
 })
}
