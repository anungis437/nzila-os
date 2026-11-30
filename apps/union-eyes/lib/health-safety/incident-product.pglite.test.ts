/** Actual services, canonical membership/session SQL, mandatory audit and RLS; transaction transport adapted to PGlite. */
import { afterAll,beforeAll,describe,expect,it,vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import {SQL} from 'drizzle-orm'
import {PgDialect} from 'drizzle-orm/pg-core'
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
 it('projects exact case-reference options and rejects malformed or foreign source rows after a real scoped SQL read',async()=>{
  const foreign=randomUUID(),foreignCase=randomUUID()
  await f.seed(()=>f.db.query("INSERT INTO claims(id,claim_id,organization_id,member_id,status,claim_number) VALUES($1,$2,$3,$4,'under_review','FOREIGN-CASE-PRIVATE')",[randomUUID(),foreignCase,foreign,f.member]))
  const valid=await eligibleIncidentCases(actor(),'SAFE-CASE')
  expect(valid.cases).toEqual([{kind:'claim',id:f.caseId,reference:'SAFE-CASE-REFERENCE'}])
  expect(JSON.stringify(await eligibleIncidentCases(actor(),'FOREIGN-CASE'))).not.toContain('FOREIGN-CASE-PRIVATE')
  const row={kind:'claim',id:f.caseId,reference:'SAFE-CASE-REFERENCE',organization_id:f.org}
  const malformed=[null,[{...row,kind:'person'}],[{...row,id:'not-a-uuid'}],[{...row,reference:9}],[{...row,reference:' '}],[{...row,organization_id:foreign}],[{...row,description:'PRIVATE-NARRATIVE'}],[row,row],Array.from({length:51},()=>row)]
  const original=port.run;if(!original)throw Error('Actual component transaction missing')
  const audits=(await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n
  for(const source of malformed){
   let reads=0
   port.run=(context,work)=>original(context,tx=>work(new Proxy(tx,{get(target,key,receiver){
    if(key==='execute')return async(query:Parameters<RLSTx['execute']>[0])=>{
     const actual=await target.execute(query)
     if(query instanceof SQL&&new PgDialect().sqlToQuery(query).sql.includes('eligible ORDER BY')){reads++;return source}
     return actual
    }
    const value=Reflect.get(target,key,receiver);return typeof value==='function'?value.bind(target):value
   }})))
   try{await expect(eligibleIncidentCases(actor(),'SAFE-CASE')).rejects.toMatchObject({code:'NOT_IMPLEMENTED'});expect(reads).toBe(1)}finally{port.run=original}
  }
  expect((await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n).toBe(audits)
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
 it('applies validated enum filters and literal escaped search within current case read authority',async()=>{
  const literal='FILTER-50%_off\\literal'
  const submitted=await submitIncident(actor(),{...report(),description:literal,caseBinding:{kind:'claim',id:f.caseId}})
  await submitIncident(actor(),{...report(),description:'FILTER-50XXoff\\literal',caseBinding:{kind:'claim',id:f.caseId}})
  const params=new URLSearchParams({search:literal,status:'all',severity:'all',incidentType:'all'})
  expect(await listIncidents(actor(),params)).toMatchObject({data:[{id:submitted.receipt.id}],pagination:{total:1}})
  expect(await listIncidents(actor(),new URLSearchParams({search:literal,status:'reported',severity:'minor',incidentType:'injury'}))).toMatchObject({data:[{id:submitted.receipt.id}],pagination:{total:1}})
  expect(await listIncidents(actor(),new URLSearchParams({search:literal,severity:'critical'}))).toMatchObject({data:[],pagination:{total:0}})
  expect(await listIncidents({organizationId:f.org,userId:'unrelated'},params)).toMatchObject({data:[],pagination:{total:0}})
  const audits=(await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n
  for(const filter of [{status:'not-a-status'},{severity:'galaxy'},{incidentType:'constructor'},{search:'x'.repeat(101)}] as Array<Record<string,string>>){
   await expect(listIncidents(actor(),new URLSearchParams(filter))).rejects.toMatchObject({code:'VALIDATION_ERROR'})
  }
  expect((await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n).toBe(audits)
  expect(await listIncidents(actor(),new URLSearchParams({search:'x'.repeat(100)}))).toMatchObject({data:[],pagination:{total:0}})
 })
 it('validates varchar-backed incident statuses before a transaction and preserves scoped legacy read filters',async()=>{
  for(const status of ['reported','investigating','resolved','closed','open','archived']){
   const result=await listIncidents(actor(),new URLSearchParams({status}))
   expect(result.data.every(row=>row.status===status)).toBe(true)
   expect(result.scope).toBe('current_restricted_case_authority')
   if(status==='archived')expect(result).toMatchObject({data:[],pagination:{total:0}})
  }
  const original=port.run;if(!original)throw Error('Actual component transaction missing')
  let transactions=0
  const audits=(await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n
  port.run=(context,work)=>{transactions++;return original(context,work)}
  try{
   for(const status of ['not-a-status','constructor','__proto__','CLOSED',' closed '])await expect(listIncidents(actor(),new URLSearchParams({status}))).rejects.toMatchObject({code:'VALIDATION_ERROR'})
   expect(transactions).toBe(0)
  }finally{port.run=original}
  expect((await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n).toBe(audits)
  expect(await listIncidents({organizationId:f.org,userId:'unrelated'},new URLSearchParams({status:'reported'}))).toMatchObject({data:[],pagination:{total:0}})
 })
 it('stamps a real close date only on an authorized close and rolls the date, status and audit back together',async()=>{
  const {receipt:{id}}=await submitIncident(actor(),{...report(),caseBinding:{kind:'claim',id:f.caseId}})
  const snapshot=async()=>(await f.db.query('SELECT status,closed_date,description FROM workplace_incidents WHERE id=$1',[id])).rows[0]
  const before=await snapshot(),auditCount=async()=>Number((await f.db.query('SELECT count(*)::int AS n FROM audit_logs WHERE resource_id=$1',[id])).rows[0].n)
  const audits=await auditCount()
  for(const patch of [{status:'closed'},{closedDate:new Date().toISOString()},{incidentNumber:'forged'}])await expect(handleIncident(actor(),id,'correct',patch)).rejects.toMatchObject({code:'VALIDATION_ERROR'})
  await expect(handleIncident({organizationId:f.org,userId:'unrelated'},id,'close')).rejects.toMatchObject({code:'NOT_FOUND'})
  expect(await snapshot()).toEqual(before);expect(await auditCount()).toBe(audits)
  port.failAudit=true
  await expect(handleIncident(actor(),id,'close')).rejects.toThrow('Controlled mandatory audit failure')
  expect(await snapshot()).toEqual(before);expect(await auditCount()).toBe(audits)
  const start=Number((await f.db.query('SELECT extract(epoch FROM clock_timestamp())*1000 AS ms')).rows[0].ms)
  const closed=await handleIncident(actor(),id,'close')
  expect(closed.data).toMatchObject({id,status:'closed'})
  const stored=await snapshot(),closedTime=Number((await f.db.query('SELECT extract(epoch FROM closed_date)*1000 AS ms FROM workplace_incidents WHERE id=$1',[id])).rows[0].ms)
  const end=Number((await f.db.query('SELECT extract(epoch FROM clock_timestamp())*1000 AS ms')).rows[0].ms)
  expect(Number.isFinite(closedTime)).toBe(true);expect(closedTime).toBeGreaterThanOrEqual(Math.floor(start));expect(closedTime).toBeLessThanOrEqual(Math.ceil(end))
  const [measure]=(await f.db.query("SELECT extract(epoch FROM (closed_date-reported_date))/86400 AS days FROM workplace_incidents WHERE id=$1",[id])).rows
  expect(Number(measure.days)).toBeGreaterThanOrEqual(0)
  expect(await auditCount()).toBe(audits+1)
  expect((await f.db.query("SELECT action,content_hash IS NOT NULL AS chained FROM audit_logs WHERE resource_id=$1 AND action='health_safety.incident.closed'",[id])).rows).toEqual([{action:'health_safety.incident.closed',chained:true}])
  await expect(handleIncident(actor(),id,'close')).rejects.toMatchObject({code:'CONFLICT'})
  expect(await auditCount()).toBe(audits+1)
  await handleIncident(actor(),id,'correct',{description:'Corrected after closure'})
  expect((await snapshot()).closed_date).toEqual(stored.closed_date)
  await handleIncident(actor(),id,'archive')
  expect((await snapshot()).closed_date).toEqual(stored.closed_date)
  await expect(readIncident(actor(),id)).rejects.toMatchObject({code:'NOT_FOUND'})
  expect(await listIncidents(actor(),new URLSearchParams({search:'Corrected after closure'}))).toMatchObject({data:[],pagination:{total:0}})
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
