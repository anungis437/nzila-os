/** Actual services, canonical membership/session SQL, mandatory audit and RLS; transaction transport adapted to PGlite. */
import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { healthSafetyWorkflowFixture } from '@/db/__tests__/health-safety-workflow-testkit'
import { decideCase } from '@/lib/authority/store/route-adapter'
const port=vi.hoisted(()=>({run:null as null|((actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>Promise<unknown>),failAudit:false}))
vi.mock('@/db/db',()=>({db:{}}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:(actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>{
 if(!port.run)throw new Error('Actual component transaction fixture is not installed');return port.run(actor,work)
}}))
vi.mock('@/lib/audit/atomic-audit',async()=>{
 const actual=await vi.importActual<typeof import('@/lib/audit/atomic-audit')>('@/lib/audit/atomic-audit')
 return {persistAtomicAudit:async(...args:Parameters<typeof actual.persistAtomicAudit>)=>{if(port.failAudit){port.failAudit=false;throw new Error('Controlled mandatory audit failure')}return actual.persistAtomicAudit(...args)}}
})
import { submitIncident,eligibleIncidentCases,incidentCaseHandlingEligibility } from './incident-intake'
import { listIncidents,readIncident,handleIncident } from './incident-records'
let f:Awaited<ReturnType<typeof healthSafetyWorkflowFixture>>
const report=()=>({incidentType:'injury',severity:'minor',incidentDate:new Date().toISOString(),locationDescription:'PRIVATE-LOCATION',description:'PRIVATE-MEDICAL-NARRATIVE',whatHappened:'PRIVATE-WITNESS-CONTACT',reportedByName:'PRIVATE-REPORTER'})
const actor=()=>({organizationId:f.org,userId:f.actor})
beforeAll(async()=>{
 f=await healthSafetyWorkflowFixture()
 port.run=f.run
 vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1')
},60000)
afterAll(async()=>{port.run=null;vi.unstubAllEnvs();await f?.db.close()})
describe('actual incident product services under current case authority',()=>{
 it('offers only eligible case references, records a new typed intake and returns a privacy-safe real receipt',async()=>{
  const decision=await port.run!(actor(),tx=>decideCase(tx,{...actor(),caseId:f.caseId,action:'case:read_third_party_restricted'})) as {effect:string;reasons:unknown}
  expect(decision.effect,JSON.stringify(decision.reasons)).toBe('allow')
  expect(await eligibleIncidentCases(actor(),'SAFE-CASE')).toMatchObject({cases:[{kind:'claim',id:f.caseId,reference:'SAFE-CASE-REFERENCE'}],scope:'current_restricted_case_handling_authority'})
  expect(await eligibleIncidentCases({organizationId:f.org,userId:'unrelated'},'')).toMatchObject({cases:[]})
  const result=await submitIncident(actor(),{...report(),caseBinding:{kind:'claim',id:f.caseId}})
  expect(result).toMatchObject({receipt:{submitted:true,caseBound:true,reportingMode:'attributed'},scope:'submission_receipt'})
  expect(JSON.stringify(result)).not.toMatch(/PRIVATE-/)
  const id=result.receipt.id
  expect(await readIncident(actor(),id)).toMatchObject({data:{description:'PRIVATE-MEDICAL-NARRATIVE',whatHappened:'PRIVATE-WITNESS-CONTACT'}})
  expect((await f.db.query('SELECT bound_by FROM ue_health_safety_incident_bindings WHERE incident_id=$1',[id])).rows).toEqual([{bound_by:f.actor}])
  expect((await f.db.query('SELECT content_hash IS NOT NULL AS chained FROM audit_logs WHERE resource_id=$1',[id])).rows.every(row=>row.chained===true)).toBe(true)
  await expect(readIncident({organizationId:f.org,userId:'unrelated'},id)).rejects.toMatchObject({code:'NOT_FOUND'})
  expect(await listIncidents({organizationId:f.org,userId:'unrelated'},new URLSearchParams({search:'PRIVATE'}))).toMatchObject({data:[],pagination:{total:0},scope:'current_restricted_case_authority'})
 })
 it('answers only a current typed-case eligibility decision without conferring member or unrelated binding rights',async()=>{
  expect(await incidentCaseHandlingEligibility(actor(),{kind:'claim',id:f.caseId})).toMatchObject({eligible:true})
  for(const userId of [f.member,'unrelated']){
   expect(await incidentCaseHandlingEligibility({organizationId:f.org,userId},{kind:'claim',id:f.caseId})).toMatchObject({eligible:false})
   await expect(submitIncident({organizationId:f.org,userId},{...report(),caseBinding:{kind:'claim',id:f.caseId}})).rejects.toMatchObject({code:'FORBIDDEN'})
  }
  expect(await incidentCaseHandlingEligibility(actor(),{kind:'grievance',id:f.caseId})).toMatchObject({eligible:false})
  await expect(incidentCaseHandlingEligibility(actor(),{kind:'claim',id:'malformed'})).rejects.toMatchObject({code:'VALIDATION_ERROR'})
  const submitted=await submitIncident({organizationId:f.org,userId:f.member},report())
  expect(submitted).toMatchObject({receipt:{caseBound:false,reportingMode:'attributed'},scope:'submission_receipt'})
  await expect(readIncident({organizationId:f.org,userId:f.member},submitted.receipt.id)).rejects.toMatchObject({code:'NOT_FOUND'})
 })
 it('retains anonymous unbound intake with a null audit user and refuses anonymous binding before mutation',async()=>{
  const before=(await f.db.query('SELECT count(*)::int AS n FROM workplace_incidents')).rows[0].n
  await expect(submitIncident(actor(),{...report(),isAnonymous:true,caseBinding:{kind:'claim',id:f.caseId}})).rejects.toMatchObject({code:'NOT_IMPLEMENTED'})
  expect((await f.db.query('SELECT count(*)::int AS n FROM workplace_incidents')).rows[0].n).toBe(before)
  const result=await submitIncident(actor(),{...report(),isAnonymous:true})
  expect(result.receipt).toMatchObject({caseBound:false,reportingMode:'anonymous'})
  const id=result.receipt.id
  expect((await f.db.query('SELECT created_by,updated_by,reported_by_name FROM workplace_incidents WHERE id=$1',[id])).rows).toEqual([{created_by:'anonymous',updated_by:null,reported_by_name:null}])
  expect((await f.db.query('SELECT user_id,details FROM audit_logs WHERE resource_id=$1',[id])).rows).toEqual([{user_id:null,details:expect.objectContaining({reportingMode:'anonymous',caseBound:false})}])
  await expect(readIncident(actor(),id)).rejects.toMatchObject({code:'NOT_FOUND'})
 })
 it('returns explicit capability-unavailable when a required programme function is missing, before a read or audit',async()=>{
  const before=(await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n
  await f.db.exec('ALTER FUNCTION public.ue_hs_next_incident_number(uuid) RENAME TO ue_hs_test_unavailable')
  try{await expect(listIncidents(actor(),new URLSearchParams())).rejects.toMatchObject({code:'NOT_IMPLEMENTED'});expect((await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n).toBe(before)}
  finally{await f.db.exec('ALTER FUNCTION public.ue_hs_test_unavailable(uuid) RENAME TO ue_hs_next_incident_number')}
 })
 it('keeps strict input, binding provenance, mandatory-audit rollback and current case authority for corrections/closure/archive',async()=>{
  for(const input of [{...report(),organizationId:f.org},{...report(),claimId:f.caseId},{...report(),createdBy:f.actor},{...report(),caseBinding:{kind:'claim',id:f.caseId,boundBy:'forged'}}])await expect(submitIncident(actor(),input)).rejects.toBeTruthy()
  await expect(submitIncident(actor(),{...report(),caseBinding:{kind:'claim',id:randomUUID()}})).rejects.toMatchObject({code:'FORBIDDEN'})
  const before=(await f.db.query('SELECT count(*)::int AS n FROM workplace_incidents')).rows[0].n
  port.failAudit=true
  await expect(submitIncident(actor(),{...report(),caseBinding:{kind:'claim',id:f.caseId}})).rejects.toThrow('Controlled mandatory audit failure')
  expect((await f.db.query('SELECT count(*)::int AS n FROM workplace_incidents')).rows[0].n).toBe(before)
  const result=await submitIncident(actor(),{...report(),caseBinding:{kind:'claim',id:f.caseId}}),id=result.receipt.id
  await expect(handleIncident({organizationId:f.org,userId:'unrelated'},id,'correct',{description:'unauthorized'})).rejects.toMatchObject({code:'NOT_FOUND'})
  expect(await handleIncident(actor(),id,'correct',{description:'Authorized correction'})).toMatchObject({data:{description:'Authorized correction'}})
  expect(await handleIncident(actor(),id,'close')).toMatchObject({data:{status:'closed'}})
  expect(await handleIncident(actor(),id,'archive')).toMatchObject({data:{id,status:'archived'}})
  await expect(readIncident(actor(),id)).rejects.toMatchObject({code:'NOT_FOUND'})
  expect((await f.db.query('SELECT id FROM workplace_incidents WHERE id=$1',[id])).rows).toHaveLength(1)
 })
})
