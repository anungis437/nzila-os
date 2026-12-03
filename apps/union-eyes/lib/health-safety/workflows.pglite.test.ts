/** Actual services/canonical auth/forced RLS/audit; transaction transport adapted to PGlite, not served HTTP. */
import {randomUUID} from 'node:crypto'
import {SQL} from 'drizzle-orm'
import {PgDialect} from 'drizzle-orm/pg-core'
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {healthSafetyWorkflowFixture} from '@/db/__tests__/health-safety-workflow-testkit'
const port=vi.hoisted(()=>({run:null as null|((actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>Promise<unknown>),failAction:''}))
vi.mock('@/db/db',()=>({db:{}}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:(actor:{organizationId:string;userId:string},work:(tx:RLSTx)=>Promise<unknown>)=>{if(!port.run)throw Error('Actual canonical component transaction missing');return port.run(actor,work)}}))
vi.mock('@/lib/audit/atomic-audit',async()=>{const actual=await vi.importActual<typeof import('@/lib/audit/atomic-audit')>('@/lib/audit/atomic-audit');return {persistAtomicAudit:async(...args:Parameters<typeof actual.persistAtomicAudit>)=>{if(port.failAction===args[1].action){port.failAction='';throw Error('Controlled mandatory workflow audit failure')}return actual.persistAtomicAudit(...args)}}})
import {submitIncident} from './incident-intake'
import {readIncident} from './incident-records'
import {listCommitteeContexts,proposeCommitteeContext,handleCommitteeContext,readCommitteeContextIncidents,listIntakeFollowups,handleIntakeFollowup} from './workflows'
let f:Awaited<ReturnType<typeof healthSafetyWorkflowFixture>>
const actor=(userId=f.actor)=>({organizationId:f.org,userId})
const report=()=>({incidentType:'injury',severity:'minor',incidentDate:new Date().toISOString(),locationDescription:'PRIVATE-LOCATION',description:'PRIVATE-MEDICAL-NARRATIVE',whatHappened:'PRIVATE-WITNESS',reportedByName:'PRIVATE-REPORTER'})
beforeAll(async()=>{f=await healthSafetyWorkflowFixture();port.run=f.run;vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1')},60000)
afterAll(async()=>{port.run=null;vi.unstubAllEnvs();await f?.db.close()})
describe('actual source context and intake follow-through product',()=>{
 it('refuses invalid calendar, wall-clock, offset and conflicting time aliases before any incident/follow-through/audit',async()=>{
  const counts=async()=>(await f.db.query('SELECT (SELECT count(*) FROM workplace_incidents)::int AS incidents,(SELECT count(*) FROM ue_hs_intake_followups)::int AS followups,(SELECT count(*) FROM audit_logs)::int AS audits')).rows
  const before=await counts()
  const invalidInputs=[
   ...['2026-02-31','2025-02-29','2026-04-31','2026-00-10','2026-13-10','2026-01-00'].map(incidentDate=>({incidentDate,incidentTime:'10:30'})),
   ...['24:00','23:60','10:30:00','1:30','10:30Z','10:30-04:00','',null].map(incidentTime=>({incidentDate:'2026-03-15',incidentTime})),
   ...['2026-03-15T24:00:00Z','2026-03-15T23:59:60Z','2026-03-15T10:30:00+24:00','2026-03-15T10:30:00-04:60','2026-02-31T10:30:00Z','March 15, 2026'].map(incidentDate=>({incidentDate})),
   {incidentDate:'2026-03-15T10:30:12.123-04:00',incidentTime:'10:30'},
   {incidentDate:'2026-03-15T00:00:00Z',incidentTime:'10:30'},
   {incidentDate:0,incidentTime:'10:30'},
  ]
  for(const invalid of invalidInputs)await expect(submitIncident(actor(f.member),{...report(),...invalid})).rejects.toMatchObject({code:'VALIDATION_ERROR'})
  expect(await counts()).toEqual(before)
 })
 it('stores a real leap-day alias and a canonical offset instant without depending on the server timezone or replacing canonical seconds',async()=>{
  for(const [input,expected] of [[{incidentDate:'2024-02-29',incidentTime:'10:30'},'2024-02-29T10:30:00.000Z'],[{incidentDate:'2026-03-15T10:30:12.123-04:00'},'2026-03-15T14:30:12.123Z']] as const){
   const result=await submitIncident(actor(),{...report(),...input,caseBinding:{kind:'claim',id:f.caseId}})
   const stored=await readIncident(actor(),result.receipt.id)
   expect(new Date(stored.data.incidentDate).toISOString()).toBe(expected)
  }
 })
 it.each([['equipment_failure','property_damage'],['chemical_spill','environmental']])('persists supported form alias %s with major severity through strict validation and real audited intake',async(incidentType,expectedType)=>{
  const result=await submitIncident(actor(),{...report(),incidentType,severity:'major',caseBinding:{kind:'claim',id:f.caseId}})
  const stored=await readIncident(actor(),result.receipt.id)
  expect(stored.data).toMatchObject({incidentType:expectedType,severity:'serious'})
  expect((await f.db.query('SELECT count(*)::int AS count FROM audit_logs WHERE resource_id=$1 AND action=$2',[result.receipt.id,'health_safety.incident.submitted'])).rows).toEqual([{count:1}])
 })
 it('refuses malformed attribution flags, witness values, narrative objects and prototype enum keys before any write',async()=>{
  const before=(await f.db.query('SELECT count(*)::int AS count FROM workplace_incidents')).rows
  for(const malformed of [{isAnonymous:'true'},{witnessesPresent:'false'},{witnessNames:'PRIVATE-NAME'},{witnessNames:[{name:'PRIVATE-NAME'}]},{description:{text:'PRIVATE-NARRATIVE'}},{incidentType:'constructor'},{severity:'toString'}])await expect(submitIncident(actor(f.member),{...report(),...malformed})).rejects.toMatchObject({code:'VALIDATION_ERROR'})
  expect((await f.db.query('SELECT count(*)::int AS count FROM workplace_incidents')).rows).toEqual(before)
 })
 it('persists structured injury and witness facts in their actual columns under the governed intake/read boundary',async()=>{
  const result=await submitIncident(actor(),{...report(),incidentType:'fall',severity:'fatal',injuredPersonName:'Protected Person',bodyPartAffected:'head',injuryNature:'other',treatmentProvided:'Emergency response',witnessesPresent:true,witnessNames:['Witness One'],caseBinding:{kind:'claim',id:f.caseId}})
  const stored=await readIncident(actor(),result.receipt.id)
  expect(stored.data).toMatchObject({incidentType:'fall',severity:'fatal',injuredPersonName:'Protected Person',bodyPartAffected:'head',injuryNature:'other',treatmentProvided:'Emergency response',witnessesPresent:true,witnessNames:['Witness One']})
  expect(JSON.stringify(stored.data.metadata??{})).not.toMatch(/Protected Person|Witness One/)
  await expect(readIncident(actor(f.member),result.receipt.id)).rejects.toMatchObject({code:'NOT_FOUND'})
 })
 it('records an anonymous real follow-through receipt, permits current operational ownership and never grants content access',async()=>{
  const result=await submitIncident(actor(f.member),{...report(),isAnonymous:true}),followup=result.receipt.followup
  expect(followup).toMatchObject({authorityState:'authority_pending',ownerAssigned:false,acknowledged:false});expect(JSON.stringify(result)).not.toMatch(/PRIVATE-/)
  if(!followup)throw Error('Actual follow-through receipt missing')
  const queue=await listIntakeFollowups(actor('delegator'))
  expect(queue).toMatchObject({scope:'operational_receipt_metadata_only',contentAccess:false,clinicalResolution:false});expect(JSON.stringify(queue)).not.toMatch(/PRIVATE-|reporter|witness|description/)
  for(const user of [f.member,f.actor,'unrelated'])await expect(listIntakeFollowups(actor(user))).rejects.toMatchObject({code:'FORBIDDEN'})
  const claimed=await handleIntakeFollowup(actor('delegator'),followup.id,{action:'take_ownership',expectedVersion:1})
  expect(claimed.data).toMatchObject({ownerUserId:'delegator',version:2,authorityState:'authority_pending'})
  const ack=await handleIntakeFollowup(actor('delegator'),followup.id,{action:'acknowledge',expectedVersion:2})
  expect(ack.data).toMatchObject({acknowledgedBy:'delegator',version:3,authorityState:'authority_pending'});expect(ack.data.acknowledgedAt).not.toBeNull()
  await expect(handleIntakeFollowup(actor('delegator'),followup.id,{action:'acknowledge',expectedVersion:2})).rejects.toMatchObject({code:'CONFLICT'})
  await expect(handleIntakeFollowup(actor('delegator'),followup.id,{action:'resolve',expectedVersion:3})).rejects.toMatchObject({code:'NOT_IMPLEMENTED'})
  await expect(readIncident(actor('delegator'),result.receipt.id)).rejects.toMatchObject({code:'NOT_FOUND'})
  expect((await f.db.query('SELECT user_id FROM audit_logs WHERE resource_id=$1 AND action=$2',[followup.id,'health_safety.followup.opened'])).rows).toEqual([{user_id:null}])
 })
 it('projects only validated committee options from the entitled source and refuses malformed transport before a read receipt',async()=>{
  const foreign=randomUUID(),foreignCommittee=randomUUID(),binding={kind:'claim' as const,id:f.caseId}
  await f.seed(()=>f.db.query("INSERT INTO joint_hs_committees(id,organization_id,workplace_name,committee_name,established_date,worker_representatives) VALUES($1,$2,'FOREIGN-PRIVATE-WORKPLACE','FOREIGN-PRIVATE-COMMITTEE',CURRENT_DATE,'[]'::jsonb)",[foreignCommittee,foreign]))
  const valid=await listCommitteeContexts(actor(),binding)
  expect(valid.committees).toEqual([{id:f.committeeId,name:'Synthetic source context committee',workplace:'Synthetic workplace'}])
  expect(JSON.stringify(valid)).not.toMatch(/FOREIGN-PRIVATE/)
  const row={id:f.committeeId,name:'Synthetic source context committee',workplace:'Synthetic workplace'}
  const malformed=[[],[{}],[{options:null}],[{options:[{...row,id:'not-a-uuid'}]}],[{options:[{...row,name:' '}]}],[{options:[{...row,workplace:7}]}],[{options:[{id:row.id,name:row.name}]}],[{options:[{...row,organization_id:foreign}]}],[{options:[row,row]}],[{options:Array.from({length:51},()=>row)}]]
  const original=port.run;if(!original)throw Error('Actual component transaction missing')
  const audits=(await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n
  for(const source of malformed){
   let reads=0
   port.run=(context,work)=>original(context,tx=>work(new Proxy(tx,{get(target,key,receiver){
    if(key==='execute')return async(query:Parameters<RLSTx['execute']>[0])=>{
     const actual=await target.execute(query)
     if(query instanceof SQL&&/^\s*SELECT public\.ue_hs_committee_options\(/.test(new PgDialect().sqlToQuery(query).sql)){reads++;return source}
     return actual
    }
    const value=Reflect.get(target,key,receiver);return typeof value==='function'?value.bind(target):value
   }})))
   try{await expect(listCommitteeContexts(actor(),binding)).rejects.toMatchObject({code:'NOT_IMPLEMENTED'});expect(reads).toBe(1)}finally{port.run=original}
  }
  expect((await f.db.query('SELECT count(*)::int AS n FROM audit_logs')).rows[0].n).toBe(audits)
 })
 it('offers a reviewed committee context only as an intersection with current entitled case handling',async()=>{
  const input={committeeId:f.committeeId,caseBinding:{kind:'claim',id:f.caseId},sourceInstrument:'Synthetic source review reference'}
  for(const user of [f.member,'unrelated','delegator'])await expect(proposeCommitteeContext(actor(user),input)).rejects.toMatchObject({code:'FORBIDDEN'})
  const options=await listCommitteeContexts(actor(),input.caseBinding);expect(options.committees).toEqual([{id:f.committeeId,name:'Synthetic source context committee',workplace:'Synthetic workplace'}])
  const proposed=await proposeCommitteeContext(actor(),input),id=proposed.data.id
  await expect(readCommitteeContextIncidents(actor(),id)).rejects.toMatchObject({code:'NOT_FOUND'})
  const reviewed=await handleCommitteeContext(actor(),id,{action:'review',expectedVersion:1});expect(reviewed.data).toMatchObject({status:'reviewed',proposedBy:f.actor,reviewedBy:f.actor,version:2})
  const incident=await submitIncident(actor(),{...report(),caseBinding:input.caseBinding});expect(incident.receipt).not.toHaveProperty('followup')
  const admitted=await readCommitteeContextIncidents(actor(),id)
  expect(admitted.scope).toBe('reviewed_context_intersected_with_current_case_authority')
  expect(admitted.data).toEqual(expect.arrayContaining([expect.objectContaining({id:incident.receipt.id,description:'PRIVATE-MEDICAL-NARRATIVE'})]))
  await expect(readCommitteeContextIncidents(actor('unrelated'),id)).rejects.toMatchObject({code:'NOT_FOUND'})
  await handleCommitteeContext(actor(),id,{action:'revoke',expectedVersion:2});await expect(readCommitteeContextIncidents(actor(),id)).rejects.toMatchObject({code:'NOT_FOUND'})
  expect((await f.db.query('SELECT status,version FROM ue_hs_committee_case_contexts WHERE id=$1',[id])).rows).toEqual([{status:'revoked',version:3}])
 })
 it('rolls the actual incident, follow-through and all receipts back if mandatory opening audit fails',async()=>{
  const before=(await f.db.query('SELECT (SELECT count(*) FROM workplace_incidents)::int AS reports,(SELECT count(*) FROM ue_hs_intake_followups)::int AS queue,(SELECT count(*) FROM audit_logs)::int AS audits')).rows
  port.failAction='health_safety.followup.opened'
  await expect(submitIncident(actor(f.member),report())).rejects.toThrow('Controlled mandatory workflow audit failure')
  expect((await f.db.query('SELECT (SELECT count(*) FROM workplace_incidents)::int AS reports,(SELECT count(*) FROM ue_hs_intake_followups)::int AS queue,(SELECT count(*) FROM audit_logs)::int AS audits')).rows).toEqual(before)
  const proposed=await proposeCommitteeContext(actor(),{committeeId:f.committeeId,caseBinding:{kind:'claim',id:f.caseId},sourceInstrument:'Synthetic next reviewed context reference'})
  port.failAction='health_safety.committee_context.reviewed'
  await expect(handleCommitteeContext(actor(),proposed.data.id,{action:'review',expectedVersion:1})).rejects.toThrow('Controlled mandatory workflow audit failure')
  expect((await f.db.query('SELECT status,reviewed_by,version FROM ue_hs_committee_case_contexts WHERE id=$1',[proposed.data.id])).rows).toEqual([{status:'proposed',reviewed_by:null,version:1}])
 })
 it('refuses missing workflow installation before unbound intake writes instead of inventing an empty-success receipt',async()=>{
  const before=(await f.db.query('SELECT count(*)::int AS count FROM workplace_incidents')).rows
  await f.db.exec('ALTER FUNCTION public.ue_hs_metadata_administrator(uuid) RENAME TO ue_hs_test_missing_metadata_administrator')
  try{await expect(submitIncident(actor(f.member),report())).rejects.toMatchObject({code:'NOT_IMPLEMENTED'});expect((await f.db.query('SELECT count(*)::int AS count FROM workplace_incidents')).rows).toEqual(before)}finally{await f.db.exec('ALTER FUNCTION public.ue_hs_test_missing_metadata_administrator(uuid) RENAME TO ue_hs_metadata_administrator')}
 })
})
