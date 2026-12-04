/** Whole new workflow installation on source declarations; component evidence, never native/current117 qualification. */
import {randomUUID} from 'node:crypto'
import {afterAll,beforeAll,describe,expect,it} from 'vitest'
import {healthSafetyWorkflowFixture} from '../__tests__/health-safety-workflow-testkit'
import {appendCanonicalAuditLog} from '@/lib/audit/canonical-audit-chain'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {healthSafetyWorkflowFunctionCatalogueQuery,healthSafetyWorkflowTriggerViolations} from './health-safety-workflow-current-contract'
let f:Awaited<ReturnType<typeof healthSafetyWorkflowFixture>>
beforeAll(async()=>{f=await healthSafetyWorkflowFixture()},60000)
afterAll(async()=>{await f?.db.close()})
const actor=(userId=f.actor)=>({organizationId:f.org,userId})
const audit=(tx:RLSTx,userId:string|null,action:string,resourceType:string,resourceId:string,details:Record<string,unknown>)=>appendCanonicalAuditLog(tx,{organizationId:f.org,userId,action,resourceType,resourceId,details})
async function intake(options:{userId?:string;anonymous?:boolean;bound?:boolean;skipQueue?:boolean;extraQueue?:boolean}={}){
 const id=randomUUID(),followupId=randomUUID(),userId=options.userId??f.actor,anonymous=options.anonymous??false
 let incidentNumber=''
 await f.run(actor(userId),async tx=>{
  incidentNumber=(await f.db.query<{number:string}>('SELECT public.ue_hs_next_incident_number($1) AS number',[f.org])).rows[0].number
  await f.db.query(`INSERT INTO workplace_incidents(id,organization_id,incident_number,incident_type,severity,incident_date,location_description,description,created_by,is_anonymous,status)
   VALUES($1,$2,$3,'injury','minor',now(),'PRIVATE-LOCATION','PRIVATE-MEDICAL-NARRATIVE',$4,$5,'reported')`,[id,f.org,incidentNumber,anonymous?'anonymous':userId,anonymous])
  if(options.bound)await f.db.query('INSERT INTO ue_health_safety_incident_bindings(incident_id,organization_id,claim_id,bound_by) VALUES($1,$2,$3,$4)',[id,f.org,f.caseId,userId])
  if((!options.bound||options.extraQueue)&&!options.skipQueue){
   await f.db.query('INSERT INTO ue_hs_intake_followups(id,organization_id,incident_id,incident_number) VALUES($1,$2,$3,$4)',[followupId,f.org,id,incidentNumber])
   await audit(tx,anonymous?null:userId,'health_safety.followup.opened','ue_hs_intake_followups',followupId,{version:1,authorityState:'authority_pending'})
  }
  await audit(tx,anonymous?null:userId,'health_safety.incident.submitted','workplace_incidents',id,{reportingMode:anonymous?'anonymous':'attributed',caseBound:Boolean(options.bound)})
 })
 return {id,followupId,incidentNumber}
}
async function propose(){
 const id=randomUUID()
 await f.run(actor(),async tx=>{await f.db.query('INSERT INTO ue_hs_committee_case_contexts(id,organization_id,committee_id,claim_id,source_instrument,proposed_by) VALUES($1,$2,$3,$4,$5,$6)',[id,f.org,f.committeeId,f.caseId,'Synthetic committee source reference',f.actor]);await audit(tx,f.actor,'health_safety.committee_context.proposed','ue_hs_committee_case_contexts',id,{version:1})})
 return id
}
async function review(id:string){await f.run(actor(),async tx=>{await f.db.query("UPDATE ue_hs_committee_case_contexts SET status='reviewed',reviewed_by=$2 WHERE id=$1",[id,f.actor]);await audit(tx,f.actor,'health_safety.committee_context.reviewed','ue_hs_committee_case_contexts',id,{version:2})})}
describe('source context and unbound operational follow-through',()=>{
 it('binds qualified trigger targets and rejects same-name schema substitution or extra owned-function attachments',async()=>{
  const inspect=async()=>healthSafetyWorkflowTriggerViolations((await f.db.query(healthSafetyWorkflowFunctionCatalogueQuery())).rows)
  expect(await inspect()).toEqual([])
  for(const substitute of [true,false]){
   await f.db.exec('BEGIN')
   try{
    await f.db.exec(`CREATE SCHEMA hs_shadow;CREATE TABLE hs_shadow.workplace_incidents(LIKE public.workplace_incidents INCLUDING ALL);
     ALTER TABLE hs_shadow.workplace_incidents OWNER TO ue_v2_owner;ALTER TABLE hs_shadow.workplace_incidents ENABLE ROW LEVEL SECURITY;ALTER TABLE hs_shadow.workplace_incidents FORCE ROW LEVEL SECURITY`)
    if(substitute)await f.db.exec('DROP TRIGGER ue_hs_incident_guard ON public.workplace_incidents')
    await f.db.exec(`CREATE TRIGGER ${substitute?'ue_hs_incident_guard':'ue_hs_unreviewed_extra'} BEFORE INSERT OR UPDATE OR DELETE ON hs_shadow.workplace_incidents FOR EACH ROW EXECUTE FUNCTION public.ue_hs_guard_incident()`)
    const failures=await inspect();expect(failures.length).toBeGreaterThan(0)
    expect(failures.some((value:string)=>value.includes(substitute?'public.workplace_incidents|ue_hs_incident_guard':'hs_shadow.workplace_incidents|ue_hs_unreviewed_extra'))).toBe(true)
   }finally{await f.db.exec('ROLLBACK')}
  }
  expect(await inspect()).toEqual([])
 })
 it('offers only minimal committee labels through current case handling, never roster membership',async()=>{
  expect((await f.tenant(f.actor,tx=>tx.query<{options:unknown}>('SELECT public.ue_hs_committee_options($1,$2,$3) AS options',[f.org,f.caseId,'claim']))).rows[0].options).toEqual([{id:f.committeeId,name:'Synthetic source context committee',workplace:'Synthetic workplace'}])
  for(const user of [f.member,'unrelated'])expect((await f.tenant(user,tx=>tx.query<{options:unknown}>('SELECT public.ue_hs_committee_options($1,$2,$3) AS options',[f.org,f.caseId,'claim']))).rows[0].options).toEqual([])
  expect((await f.tenant(f.actor,tx=>tx.query<{allowed:boolean}>('SELECT public.ue_hs_committee_current($1,$2,$3,$4) AS allowed',[f.org,f.committeeId,f.caseId,'grievance']))).rows).toEqual([{allowed:false}])
 })
 it('requires current same-tenant canonical operational authority and rejects customer platform titles, inactive membership and foreign targets',async()=>{
  const allowed=async(org=f.org)=>(await f.tenant('delegator',tx=>tx.query<{allowed:boolean}>('SELECT public.ue_hs_metadata_administrator($1) AS allowed',[org]))).rows[0].allowed
  expect(await allowed()).toBe(true);expect(await allowed(randomUUID())).toBe(false)
  try{
   for(const role of ['system_admin','platform_lead','executive','officer','member']){
    await f.db.query('UPDATE user_management.organization_users SET role=$1 WHERE organization_id=$2 AND user_id=$3',[role,f.org,'delegator']);expect(await allowed(),role).toBe(false)
   }
   await f.db.query("UPDATE user_management.organization_users SET role='president',is_active=false WHERE organization_id=$1 AND user_id='delegator'",[f.org]);expect(await allowed()).toBe(false)
  }finally{await f.db.query("UPDATE user_management.organization_users SET role='president',is_active=true WHERE organization_id=$1 AND user_id='delegator'",[f.org])}
 })
 it('records source proposal and actual same-actor review without inventing independent clinical authority',async()=>{
  const id=await propose();await review(id)
  expect((await f.tenant(f.actor,tx=>tx.query('SELECT status,proposed_by,reviewed_by,version FROM ue_hs_committee_case_contexts WHERE id=$1',[id]))).rows).toEqual([{status:'reviewed',proposed_by:f.actor,reviewed_by:f.actor,version:2}])
  for(const user of [f.member,'unrelated'])expect((await f.tenant(user,tx=>tx.query('SELECT id FROM ue_hs_committee_case_contexts WHERE id=$1',[id]))).rows).toEqual([])
  await expect(f.tenant(f.actor,tx=>tx.query("UPDATE ue_hs_committee_case_contexts SET source_instrument='silently replaced' WHERE id=$1",[id]))).rejects.toThrow('HS_CONTEXT_SOURCE_AND_IDENTITY_IMMUTABLE')
  await f.run(actor(),async tx=>{await f.db.query("UPDATE ue_hs_committee_case_contexts SET status='revoked',revoked_by=$2 WHERE id=$1",[id,f.actor]);await audit(tx,f.actor,'health_safety.committee_context.revoked','ue_hs_committee_case_contexts',id,{version:3})})
  expect((await f.db.query('SELECT status,version FROM ue_hs_committee_case_contexts WHERE id=$1',[id])).rows).toEqual([{status:'revoked',version:3}])
 })
 it('keeps reviewed committee scope an active filter intersecting existing case rights',async()=>{
  const id=await propose();await review(id);const report=await intake({bound:true})
  const view=(user:string)=>f.tenant(user,tx=>tx.query(`SELECT w.description FROM ue_hs_committee_case_contexts c JOIN ue_health_safety_incident_bindings b ON b.organization_id=c.organization_id AND b.claim_id=c.claim_id JOIN workplace_incidents w ON w.id=b.incident_id AND w.organization_id=c.organization_id WHERE c.id=$1 AND c.status='reviewed' AND public.ue_hs_committee_current(c.organization_id,c.committee_id,COALESCE(c.claim_id,c.grievance_id),CASE WHEN c.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)`,[id]))
  expect((await view(f.actor)).rows).toEqual([{description:'PRIVATE-MEDICAL-NARRATIVE'}]);expect((await view('unrelated')).rows).toEqual([])
  await f.db.query('UPDATE joint_hs_committees SET is_active=false WHERE id=$1',[f.committeeId])
  try{expect((await view(f.actor)).rows).toEqual([]);expect((await f.tenant(f.actor,tx=>tx.query('SELECT id FROM workplace_incidents WHERE id=$1',[report.id]))).rows).toEqual([{id:report.id}])}finally{await f.db.query('UPDATE joint_hs_committees SET is_active=true WHERE id=$1',[f.committeeId])}
 })
 it('requires one actual case binding or metadata follow-through and retains old unlinked rows',async()=>{
  const count=async()=>(await f.db.query('SELECT count(*)::int AS count FROM workplace_incidents')).rows[0].count,before=await count()
  await expect(intake({skipQueue:true})).rejects.toThrow('HS_EXACTLY_ONE_HANDLING_OR_FOLLOWUP_REQUIRED')
  await expect(intake({bound:true,extraQueue:true})).rejects.toThrow('HS_EXACTLY_ONE_HANDLING_OR_FOLLOWUP_REQUIRED');expect(await count()).toBe(before)
  await expect(f.tenant(f.actor,tx=>tx.query('INSERT INTO ue_hs_intake_followups(organization_id,incident_id,incident_number) VALUES($1,$2,$3)',[f.org,f.historical,'retained-source-number']))).rejects.toThrow('NEW_UNBOUND_HS_FOLLOWUP_REQUIRED')
  expect((await f.db.query('SELECT id FROM workplace_incidents WHERE id=$1',[f.historical])).rows).toHaveLength(1);expect((await f.db.query('SELECT id FROM ue_hs_intake_followups WHERE incident_id=$1',[f.historical])).rows).toEqual([])
 })
 it('creates anonymous metadata follow-through without a hidden reporter or report read right',async()=>{
  const report=await intake({anonymous:true,userId:f.member}),row=(await f.db.query('SELECT * FROM ue_hs_intake_followups WHERE id=$1',[report.followupId])).rows[0]
  expect(row).toMatchObject({incident_number:report.incidentNumber,authority_state:'authority_pending',owner_user_id:null,acknowledged_by:null});expect(Object.keys(row).join(' ')).not.toMatch(/reporter|created_by|description|witness|member_user|submitted_by/)
  expect((await f.db.query('SELECT user_id,details FROM audit_logs WHERE resource_type=$1 AND resource_id=$2',['ue_hs_intake_followups',report.followupId])).rows).toEqual([{user_id:null,details:{version:1,authorityState:'authority_pending'}}])
  for(const user of [f.member,f.actor,'unrelated'])expect((await f.tenant(user,tx=>tx.query('SELECT id FROM ue_hs_intake_followups WHERE id=$1',[report.followupId]))).rows).toEqual([])
  expect((await f.tenant('delegator',tx=>tx.query('SELECT id,authority_state FROM ue_hs_intake_followups WHERE id=$1',[report.followupId]))).rows).toEqual([{id:report.followupId,authority_state:'authority_pending'}]);expect((await f.tenant('delegator',tx=>tx.query('SELECT description FROM workplace_incidents WHERE id=$1',[report.id]))).rows).toEqual([])
 })
 it('binds ownership and acknowledgment to a live operational actor while authority stays pending',async()=>{
  const report=await intake({userId:f.member})
  await expect(f.tenant('delegator',tx=>tx.query('UPDATE ue_hs_intake_followups SET owner_user_id=$2 WHERE id=$1',[report.followupId,f.actor]))).rejects.toThrow('HS_FOLLOWUP_OWNER_MUST_BE_CURRENT_ACTOR')
  await f.run(actor('delegator'),async tx=>{await f.db.query('UPDATE ue_hs_intake_followups SET owner_user_id=$2 WHERE id=$1',[report.followupId,'delegator']);await audit(tx,'delegator','health_safety.followup.ownership_taken','ue_hs_intake_followups',report.followupId,{version:2,authorityState:'authority_pending'})})
  await f.run(actor('delegator'),async tx=>{await f.db.query('UPDATE ue_hs_intake_followups SET acknowledged_by=$2 WHERE id=$1',[report.followupId,'delegator']);await audit(tx,'delegator','health_safety.followup.acknowledged','ue_hs_intake_followups',report.followupId,{version:3,authorityState:'authority_pending'})})
  expect((await f.db.query('SELECT owner_user_id,acknowledged_by,authority_state,version,acknowledged_at IS NOT NULL AS acknowledged FROM ue_hs_intake_followups WHERE id=$1',[report.followupId])).rows).toEqual([{owner_user_id:'delegator',acknowledged_by:'delegator',authority_state:'authority_pending',version:3,acknowledged:true}])
  await expect(f.tenant('delegator',tx=>tx.query("UPDATE ue_hs_intake_followups SET authority_state='resolved' WHERE id=$1",[report.followupId]))).rejects.toThrow('HS_FOLLOWUP_RECEIPT_AND_AUTHORITY_STATE_IMMUTABLE');await expect(f.tenant('delegator',tx=>tx.query('UPDATE ue_hs_intake_followups SET acknowledged_by=$2 WHERE id=$1',[report.followupId,'delegator']))).rejects.toThrow('HS_FOLLOWUP_TRANSITION_UNAVAILABLE')
 })
 it('couples every metadata version to its immutable actual audit and rolls missing versions back',async()=>{
  const report=await intake({userId:f.member})
  await expect(f.run(actor('delegator'),async tx=>{await f.db.query('UPDATE ue_hs_intake_followups SET owner_user_id=$2 WHERE id=$1',[report.followupId,'delegator']);await f.db.query('UPDATE ue_hs_intake_followups SET acknowledged_by=$2 WHERE id=$1',[report.followupId,'delegator']);await audit(tx,'delegator','health_safety.followup.acknowledged','ue_hs_intake_followups',report.followupId,{version:3,authorityState:'authority_pending'})})).rejects.toThrow('HS_WORKFLOW_ATOMIC_AUDIT_REQUIRED')
  expect((await f.db.query('SELECT owner_user_id,acknowledged_by,version FROM ue_hs_intake_followups WHERE id=$1',[report.followupId])).rows).toEqual([{owner_user_id:null,acknowledged_by:null,version:1}]);expect((await f.db.query('SELECT action FROM audit_logs WHERE resource_type=$1 AND resource_id=$2',['ue_hs_intake_followups',report.followupId])).rows).toEqual([{action:'health_safety.followup.opened'}])
  await expect(f.db.query("UPDATE audit_logs SET resource_type='other' WHERE resource_id=$1",[report.followupId])).rejects.toThrow('HS_WORKFLOW_AUDIT_IMMUTABLE');await expect(f.db.query('DELETE FROM audit_logs WHERE resource_id=$1',[report.followupId])).rejects.toThrow('HS_WORKFLOW_AUDIT_IMMUTABLE')
 })
 it('retains case and administrator fences beside broad permissive policies',async()=>{
  const report=await intake({userId:f.member});await f.db.exec('CREATE POLICY unreviewed_wide ON ue_hs_intake_followups FOR ALL TO union_eyes_runtime USING(true) WITH CHECK(true);CREATE POLICY unreviewed_wide ON ue_hs_committee_case_contexts FOR ALL TO union_eyes_runtime USING(true) WITH CHECK(true)')
  try{for(const user of [f.member,f.actor,'unrelated']){expect((await f.tenant(user,tx=>tx.query('SELECT id FROM ue_hs_intake_followups WHERE id=$1',[report.followupId]))).rows).toEqual([]);expect((await f.tenant(user,tx=>tx.query('UPDATE ue_hs_intake_followups SET owner_user_id=$2 WHERE id=$1 RETURNING id',[report.followupId,user]))).rows).toEqual([])}expect((await f.tenant('unrelated',tx=>tx.query('SELECT id FROM ue_hs_committee_case_contexts'))).rows).toEqual([])}finally{await f.db.exec('DROP POLICY unreviewed_wide ON ue_hs_intake_followups;DROP POLICY unreviewed_wide ON ue_hs_committee_case_contexts')}
  await expect(f.db.query('DELETE FROM ue_hs_intake_followups WHERE id=$1',[report.followupId])).rejects.toThrow('HS_FOLLOWUP_RETAINED')
 })
})
