/** Existing authority contracts over the actual owned same-build HTTP server.
 * Discovery executes none of the hooks below. No auth, kernel, database or API response is substituted.
 * HTTP stage: desktop + grep authority-http (7). Browser stage: desktop,mobile + grep authority-review-browser (8).
 */
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import pg from 'pg'
import {test,expect,type APIRequestContext} from '@playwright/test'
import {UE_TEST_USERS as U} from '../../tests/fixtures/test-users'
import {UE_TEST_ORGS} from '../../tests/fixtures/test-orgs'
import {runtimeRequestAs,loginRuntimePage} from '../helpers/runtime-auth'
import {registerOptionalCookieRejection} from '../helpers/auth'
import {ownedRuntimeOperatorUrl,readRuntimeFixtureAuth} from '../../scripts/runtime/fixture-auth'
import {DEFAULT_ISSUANCE_TEMPLATES} from '../../lib/authority/issuance'
import en from '../../messages/en-CA.json'
import fr from '../../messages/fr-CA.json'

const ORG=UE_TEST_ORGS.primary.id
const UUID=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const PEOPLE={president:U.executivePrimary,vice:U.governanceApprover,treasurer:U.financePreparer,officer:U.officerPrimary,member:U.memberPrimary,steward:U.stewardPrimaryTwo,foreign:U.memberSecondary} as const
type Person=keyof typeof PEOPLE
type RecordValue=Record<string,unknown>
type State={version:1;fingerprint:string;runId:string;httpComplete:boolean;rules:Record<string,string>;ownedMandates:string[];browserCompleted:string[];closed:boolean;officeId?:string;delegationId?:string;incomingOfficeId?:string;probeReviewId?:string;reviewId?:string;reviewMandateId?:string}
const statePath=()=>{
 const folder=process.env.UE_RUNTIME_STATE_DIR
 if(!folder||!path.isAbsolute(folder))throw Error('Explicit private owned runtime state directory required')
 return path.join(folder,'governed-authority-contexts-v1.json')
}
const object=(value:unknown):RecordValue=>{expect(value!==null&&typeof value==='object'&&!Array.isArray(value),'actual object receipt').toBe(true);return value as RecordValue}
const id=(value:unknown)=>{expect(typeof value==='string'&&UUID.test(value),'actual UUID receipt').toBe(true);return value as string}
const data=(body:unknown)=>{const record=object(body);expect(record.success,'actual successful receipt').toBe(true);return record.data}
const ownState=()=>{
 const operator=ownedRuntimeOperatorUrl(),fixture=readRuntimeFixtureAuth(operator)
 if(!fixture)throw Error('Actual private canonical fixture provenance required')
 return {operator,fingerprint:fixture.databaseFingerprint}
}
const loadState=()=>{
 const file=statePath();expect(statSync(file).mode&0o077,'private state mode').toBe(0)
 const state=JSON.parse(readFileSync(file,'utf8')) as State
 expect(state.version).toBe(1);expect(state.httpComplete,'real prior HTTP ceremony required').toBe(true)
 expect(state.fingerprint).toBe(ownState().fingerprint)
 id(state.runId);id(state.reviewId);id(state.reviewMandateId)
 return state
}

// The shared runtime configuration is sequential. Only the eighth successful
// profile closes this cohort's remaining grant; no existing fixture authority is touched.
const completeBrowserProfile=async(profile:string)=>{
 const current=loadState();expect(current.closed).toBe(false);expect(current.browserCompleted).not.toContain(profile)
 current.browserCompleted.push(profile)
 expect(current.browserCompleted.length).toBeLessThanOrEqual(8)
 if(current.browserCompleted.length===8){
  const president=await runtimeRequestAs(PEOPLE.president.userId,ORG)
  const db=new pg.Client({connectionString:ownState().operator})
  try{
   await db.connect();await db.query('BEGIN READ ONLY')
   expect((await db.query("SELECT current_setting('transaction_read_only') AS read_only")).rows[0].read_only).toBe('on')
   const revoked=await president.post(`/api/governance/authority/mandates/${id(current.reviewMandateId)}/state`,{data:{change:'revoke'}})
   expect(revoked.status()).toBe(200);data(await revoked.json())
   const observed=(await db.query('SELECT id::text,status,revoked_at FROM ue_authority_mandates WHERE organization_id=$1 AND id=ANY($2::uuid[]) ORDER BY id',[ORG,current.ownedMandates])).rows
   expect(observed.map(row=>row.id)).toEqual([...current.ownedMandates].sort())
   for(const row of observed){expect(row.status).toBe('revoked');expect(row.revoked_at).not.toBeNull()}
   for(const ruleId of Object.values(current.rules)){
    const row=(await db.query('SELECT status FROM ue_authority_issuance_rules WHERE organization_id=$1 AND id=$2',[ORG,ruleId])).rows[0]
    if(row.status!=='retired'){
     const retired=await president.post(`/api/governance/authority/rules/${ruleId}/retire`,{data:{}})
     expect(retired.status()).toBe(200);data(await retired.json())
    }
   }
   for(const [table,ids,action] of [['ue_authority_mandates',current.ownedMandates,'authority.mandate.revoke'],['ue_authority_issuance_rules',Object.values(current.rules),'authority.rule.retire']] as const){
    const audited=(await db.query(`SELECT t.id::text FROM public.${table} t JOIN public.audit_logs a ON a.resource_id=t.id::text AND a.resource_type=$3 AND a.organization_id=t.organization_id AND a.action=$4 AND a.xmin=t.xmin WHERE t.organization_id=$1 AND t.id=ANY($2::uuid[]) AND a.user_id=$5 AND a.content_hash ~ '^[0-9a-f]{64}$' ORDER BY t.id`,[ORG,ids,table,action,PEOPLE.president.userId])).rows
    expect(audited.map(row=>row.id),'every own closure has an actual same-transaction immutable audit').toEqual([...ids].sort())
   }
   current.closed=true
  }finally{await db.query('ROLLBACK').catch(()=>undefined);await db.end();await president.dispose()}
 }
 writeFileSync(statePath(),JSON.stringify(current,null,2)+'\n',{mode:0o600})
}

test.describe('existing governed authority HTTP contexts',()=>{
 test.describe.configure({mode:'serial'})
 let db:pg.Client,state:State
 const clients=new Map<Person,APIRequestContext>()
 const tables=['ue_authority_issuance_rules','ue_authority_mandates','ue_authority_delegations','ue_authority_approval_requests','ue_authority_approval_decisions','ue_authority_recusals','ue_authority_acceptances','ue_authority_events','ue_authority_reviews','steward_assignments','ue_governance_trusteeships'] as const
 let baseline:Array<{table:string;id:string;hash:string}>
 const save=()=>writeFileSync(statePath(),JSON.stringify(state,null,2)+'\n',{mode:0o600})
 const api=async(who:Person)=>{
  let client=clients.get(who)
  if(!client){const person=PEOPLE[who];client=await runtimeRequestAs(person.userId,person.orgId);clients.set(who,client)}
  return client
 }
 const call=async(who:Person,method:'GET'|'POST',url:string,body?:unknown)=>{
  const response=await (await api(who)).fetch(url,{method,maxRedirects:0,...(body===undefined?{}:{data:body})})
  const raw=await response.text();expect(raw.length,'bounded response').toBeLessThan(1024*1024)
  return {status:response.status(),body:raw?JSON.parse(raw) as unknown:null}
 }
 const post=async(who:Person,url:string,body:unknown={},status=200)=>{
  const receipt=await call(who,'POST',url,body);expect(receipt.status,'actual HTTP transition').toBe(status);return object(data(receipt.body))
 }
 const rows=async(table:(typeof tables)[number])=>(await db.query<{id:string;hash:string}>(`SELECT id::text,md5(to_jsonb(t)::text) AS hash FROM public.${table} t WHERE organization_id=$1 ORDER BY id`,[ORG])).rows.map(row=>({table,...row}))
 const snapshot=async()=>{
  const values=[]
  for(const table of tables)values.push(...await rows(table))
  const audits=(await db.query<{id:string;hash:string}>("SELECT id::text,md5(to_jsonb(a)::text) AS hash FROM public.audit_logs a WHERE organization_id=$1 AND (action LIKE 'authority.%' OR action LIKE 'stewards.appointment.%' OR action LIKE 'trusteeship.%' OR action LIKE 'review.%') ORDER BY id",[ORG])).rows
  return [...values,...audits.map(row=>({table:'audit_logs',...row}))]
 }
 const refuse=async(who:Person,url:string,body:unknown={},statuses:readonly number[]=[403],code?:string)=>{
  const before=await snapshot(),receipt=await call(who,'POST',url,body)
  expect(statuses,'deliberate refusal, never a server fault').toContain(receipt.status)
  const result=object(receipt.body);expect(result.success===true,'refusal cannot claim success').toBe(false)
  if(code)expect(result.code??result.error,'source refusal code').toBe(code)
  expect(await snapshot(),'refusal preserves exact authority state and related audit').toEqual(before)
 }
 const audited=async(action:string,table:(typeof tables)[number],resourceId:string,who:Person)=>{
  const observed=await db.query<{user_id:string;content_hash:string;audit_xmin:string;row_xmin:string}>(`SELECT a.user_id,a.content_hash,a.xmin::text AS audit_xmin,t.xmin::text AS row_xmin FROM public.audit_logs a JOIN public.${table} t ON t.id::text=a.resource_id WHERE a.organization_id=$1 AND a.action=$2 AND a.resource_id=$3 AND a.resource_type=$4 ORDER BY a.created_at DESC,a.id DESC LIMIT 1`,[ORG,action,resourceId,table])
  expect(observed.rowCount,'actual coupled audit').toBe(1);expect(observed.rows[0].user_id).toBe(PEOPLE[who].userId)
  expect(observed.rows[0].content_hash).toMatch(/^[\da-f]{64}$/i)
  expect(observed.rows[0].audit_xmin,'business row and immutable audit share transaction').toBe(observed.rows[0].row_xmin)
 }
 const decision=async(who:Person,requestId:string,delegationId?:string)=>{
  const result=await post(who,`/api/governance/authority/approvals/${requestId}/decisions`,{decision:'approved',...(delegationId?{delegationId}:{})},201)
  expect(result.approvalRequestId).toBe(requestId);expect(result.decision).toBe('approved');id(result.decisionId)
  await audited('authority.approval.approved','ue_authority_approval_decisions',String(result.decisionId),who)
  return result
 }
 const adopt=async(domain:string,operation:string)=>{
  const template=DEFAULT_ISSUANCE_TEMPLATES.find(entry=>entry.domain===domain&&entry.operation===operation)
  expect(template,'existing source-owned template').toBeTruthy()
  const {rationale:_rationale,...body}=template!
  const draft=await post('president','/api/governance/authority/rules',body,201)
  expect(draft.status).toBe('draft');expect(Array.isArray(draft.ruleIds)&&draft.ruleIds.length===1).toBe(true)
  const ruleId=id((draft.ruleIds as unknown[])[0]);state.rules[`${domain}/${operation}`]=ruleId;save()
  await audited('authority.rule.draft','ue_authority_issuance_rules',ruleId,'president')
  const adoption=await post('president',`/api/governance/authority/rules/${ruleId}/adoption`,{sourceInstrument:`Owned disposable synthetic qualification ${state.runId}`,namedApproverIds:[PEOPLE.vice.userId,PEOPLE.treasurer.userId]},201)
  const approvalRequestId=id(adoption.approvalRequestId)
  if(domain==='executive_office'&&operation==='issue'){
   await refuse('president',`/api/governance/authority/approvals/${approvalRequestId}/decisions`,{decision:'approved'})
   await refuse('vice',`/api/governance/authority/rules/${ruleId}/activate`,{approvalRequestId},[409])
  }
  await decision('vice',approvalRequestId)
  if(domain==='executive_office'&&operation==='issue')await refuse('vice',`/api/governance/authority/approvals/${approvalRequestId}/decisions`,{decision:'approved'},[403,409])
  await decision('treasurer',approvalRequestId)
  const activation=await post('vice',`/api/governance/authority/rules/${ruleId}/activate`,{approvalRequestId});expect(activation.ruleId).toBe(ruleId)
  await audited('authority.rule.activate','ue_authority_issuance_rules',ruleId,'vice')
 }
 type Grant={holderUserId:string;kind:'executive_office'|'governance_review';powers:string[];scope?:{resourceIds:string[]};sourceInstrument:string;effectiveAt:string;expiresAt:string}
 const clock=async()=>new Date((await db.query<{now:Date}>('SELECT clock_timestamp() AS now')).rows[0].now)
 const grant=async(holder:Person,kind:Grant['kind'],resourceIds?:string[],over:Partial<Grant>={}):Promise<Grant>=>{
  const now=await clock()
  return {holderUserId:PEOPLE[holder].userId,kind,powers:[kind==='executive_office'?'approve':'monitor'],...(resourceIds?{scope:{resourceIds}}:{}),sourceInstrument:`Owned synthetic fixture instrument ${randomUUID()}`,effectiveAt:new Date(now.getTime()-1000).toISOString(),expiresAt:new Date(now.getTime()+3_600_000).toISOString(),...over}
 }
 const approval=async(instrumentId:string,fields:Grant,approver:Person|undefined)=>{
  const requested=await post('president',`/api/governance/authority/mandates/${instrumentId}/approval-request`,{...fields,namedApproverIds:approver?[PEOPLE[approver].userId]:[]},201)
  expect(requested.instrumentId).toBe(instrumentId);return id(requested.approvalRequestId)
 }
 const issue=async(holder:Person,fields:Grant,approver:Person='treasurer',accept=true)=>{
  const instrumentId=randomUUID(),requestId=await approval(instrumentId,fields,approver)
  await decision(approver,requestId)
  const issued=await post('president','/api/governance/authority/mandates',{...fields,id:instrumentId,approvalRequestId:requestId},201)
  expect(issued.mandateId).toBe(instrumentId);expect(issued.requiresAcceptance).toBe(true)
  state.ownedMandates.push(instrumentId);save()
  await audited('authority.mandate.issue','ue_authority_mandates',instrumentId,'president')
  const stored=(await db.query('SELECT principal_user_id,kind,powers,scope,granted_by,approval_request_id::text FROM ue_authority_mandates WHERE organization_id=$1 AND id=$2',[ORG,instrumentId])).rows[0]
  expect(stored).toMatchObject({principal_user_id:fields.holderUserId,kind:fields.kind,powers:fields.powers,granted_by:PEOPLE.president.userId,approval_request_id:requestId})
  if(fields.scope)expect(stored.scope).toEqual(fields.scope)
  if(accept)await acceptMandate(holder,instrumentId)
  return instrumentId
 }
 const acceptMandate=async(holder:Person,instrumentId:string)=>{
  const result=await post(holder,`/api/governance/authority/mandates/${instrumentId}/accept`);expect(result.mandateId).toBe(instrumentId)
  await audited('authority.mandate.accept','ue_authority_acceptances',id(result.acceptanceId),holder)
 }
 const listing=async(who:Person)=>{
  const receipt=await call(who,'GET','/api/governance/authority/mandates');expect(receipt.status).toBe(200)
  const list=data(receipt.body);expect(Array.isArray(list)).toBe(true);return list as RecordValue[]
 }
 const reviewList=async(who:Person)=>{
  const receipt=await call(who,'GET','/api/reviews');expect(receipt.status).toBe(200)
  const body=object(receipt.body);expect(body.success).toBe(true);expect(body.notificationDelivered).toBe(false);expect(body.notificationPolicy).toBe('not_adopted')
  expect(Array.isArray(body.own)&&Array.isArray(body.oversight)).toBe(true)
  return body as RecordValue&{own:RecordValue[];oversight:RecordValue[]}
 }
 test.beforeAll(async({},info)=>{
  test.setTimeout(120000)
  expect(info.project.name,'HTTP ceremony has one explicit desktop invocation').toBe('desktop')
  expect(process.env.UE_CANONICAL_BOOTSTRAP_V2,'actual canonical runtime required').toBe('1')
  const origin=new URL(process.env.PLAYWRIGHT_BASE_URL??'');expect(origin.protocol).toBe('http:');expect(origin.hostname).toBe('127.0.0.1');expect(Number(origin.port)>1024).toBe(true)
  const health=await fetch(origin.origin+'/api/health',{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)})
  expect(health.status,'actual admitted same-build app required').toBe(200)
  const healthy=object(await health.json()),checks=object(healthy.checks)
  expect(healthy.ok).toBe(true);for(const name of ['database','auth','catalogAuthority'])expect(object(checks[name]).status).toBe('ok')
  const owned=ownState();expect(existsSync(statePath()),'fresh owned authority namespace required; never reset/reuse state').toBe(false)
  db=new pg.Client({connectionString:owned.operator});await db.connect();await db.query('BEGIN READ ONLY')
  expect((await db.query("SELECT current_setting('transaction_read_only') AS read_only")).rows[0].read_only).toBe('on')
  const existing=(await db.query("SELECT id FROM ue_authority_issuance_rules WHERE organization_id=$1 AND status='active' AND domain IN('executive_office','governance_review','delegation','recusal')",[ORG])).rows
  expect(existing,'this cohort never replaces an existing authority rule').toEqual([])
  expect((await db.query("SELECT id FROM ue_authority_mandates WHERE organization_id=$1 AND kind IN('executive_office','governance_review') AND revoked_at IS NULL",[ORG])).rows,'fresh authority namespace; never revoke an earlier office or review grant').toEqual([])
  expect((await db.query('SELECT id FROM ue_authority_delegations WHERE organization_id=$1 AND revoked_at IS NULL',[ORG])).rows,'fresh delegation namespace; never alter an earlier delegation').toEqual([])
  baseline=(await Promise.all(tables.map(rows))).flat()
  state={version:1,fingerprint:owned.fingerprint,runId:randomUUID(),httpComplete:false,rules:{},ownedMandates:[],browserCompleted:[],closed:false}
  mkdirSync(path.dirname(statePath()),{recursive:true,mode:0o700});save()
 })
 test.afterAll(async()=>{
  try{if(db&&baseline){for(const row of baseline){const current=(await rows(row.table as (typeof tables)[number])).find(value=>value.id===row.id);expect(current,'pre-existing fixture authority preserved').toEqual(row)}}}
  finally{for(const client of clients.values())await client.dispose();await db?.query('ROLLBACK');await db?.end()}
 })

 test('authority-http A01: adopted rules, accepted office and real instrument liveness',async({},info)=>{
  expect(info.project.name).toBe('desktop');test.setTimeout(180000)
  await refuse('steward','/api/governance/authority/rules',{domain:'executive_office',operation:'issue',issuerCapacities:['executive'],allowedPowers:['approve'],maxTermDays:1,requiresAcceptance:true,requiredIndependentApprovals:1})
  await refuse('president','/api/governance/authority/mandates',{...await grant('vice','executive_office'),id:randomUUID()},[403],'NO_ACTIVE_ISSUANCE_RULE')
  for(const [domain,operation] of [['executive_office','issue'],['executive_office','suspend'],['executive_office','revoke'],['governance_review','issue'],['governance_review','revoke'],['delegation','issue'],['delegation','revoke'],['recusal','lift']])await adopt(domain,operation)
  state.officeId=await issue('vice',await grant('vice','executive_office'),'treasurer',false);save()
  await refuse('president',`/api/governance/authority/mandates/${state.officeId}/accept`)
  expect((await listing('vice')).find(row=>row.id===state.officeId)?.effective).toBe(false)
  await acceptMandate('vice',state.officeId)
  expect((await listing('vice')).find(row=>row.id===state.officeId)?.effective).toBe(true)
  await post('president',`/api/governance/authority/mandates/${state.officeId}/state`,{change:'suspend'});await audited('authority.mandate.suspend','ue_authority_mandates',state.officeId,'president');expect((await listing('vice')).find(row=>row.id===state.officeId)?.effective).toBe(false)
  await post('president',`/api/governance/authority/mandates/${state.officeId}/state`,{change:'resume'});await audited('authority.mandate.resume','ue_authority_mandates',state.officeId,'president');expect((await listing('vice')).find(row=>row.id===state.officeId)?.effective).toBe(true)
  const opened=await call('officer','POST','/api/reviews',{reviewType:'complaint',adverseUserIds:[]});expect(opened.status).toBe(201)
  const reviewId=id(object(opened.body).id),now=await clock();state.probeReviewId=reviewId;save()
  const future=await issue('member',await grant('member','governance_review',[reviewId],{effectiveAt:new Date(now.getTime()+3_600_000).toISOString(),expiresAt:new Date(now.getTime()+3_660_000).toISOString()}))
  expect((await listing('member')).find(row=>row.id===future)?.effective).toBe(false);expect((await reviewList('member')).oversight.some(row=>row.id===reviewId)).toBe(false)
  const start=await clock(),expiresAt=new Date(start.getTime()+15000).toISOString()
  const short=await issue('member',await grant('member','governance_review',[reviewId],{expiresAt}))
  expect((await reviewList('member')).oversight.some(row=>row.id===reviewId)).toBe(true)
  const remaining=new Date(expiresAt).getTime()-(await clock()).getTime();expect(remaining,'positive observed before actual expiry').toBeGreaterThan(0);expect(remaining).toBeLessThanOrEqual(15000)
  await delay(remaining+100)
  expect((await clock()).getTime()).toBeGreaterThan(new Date(expiresAt).getTime())
  expect((await listing('member')).find(row=>row.id===short)?.effective).toBe(false);expect((await reviewList('member')).oversight.some(row=>row.id===reviewId)).toBe(false)
  for(const instrumentId of [future,short]){
   await post('president',`/api/governance/authority/mandates/${instrumentId}/state`,{change:'revoke'})
   await audited('authority.mandate.revoke','ue_authority_mandates',instrumentId,'president')
  }
 })

 test('authority-http A02: accepted delegation grants only its exact permitted authority line',async()=>{
  const body={delegateUserId:PEOPLE.treasurer.userId,office:'Owned synthetic qualification office',actions:['governance:approve'],resourceTypes:['approval_request'],effectiveAt:new Date((await clock()).getTime()-1000).toISOString(),expiresAt:new Date((await clock()).getTime()+3_600_000).toISOString()}
  await refuse('president','/api/governance/authority/delegations',body,[403],'NO_SOURCE_OF_AUTHORITY')
  await refuse('vice','/api/governance/authority/delegations',{...body,actions:['case:read_privileged']})
  const issued=await post('vice','/api/governance/authority/delegations',body,201);state.delegationId=id(issued.delegationId);save()
  await audited('authority.delegation.issue','ue_authority_delegations',state.delegationId,'vice')
  const target=randomUUID(),requestId=await approval(target,await grant('member','governance_review',[randomUUID()]),undefined)
  await refuse('treasurer',`/api/governance/authority/approvals/${requestId}/decisions`,{decision:'approved',delegationId:state.delegationId})
  await refuse('vice',`/api/governance/authority/delegations/${state.delegationId}/accept`)
  const accepted=await post('treasurer',`/api/governance/authority/delegations/${state.delegationId}/accept`)
  await audited('authority.delegation.accept','ue_authority_acceptances',id(accepted.acceptanceId),'treasurer')
  const allowed=await decision('treasurer',requestId,state.delegationId);expect(allowed.authorityLineUserId).toBe(PEOPLE.vice.userId)
  await refuse('foreign',`/api/governance/authority/delegations/${state.delegationId}/revoke`,{},[404])
 })

 test('authority-http A03: recusal defeats original and delegated powers until a legitimate lift',async()=>{
  const requestId=await approval(randomUUID(),await grant('member','governance_review',[randomUUID()]),undefined)
  const recused=await post('vice','/api/governance/authority/recusals',{resourceType:'approval_request',resourceId:requestId,reason:'Owned synthetic qualification conflict'},201)
  const recusalId=id(recused.recusalId);await audited('authority.recusal.declare','ue_authority_recusals',recusalId,'vice')
  await refuse('vice',`/api/governance/authority/approvals/${requestId}/decisions`,{decision:'approved'},[403],'RECUSED')
  await refuse('treasurer',`/api/governance/authority/approvals/${requestId}/decisions`,{decision:'approved',delegationId:state.delegationId})
  await refuse('vice',`/api/governance/authority/recusals/${recusalId}/lift`)
  await post('president',`/api/governance/authority/recusals/${recusalId}/lift`)
  await audited('authority.recusal.lift','ue_authority_recusals',recusalId,'president');await decision('vice',requestId)
 })

 test('authority-http A04: pending steward appointment needs approval and grants no unrelated case',async()=>{
  const fresh=await call('member','POST','/api/cases/intake',{memberId:PEOPLE.member.userId,caseType:'safety',priority:'medium',title:`Owned authority appointment boundary ${state.runId}`,description:'Synthetic fresh case for the appointment boundary in this owned local fixture only.',incidentDate:(await clock()).toISOString(),location:'Owned local fixture',isAnonymous:false})
  expect(fresh.status).toBe(201);const unrelatedCase=id(object(fresh.body).claimId)
  expect((await call('steward','GET',`/api/cases/${unrelatedCase}`)).status).toBe(404)
  const day=(await clock()).toISOString().slice(0,10),end=new Date((await clock()).getTime()+30*86400000).toISOString().slice(0,10)
  const body={stewardUserId:PEOPLE.steward.userId,stewardType:'steward',startDate:day,endDate:end}
  await refuse('president','/api/stewards',{...body,stewardUserId:PEOPLE.member.userId},[403],'CAPACITY_NOT_ELIGIBLE')
  const proposed=await post('president','/api/stewards',body,201),assignmentId=id(proposed.assignmentId),requestId=id(proposed.approvalRequestId)
  expect((await db.query('SELECT status FROM steward_assignments WHERE id=$1',[assignmentId])).rows[0].status).toBe('pending_approval')
  await audited('stewards.appointment.propose','steward_assignments',assignmentId,'president')
  await refuse('president',`/api/stewards/${assignmentId}/activate`,{},[409],'APPROVAL_NOT_SATISFIED')
  await refuse('steward',`/api/governance/authority/approvals/${requestId}/decisions`,{decision:'approved'})
  await decision('vice',requestId)
  const activated=await post('president',`/api/stewards/${assignmentId}/activate`);expect(activated.assignmentId).toBe(assignmentId)
  await audited('stewards.appointment.activate','steward_assignments',assignmentId,'president')
  const directory=await call('member','GET','/api/stewards?limit=100');expect(directory.status).toBe(200)
  const projection=object(data(directory.body));expect(projection.view).toBe('member');expect(Array.isArray(projection.data)).toBe(true)
  expect((projection.data as RecordValue[]).find(row=>row.id===assignmentId)).toMatchObject({id:assignmentId,status:'active',stewardId:PEOPLE.steward.userId})
  expect((await call('steward','GET',`/api/cases/${unrelatedCase}`)).status,'directory appointment is not case assignment').toBe(404)
  expect(JSON.stringify(projection.data)).not.toMatch(/personal_phone|personalPhone|grievance_id|grievanceId|notes/)
  await refuse('president',`/api/stewards/${assignmentId}/end`,{reason:'Owned title-only refusal'},[403],'NO_SOURCE_OF_AUTHORITY')
  await post('vice',`/api/stewards/${assignmentId}/end`,{reason:'Owned synthetic appointment complete'})
  await audited('stewards.appointment.end','steward_assignments',assignmentId,'vice');expect((await db.query('SELECT status FROM steward_assignments WHERE id=$1',[assignmentId])).rows[0].status).toBe('ended')
 })

 test('authority-http A05: approved succession revokes outgoing office and every delegation atomically',async()=>{
  const incomingId=randomUUID(),fields=await grant('treasurer','executive_office'),requestId=await approval(incomingId,fields,'steward');await decision('steward',requestId)
  const {kind:_kind,...incoming}=fields
  const result=await post('president','/api/governance/authority/succession',{outgoingUserId:PEOPLE.vice.userId,incoming:{...incoming,id:incomingId,approvalRequestId:requestId}},201)
  expect(result.revokedMandates).toContain(state.officeId);expect(result.revokedDelegations).toContain(state.delegationId)
  state.incomingOfficeId=incomingId;state.ownedMandates.push(incomingId);save()
  const old=(await db.query('SELECT status,revoked_at FROM ue_authority_mandates WHERE id=$1',[state.officeId])).rows[0];expect(old.status).toBe('revoked');expect(old.revoked_at).not.toBeNull()
  expect((await db.query('SELECT status FROM ue_authority_delegations WHERE id=$1',[state.delegationId])).rows[0].status).toBe('revoked')
  await audited('authority.mandate.issue','ue_authority_mandates',incomingId,'president')
  await audited('authority.mandate.revoke','ue_authority_mandates',id(state.officeId),'president')
  await audited('authority.delegation.revoke','ue_authority_delegations',id(state.delegationId),'president')
  const txids=(await db.query('SELECT count(DISTINCT xid)::int AS transactions FROM (SELECT xmin::text AS xid FROM ue_authority_mandates WHERE id=ANY($1::uuid[]) UNION ALL SELECT xmin::text FROM ue_authority_delegations WHERE id=$2) changed',[[state.officeId,incomingId],state.delegationId])).rows[0]
  expect(txids.transactions,'succession is one actual business transaction').toBe(1)
  await acceptMandate('treasurer',incomingId)
  await refuse('vice','/api/governance/authority/delegations',{delegateUserId:PEOPLE.officer.userId,office:'Owned expired office',actions:['case:read'],resourceTypes:['case'],effectiveAt:new Date((await clock()).getTime()-1000).toISOString(),expiresAt:new Date((await clock()).getTime()+3_600_000).toISOString()},[403],'NO_SOURCE_OF_AUTHORITY')
 })

 test('authority-http A06: temporary trusteeship pauses only named offices and ends with complete disposition',async()=>{
  const now=await clock(),body={trusteeUserId:PEOPLE.member.userId,scope:{powers:['owned_fixture_administration']},sourceInstrument:`Owned synthetic temporary source ${state.runId}`,reason:'Owned disposable authority qualification only',effectiveAt:new Date(now.getTime()-1000).toISOString(),expiresAt:new Date(now.getTime()+3_600_000).toISOString(),suspendMandateIds:[id(state.incomingOfficeId)],namedApproverIds:[PEOPLE.vice.userId]}
  await refuse('president','/api/governance/trusteeships',{...body,trusteeUserId:PEOPLE.president.userId},[403],'SELF_APPROVAL')
  const proposed=await post('president','/api/governance/trusteeships',body,201),trusteeshipId=id(proposed.trusteeshipId),requestId=id(proposed.approvalRequestId)
  await audited('trusteeship.propose','ue_governance_trusteeships',trusteeshipId,'president')
  await refuse('president',`/api/governance/trusteeships/${trusteeshipId}/activate`,{},[409],'APPROVAL_NOT_SATISFIED')
  await refuse('treasurer',`/api/governance/authority/approvals/${requestId}/decisions`,{decision:'approved'})
  await refuse('member',`/api/governance/authority/approvals/${requestId}/decisions`,{decision:'approved'})
  await decision('vice',requestId)
  await post('president',`/api/governance/trusteeships/${trusteeshipId}/activate`);await audited('trusteeship.activate','ue_governance_trusteeships',trusteeshipId,'president')
  expect((await listing('treasurer')).find(row=>row.id===state.incomingOfficeId)?.effective).toBe(false)
  const endRequest=await post('president',`/api/governance/trusteeships/${trusteeshipId}/end-request`,{namedApproverIds:[PEOPLE.vice.userId]},201),endId=id(endRequest.approvalRequestId)
  const ending={approvalRequestId:endId,restore:[state.incomingOfficeId],revoke:[],reason:'Owned synthetic disposition complete'}
  await refuse('president',`/api/governance/trusteeships/${trusteeshipId}/end`,ending,[409],'APPROVAL_NOT_SATISFIED')
  await decision('vice',endId)
  await refuse('president',`/api/governance/trusteeships/${trusteeshipId}/end`,{...ending,restore:[]},[409],'DISPOSITION_INCOMPLETE')
  await post('president',`/api/governance/trusteeships/${trusteeshipId}/end`,ending);await audited('trusteeship.end','ue_governance_trusteeships',trusteeshipId,'president')
  expect((await listing('treasurer')).find(row=>row.id===state.incomingOfficeId)?.effective).toBe(true)
  const stored=(await db.query('SELECT status,restored_mandate_ids::text[] AS restored FROM ue_governance_trusteeships WHERE id=$1',[trusteeshipId])).rows[0]
  expect(stored).toEqual({status:'ended',restored:[state.incomingOfficeId]})
  await post('president',`/api/governance/authority/mandates/${state.incomingOfficeId}/state`,{change:'revoke'})
  await audited('authority.mandate.revoke','ue_authority_mandates',id(state.incomingOfficeId),'president')
 })

 test('authority-http A07: an ordinary member monitor gets only the exact authorized review',async()=>{
  const opened=await call('officer','POST','/api/reviews',{reviewType:'appeal',adverseUserIds:[PEOPLE.steward.userId]});expect(opened.status).toBe(201)
  const receipt=object(opened.body);state.reviewId=id(receipt.id);expect(receipt.notificationDelivered).toBe(false);expect(receipt.notificationPolicy).toBe('not_adopted');save()
  expect((await reviewList('member')).oversight.some(row=>row.id===state.reviewId)).toBe(false)
  state.reviewMandateId=await issue('member',await grant('member','governance_review',[state.reviewId]),'vice',false);save()
  expect((await reviewList('member')).oversight.some(row=>row.id===state.reviewId)).toBe(false)
  await acceptMandate('member',state.reviewMandateId)
  const permitted=await reviewList('member');expect(permitted.oversight.map(row=>row.id)).toEqual([state.reviewId])
  expect(permitted.oversight.map(row=>row.id)).not.toContain(state.probeReviewId)
  expect(permitted.oversight[0]).toMatchObject({complainantUserId:PEOPLE.officer.userId,classification:'standard'})
  expect((await reviewList('officer')).own.map(row=>row.id)).toContain(state.reviewId)
  // A real accepted scope still cannot defeat an adverse-party or complainant boundary.
  for(const who of ['steward','officer'] as const){
   const conflicted=await issue(who,await grant(who,'governance_review',[state.reviewId]),'vice')
   expect((await listing(who)).find(row=>row.id===conflicted)?.effective).toBe(true)
   expect((await reviewList(who)).oversight.map(row=>row.id)).not.toContain(state.reviewId)
   await post('president',`/api/governance/authority/mandates/${conflicted}/state`,{change:'revoke'})
   await audited('authority.mandate.revoke','ue_authority_mandates',conflicted,'president')
  }
  expect((await reviewList('foreign')).oversight.map(row=>row.id)).not.toContain(state.reviewId)
  const readAudit=(await db.query("SELECT content_hash,details FROM audit_logs WHERE organization_id=$1 AND user_id=$2 AND action='review.oversight.read' AND resource_id=$3 ORDER BY created_at DESC LIMIT 1",[ORG,PEOPLE.member.userId,state.reviewId])).rows[0]
  expect(readAudit.content_hash).toMatch(/^[\da-f]{64}$/i);expect(readAudit.details.reviewIds).toEqual([state.reviewId])
  // Keep only this exact review mandate for the subsequent browser stage.
  await refuse('steward',`/api/governance/authority/rules/${state.rules['executive_office/issue']}/retire`)
  await post('president',`/api/governance/authority/rules/${state.rules['executive_office/issue']}/retire`)
  await audited('authority.rule.retire','ue_authority_issuance_rules',state.rules['executive_office/issue'],'president')
  state.httpComplete=true;save()
 })
})

test.describe('real review browser contexts after actual HTTP ceremony',()=>{
 let state:State
 test.beforeAll(()=>{state=loadState()})
 for(const persona of ['opener','appointed-member-monitor'] as const)for(const locale of ['en-CA','fr-CA'] as const){
  test(`authority-review-browser ${persona} ${locale}: existing entry, exact row and truthful notice boundary`,async({page},info)=>{
   expect(info.config.workers,'owned completion journal requires the unchanged sequential runtime configuration').toBe(1)
   expect(['desktop','mobile'],'explicit supported browser project').toContain(info.project.name)
   const person=persona==='opener'?PEOPLE.officer:PEOPLE.member,copy=(locale==='fr-CA'?fr:en).reviewIntake
   await registerOptionalCookieRejection(page);await loginRuntimePage(page,person.userId,person.orgId)
   const home=persona==='opener'?`/${locale}/dashboard/governance`:`/${locale}/dashboard/union`
   await page.goto(home,{waitUntil:'domcontentloaded'})
   const destination=persona==='opener'?`/${locale}/dashboard/governance/reviews`:`/${locale}/dashboard/union/reviews`
   const link=page.locator(`a[href="${destination}"]`).first();await expect(link).toBeVisible();await link.click();await expect(page).toHaveURL(new RegExp(destination+'(?:$|[?#])'))
   await expect(page.getByTestId('review-intake')).toBeVisible();await expect(page.getByTestId('review-notice')).toHaveText(copy.noNotice)
   await expect(page.getByLabel(copy.typeLabel,{exact:true})).toBeVisible();await expect(page.getByLabel(copy.adverseLabel,{exact:true})).toBeVisible()
   const own=page.getByTestId('own-reviews'),oversight=page.getByTestId('oversight-reviews')
   if(persona==='opener'){
    await expect(own.getByText(id(state.reviewId),{exact:true})).toBeVisible()
    await page.locator('#review-type').selectOption('appeal');await page.locator('#review-adverse').fill(PEOPLE.steward.userId)
    const pending=page.waitForResponse(response=>new URL(response.url()).pathname==='/api/reviews'&&response.request().method()==='POST');void pending.catch(()=>undefined)
    await page.getByTestId('review-form').getByRole('button',{name:copy.submit,exact:true}).click()
    const response=await pending;expect(response.status(),'actual idempotent UI receipt').toBe(200)
    const receipt=object(await response.json());expect(receipt.id).toBe(state.reviewId);expect(receipt.alreadyOpen).toBe(true);expect(receipt.notificationDelivered).toBe(false);expect(receipt.notificationPolicy).toBe('not_adopted')
    await expect(page.getByTestId('review-already-open')).toBeVisible()
   }else{
    await expect(oversight.getByText(id(state.reviewId),{exact:true})).toBeVisible()
    const actual=await page.request.get('/api/reviews');expect(actual.status()).toBe(200)
    const body=object(await actual.json());expect((body.oversight as RecordValue[]).map(row=>row.id)).toEqual([state.reviewId]);expect(body.notificationDelivered).toBe(false)
   }
   const foreign=await runtimeRequestAs(PEOPLE.foreign.userId,PEOPLE.foreign.orgId)
   try{const response=await foreign.get('/api/reviews');expect(response.status()).toBe(200);expect(JSON.stringify(await response.json())).not.toContain(state.reviewId)}finally{await foreign.dispose()}
   expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth),'no horizontal overflow').toBeLessThanOrEqual(1)
   await completeBrowserProfile(`${info.project.name}/${persona}/${locale}`)
  })
 }
})
