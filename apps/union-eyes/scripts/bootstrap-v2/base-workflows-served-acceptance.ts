/** Same-fixture local base workflows. Actual HTTP + canonical session/store setup + independent DB readback.
 * The offline production profile intentionally has no Azure/Resend credentials. Provider happy journeys are NOT proved.
 */
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {openOwnedPersonaFixture,type OwnedPersonaInput} from './owned-persona-served-fixture'
import {activeMembershipSource} from '../../lib/authority/store/active-membership-source'
import {requestIssuanceApproval,issueMandate,acceptInstrument} from '../../lib/authority/store/lifecycle'
import {recordApprovalDecision} from '../../lib/authority/store/mutations'
export const BASE_LOCAL_WORKFLOW_CHECKS=[
 'C01-real-actors-and-three-own-new-cases','C02-profile-administration-and-governed-case-routing',
 'C03-actual-expertise-match-and-recorded-evidence','C04-live-workload-capacity-fallback-and-full-refusal',
 'C05-member-cannot-auto-assign','C06-document-owner-boundary-and-unconfigured-storage-refusal',
 'C07-real-malware-refusal-with-no-admitted-document','C08-member-started-thread-and-exact-retry',
 'C09-explicit-triage-and-real-staff-reply','C10-unrelated-thread-refusal-and-reply-idempotency',
 'C11-own-privacy-request-and-unrelated-subject-refusal','C12-assigned-identity-review-not-self-verification',
 'C13-reviewed-account-export-hash-acknowledgement-and-cancellation','C14-owned-cleanup-and-original-state-preservation',
] as const
export const BASE_PROVIDER_JOURNEYS_NOT_EXECUTED=['azure-document-upload-download-and-staff-version-roundtrip','actual-letter-email-and-provider-delivery-receipt'] as const
type Row=Record<string,unknown>
type Check={id:(typeof BASE_LOCAL_WORKFLOW_CHECKS)[number];status:'UNEXECUTED'|'PASS'|'FAIL';failureCode?:string}
export interface BaseLocalWorkflowResult{
 status:'PASS_LOCAL_SCOPE'|'FAIL';checks:Check[];providerJourneysNotExecuted:string[];fullBaseReleaseQualified:false
 cleanup:{originalStatePreserved:boolean;ownSessionsClosed:boolean;ownTriageRevoked:boolean;ownProfilesInactive:boolean;retainedSyntheticActors:number;errors:string[]}
 limitations:string[]
}
export function baseLocalWorkflowsPassed(value:BaseLocalWorkflowResult){
 return value.status==='PASS_LOCAL_SCOPE'&&value.fullBaseReleaseQualified===false&&value.checks.length===14&&BASE_LOCAL_WORKFLOW_CHECKS.every(id=>value.checks.filter(c=>c.id===id&&c.status==='PASS').length===1)
  &&JSON.stringify(value.providerJourneysNotExecuted)===JSON.stringify(BASE_PROVIDER_JOURNEYS_NOT_EXECUTED)
  &&value.cleanup.originalStatePreserved&&value.cleanup.ownSessionsClosed&&value.cleanup.ownTriageRevoked&&value.cleanup.ownProfilesInactive&&value.cleanup.retainedSyntheticActors===0&&value.cleanup.errors.length===0
}
const obj=(v:unknown):Row=>{assert.ok(v&&typeof v==='object'&&!Array.isArray(v),'OBJECT_RECEIPT_REQUIRED');return v as Row}
const data=(v:unknown):Row=>{let row=obj(v);for(let i=0;i<3&&row.data!==undefined;i++)row=obj(row.data);return row}
const uuid=(v:unknown)=>{assert.ok(typeof v==='string'&&/^[0-9a-f-]{36}$/i.test(v),'ACTUAL_SERVER_UUID_REQUIRED');return v}
const hash=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex')
export const baseAntivirusControl=()=>Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*')
const failure=(e:unknown)=>{const code=(e as {code?:unknown}|null)?.code;return typeof code==='string'&&/^[A-Z0-9_]{1,64}$/.test(code)?code:'BASE_WORKFLOW_ASSERTION_FAILED'}

export async function runBaseLocalWorkflows(input:OwnedPersonaInput):Promise<BaseLocalWorkflowResult>{
 const result:BaseLocalWorkflowResult={status:'FAIL',checks:BASE_LOCAL_WORKFLOW_CHECKS.map(id=>({id,status:'UNEXECUTED'})),providerJourneysNotExecuted:[...BASE_PROVIDER_JOURNEYS_NOT_EXECUTED],fullBaseReleaseQualified:false,
  cleanup:{originalStatePreserved:false,ownSessionsClosed:false,ownTriageRevoked:false,ownProfilesInactive:false,retainedSyntheticActors:0,errors:[]},
  limitations:['Actual owned local HTTP plus genuine restricted-bearer source-store mandate setup; no mocked auth, kernel, persistence, replies or privacy export.',
   'Only new cases, profiles, conversations, requests, grant and audits are written. Earlier business/identity/session rows are checked by the shared fixture.',
   'The case-scoped synthetic routing mandate and new business rows remain in the owned QA database; no production institutional authority or policy adoption is asserted.',
   'Document checks prove unrelated-user, malware and absent-storage fail-closed boundaries only. No successful Azure upload/download/version or real email delivery is inferred.',
   'Account-category export excludes case and third-party files. Erasure request/cancellation does not claim actual legal erasure or retention-policy adoption.',
   'HTTP coverage is not a browser/ENFR/mobile/accessibility, complete135, staging or release qualification.']}
 let world:Awaited<ReturnType<typeof openOwnedPersonaFixture>>|undefined,active:Check=result.checks[0]
 const step=async(id:Check['id'],work:()=>Promise<void>)=>{active=result.checks.find(c=>c.id===id)!;await work();active.status='PASS'}
 const family=async(work:()=>Promise<void>)=>{try{await work()}catch(e){active.status='FAIL';active.failureCode=failure(e)}}
 const baselineWorkloads=new Map<string,number>()
 const cases:string[]=[],profiles:Array<{userId:string;specialization:'general'|'safety';maxCaseload:number}>=[]
 let designationId:string|undefined,threadId='',replyId='',privacyId='',privacyThread='',responseId='',exportHash=''
 const f=input.fixture,org=f.organizations[0],people=f.loadFixture?.people
 try{
  assert.ok(people,'ORIGINAL_CASEWORK_FIXTURE_REQUIRED')
  for(const key of ['AZURE_STORAGE_ACCOUNT_NAME','AZURE_STORAGE_ACCOUNT_KEY','AZURE_STORAGE_BLOB_ENDPOINT','RESEND_API_KEY'])assert.ok(!process.env[key],'OFFLINE_SCOPE_MUST_NOT_BORROW_PROVIDER_CREDENTIALS')
  world=await openOwnedPersonaFixture(input);const w=world,p=people!
  const cookie=(id:string)=>{const v=w.cookies.get(id);assert.ok(v,'OWN_ACTUALLY_AUTHENTICATED_SESSION_REQUIRED');return v}
  const call=(id:string,path:string,method='GET',body?:unknown)=>w.request(cookie(id),path,method,body)
  const ok=(r:{status:number;body:unknown},status=200)=>{assert.equal(r.status,status,'ACTUAL_HTTP_STATUS_DIFFERS');return data(r.body)}
  const denied=(r:{status:number})=>assert.ok([403,404].includes(r.status),'UNRELATED_OR_UNAUTHORIZED_OPERATION_NOT_DENIED')
  const audit=async(action:string,id:string,userId:string)=>{const rows=(await input.seed.query('SELECT content_hash FROM public.audit_logs WHERE organization_id=$1 AND resource_id::text=$2 AND action=$3 AND user_id=$4',[org,id,action,userId])).rows;assert.ok(rows.length>0,'ACTUAL_SUCCESS_AUDIT_REQUIRED');for(const row of rows)assert.match(row.content_hash,/^[0-9a-f]{64}$/i)}
  await family(async()=>{
   await step('C01-real-actors-and-three-own-new-cases',async()=>{
    for(const person of [...Object.values(p),{id:f.administrator,email:`${f.administrator}@example.invalid`},{id:f.actor,email:`${f.actor}@example.invalid`}])await w.signIn(person,org)
    for(let n=0;n<3;n++){
     const made=ok(await call(p.member.id,'/api/cases/intake','POST',{memberId:p.member.id,title:`Owned base match ${randomUUID()}`,caseType:'safety',priority:'medium',description:'Synthetic base workflow, no real dispute or legal conclusion.',incidentDate:'2026-01-10',location:'Synthetic workplace',desiredOutcome:'Synthetic review',isAnonymous:false,witnessesPresent:false,previouslyReported:false}),201)
     const id=uuid(made.claimId);cases.push(id)
     const rows=(await input.seed.query('SELECT organization_id::text,member_id,assigned_to FROM public.claims WHERE claim_id=$1',[id])).rows
     assert.deepEqual(rows,[{organization_id:org,member_id:p.member.id,assigned_to:null}]);await audit('claim.create',id,p.member.id)
    }
   })
   await step('C02-profile-administration-and-governed-case-routing',async()=>{
    assert.equal((await input.seed.query('SELECT count(*)::int AS n FROM public.stewards WHERE org_id=$1 AND user_id=ANY($2::uuid[])',[org,[p.steward.id,p.vice_president.id]])).rows[0].n,0,'FRESH_OWNED_MATCHING_PROFILE_NAMESPACE_REQUIRED')
    // Earlier HS/browser journeys legitimately assigned additional cases. Independent operator readback observes
    // that existing workload; profile limits grant exactly one additional slot each, never a guessed constant.
    const original=(await input.seed.query(`SELECT r.principal_user_id AS id,count(DISTINCT r.resource_id)::int AS n
      FROM public.ue_authority_resource_relationships r LEFT JOIN public.grievances g ON g.id=r.resource_id AND g.organization_id=r.organization_id
      LEFT JOIN public.claims c ON c.claim_id=r.resource_id AND c.organization_id=r.organization_id
      WHERE r.organization_id=$1 AND r.principal_user_id=ANY($2::text[]) AND r.resource_type='case' AND r.relation IN('owner','assignee')
        AND r.status='active' AND r.revoked_at IS NULL AND r.effective_at<=now() AND (r.expires_at IS NULL OR r.expires_at>now())
        AND ((g.id IS NOT NULL AND g.status::text NOT IN('settled','withdrawn','denied','closed','converted','closed_no_case'))
          OR(g.id IS NULL AND c.claim_id IS NOT NULL AND c.status::text NOT IN('resolved','rejected','closed')))
      GROUP BY r.principal_user_id`,[org,[p.steward.id,p.vice_president.id]])).rows
    for(const id of [p.steward.id,p.vice_president.id]){const n=Number(original.find(row=>row.id===id)?.n??0);assert.ok(Number.isSafeInteger(n)&&n>=0&&n<1000);baselineWorkloads.set(id,n)}
    for(const profile of [{userId:p.steward.id,specialization:'general' as const,maxCaseload:baselineWorkloads.get(p.steward.id)!+1},{userId:p.vice_president.id,specialization:'safety' as const,maxCaseload:baselineWorkloads.get(p.vice_president.id)!+1}]){
     const saved=ok(await call(f.administrator,'/api/assignment-profiles','PUT',{...profile,active:true}));uuid(saved.id);assert.equal(saved.openCases,baselineWorkloads.get(profile.userId),'PROFILE_MUST_OBSERVE_COMPLETE_REAL_WORKLOAD');profiles.push(profile)
    }
    const grant={id:randomUUID(),organizationId:org,issuerUserId:p.president.id,holderUserId:p.chief_steward.id,kind:'supervisory' as const,powers:['read','assign'],scope:{resourceIds:cases},sourceInstrument:`Owned synthetic base workflow ${randomUUID()}`,effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+30*60_000)}
    const deps={memberships:activeMembershipSource}
    const approval=await w.as(p.president.id,org,tx=>requestIssuanceApproval(tx,deps,{...grant,instrumentId:grant.id,namedApproverIds:[p.secretary_treasurer.id]}))
    await w.as(p.secretary_treasurer.id,org,tx=>recordApprovalDecision(tx,deps,{organizationId:org,approvalRequestId:approval,approverUserId:p.secretary_treasurer.id,decision:'approved'}))
    await w.as(p.president.id,org,tx=>issueMandate(tx,deps,{...grant,approvalRequestId:approval}))
    await w.as(p.chief_steward.id,org,tx=>acceptInstrument(tx,{organizationId:org,instrumentType:'mandate',instrumentId:grant.id,holderUserId:p.chief_steward.id}))
   })
   await step('C03-actual-expertise-match-and-recorded-evidence',async()=>{
    ok(await call(p.chief_steward.id,`/api/cases/${cases[0]}/assign`,'POST',{automatic:true,reason:'Owned actual matching proof'}))
    const rows=(await input.seed.query("SELECT c.assigned_to,a.details->'matching' AS matching FROM public.claims c JOIN public.audit_logs a ON a.organization_id=c.organization_id AND a.resource_id::text=c.claim_id::text AND a.action='case.assign' WHERE c.claim_id=$1",[cases[0]])).rows
    assert.equal(rows.length,1);assert.equal(rows[0].assigned_to,p.vice_president.id)
    assert.equal(rows[0].matching.strategy,'recorded_expertise_live_workload_v1');assert.equal(rows[0].matching.exactExpertise,true);assert.equal(rows[0].matching.openCasesBefore,baselineWorkloads.get(p.vice_president.id));assert.equal(rows[0].matching.maxCaseload,baselineWorkloads.get(p.vice_president.id)!+1)
    ok(await call(p.vice_president.id,`/api/cases/${cases[0]}`))
   })
   await step('C04-live-workload-capacity-fallback-and-full-refusal',async()=>{
    ok(await call(p.chief_steward.id,`/api/cases/${cases[1]}/assign`,'POST',{automatic:true}))
    assert.equal((await input.seed.query('SELECT assigned_to FROM public.claims WHERE claim_id=$1',[cases[1]])).rows[0].assigned_to,p.steward.id)
    const refused=await call(p.chief_steward.id,`/api/cases/${cases[2]}/assign`,'POST',{automatic:true});assert.equal(refused.status,409);assert.equal(obj(refused.body).error,'NO_ELIGIBLE_MATCH')
    assert.equal((await input.seed.query('SELECT assigned_to FROM public.claims WHERE claim_id=$1',[cases[2]])).rows[0].assigned_to,null)
    assert.equal((await input.seed.query("SELECT count(*)::int AS n FROM public.ue_authority_resource_relationships WHERE organization_id=$1 AND resource_id=$2 AND relation IN('owner','assignee') AND revoked_at IS NULL",[org,cases[2]])).rows[0].n,0)
   })
   await step('C05-member-cannot-auto-assign',async()=>{denied(await call(p.member.id,`/api/cases/${cases[2]}/assign`,'POST',{automatic:true}));assert.equal((await input.seed.query('SELECT assigned_to FROM public.claims WHERE claim_id=$1',[cases[2]])).rows[0].assigned_to,null)})
  })
  const upload=async(id:string,bytes:Buffer)=>{
   const form=new FormData();form.set('file',new Blob([Uint8Array.from(bytes)],{type:'text/plain'}),'owned-synthetic.txt');form.set('caseId',cases[0]);form.set('operation','create_document')
   const response=await fetch(w.origin+'/api/documents/intakes',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(30000),headers:{origin:w.origin,cookie:cookie(id)},body:form})
   const body=await response.json();return {status:response.status,body}
  }
  await family(async()=>{
   await step('C06-document-owner-boundary-and-unconfigured-storage-refusal',async()=>{
    assert.equal(cases.length,3,'OWN_NEW_CASES_REQUIRED');denied(await upload(f.actor,Buffer.from('Unrelated synthetic evidence')))
    const response=await upload(p.member.id,Buffer.from('Owned clean synthetic evidence'));assert.ok([502,503].includes(response.status),'UNCONFIGURED_STORAGE_MUST_REFUSE_CLEAN_ADMISSION')
    assert.equal((await input.seed.query("SELECT count(*)::int AS n FROM public.document_intakes WHERE organization_id=$1 AND matter_id=$2 AND (accepted_document_id IS NOT NULL OR accepted_version_id IS NOT NULL OR object_state='attached')",[org,cases[0]])).rows[0].n,0,'FAILED_STORAGE_MUST_NOT_ADMIT_DOCUMENT')
   })
   await step('C07-real-malware-refusal-with-no-admitted-document',async()=>{
    const response=await upload(p.member.id,baseAntivirusControl())
    assert.equal(response.status,400);assert.ok(JSON.stringify(response.body).includes('File blocked by malware scan'),'ACTUAL_MALWARE_REFUSAL_REQUIRED')
    assert.equal((await input.seed.query("SELECT count(*)::int AS n FROM public.document_intakes WHERE organization_id=$1 AND matter_id=$2 AND object_state='attached'",[org,cases[0]])).rows[0].n,0)
   })
  })
  await family(async()=>{
   await step('C08-member-started-thread-and-exact-retry',async()=>{
    const body={subject:'Owned synthetic base conversation',body:'Synthetic member request for representation.',clientRequestId:randomUUID()}
    threadId=uuid(ok(await call(p.member.id,'/api/messages/threads','POST',body),201).id)
    assert.equal(uuid(ok(await call(p.member.id,'/api/messages/threads','POST',body),201).id),threadId)
    await audit('messages.thread.create',threadId,p.member.id)
   })
   await step('C09-explicit-triage-and-real-staff-reply',async()=>{
    denied(await call(p.vice_president.id,`/api/messages/threads/${threadId}/messages`))
    const designation=ok(await call(f.administrator,'/api/triage-designations','POST',{scope:'messages',userId:p.vice_president.id,expiresAt:new Date(Date.now()+30*60_000).toISOString()}),201);designationId=uuid(designation.id)
    ok(await call(p.vice_president.id,`/api/messages/threads/${threadId}/assignment`,'POST',{action:'assign',toStaffId:p.vice_president.id,reason:'Owned explicit triage'}))
    const body={body:'Synthetic staff reply visible to the member.',clientRequestId:randomUUID()}
    const reply=ok(await call(p.vice_president.id,`/api/messages/threads/${threadId}/messages`,'POST',body),201);replyId=uuid(obj(reply.message).id)
    const replay=ok(await call(p.vice_president.id,`/api/messages/threads/${threadId}/messages`,'POST',body));assert.equal(uuid(obj(replay.message).id),replyId)
    const view=ok(await call(p.member.id,`/api/messages/threads/${threadId}/messages`));assert.ok(JSON.stringify(view).includes(body.body));await audit('messages.message.create',replyId,p.vice_president.id)
   })
   await step('C10-unrelated-thread-refusal-and-reply-idempotency',async()=>{
    denied(await call(f.actor,`/api/messages/threads/${threadId}/messages`));denied(await call(f.actor,`/api/messages/threads/${threadId}/messages`,'POST',{body:'Must not persist',clientRequestId:randomUUID()}))
    assert.equal((await input.seed.query('SELECT count(*)::int AS n FROM public.messages WHERE thread_id=$1',[threadId])).rows[0].n,2)
   })
  })
  await family(async()=>{
   await step('C11-own-privacy-request-and-unrelated-subject-refusal',async()=>{
    const body={requestType:'access',scopes:['account_profile','consents','privacy_requests'],description:'Synthetic account-category privacy access request.',clientRequestId:randomUUID()}
    const made=obj(ok(await call(p.member.id,'/api/privacy/dsar','POST',body),201).request);privacyId=uuid(made.id);privacyThread=uuid(made.threadId)
    assert.equal(uuid(obj(ok(await call(p.member.id,'/api/privacy/dsar','POST',body)).request).id),privacyId)
    denied(await call(f.actor,`/api/privacy/dsar/${privacyId}`));await audit('privacy.request.received',privacyId,p.member.id)
   })
   await step('C12-assigned-identity-review-not-self-verification',async()=>{
    assert.ok(designationId,'ACTUAL_OWNED_MESSAGE_TRIAGE_REQUIRED')
    ok(await call(p.vice_president.id,`/api/messages/threads/${privacyThread}/assignment`,'POST',{action:'assign',toStaffId:p.vice_president.id,reason:'Owned explicit privacy handling'}))
    const body={action:'verify_identity',body:'Synthetic authenticated account reviewed.',coveredScopes:[],exemptions:[],verificationBasis:'authenticated_account_reviewed',expectedResponseId:null,clientRequestId:randomUUID()}
    denied(await call(p.member.id,`/api/privacy/threads/${privacyThread}`,'POST',body))
    const verified=uuid(ok(await call(p.vice_president.id,`/api/privacy/threads/${privacyThread}`,'POST',body)).id)
    responseId=uuid(ok(await call(p.vice_president.id,`/api/privacy/threads/${privacyThread}`,'POST',{action:'respond',body:'Synthetic reviewed account categories are available.',coveredScopes:['account_profile','consents','privacy_requests'],exemptions:[],expectedResponseId:verified,clientRequestId:randomUUID()})).id)
   })
   await step('C13-reviewed-account-export-hash-acknowledgement-and-cancellation',async()=>{
    const response=await fetch(w.origin+`/api/privacy/dsar/${privacyId}/export`,{method:'POST',redirect:'manual',signal:AbortSignal.timeout(30000),headers:{origin:w.origin,cookie:cookie(p.member.id),'content-type':'application/json'},body:JSON.stringify({expectedResponseId:responseId})})
    assert.equal(response.status,200);const bytes=Buffer.from(await response.arrayBuffer());assert.ok(bytes.length<1024*1024);exportHash=hash(bytes);assert.equal(response.headers.get('x-privacy-export-sha256'),exportHash)
    const archive=obj(JSON.parse(bytes.toString('utf8')));assert.equal(archive.schema,'ue_privacy_account_export_v1');assert.equal(archive.requestId,privacyId);assert.equal(obj(obj(archive.data).accountProfile).userId,p.member.id);assert.equal(obj(obj(archive.data).accountProfile).organizationId,org)
    ok(await call(p.member.id,`/api/privacy/dsar/${privacyId}`,'POST',{action:'acknowledge',expectedResponseId:responseId,exportSha256:exportHash}))
    assert.equal((await input.seed.query('SELECT status FROM public.gdpr_data_requests WHERE id=$1',[privacyId])).rows[0].status,'completed');await audit('privacy.account_export.generated',privacyId,p.member.id);await audit('privacy.response.acknowledged',privacyId,p.member.id)
    const own=obj(ok(await call(p.member.id,'/api/privacy/dsar','POST',{requestType:'erasure',scopes:['account_profile'],description:'Synthetic erasure request cancelled by its requester.',clientRequestId:randomUUID()}),201).request),id=uuid(own.id)
    ok(await call(p.member.id,`/api/privacy/dsar/${id}`,'POST',{action:'cancel',expectedResponseId:null}))
    assert.equal((await input.seed.query('SELECT status FROM public.gdpr_data_requests WHERE id=$1',[id])).rows[0].status,'cancelled')
   })
  })
 }catch(e){active.status='FAIL';active.failureCode=failure(e)}
 finally{
  if(world){
   const w=world,admin=w.cookies.get(f.administrator)
   // Every owned cleanup action is attempted. A failure never suppresses later
   // session closure or the independent original-state/MFA preservation readback.
   if(designationId)try{assert.ok(admin,'ACTUAL_ADMIN_CLEANUP_SESSION_REQUIRED');assert.equal((await w.request(admin,`/api/triage-designations?designationId=${designationId}`,'DELETE')).status,200);result.cleanup.ownTriageRevoked=true}
   catch{result.cleanup.errors.push('OWNED_TRIAGE_REVOCATION_FAILED')}
   else result.cleanup.ownTriageRevoked=true
   let profileFailures=0
   for(const profile of profiles)try{assert.ok(admin,'ACTUAL_ADMIN_CLEANUP_SESSION_REQUIRED');assert.equal((await w.request(admin,'/api/assignment-profiles','PUT',{...profile,active:false})).status,200)}
   catch{profileFailures++;result.cleanup.errors.push('OWNED_MATCHING_PROFILE_CLOSURE_FAILED')}
   result.cleanup.ownProfilesInactive=profileFailures===0
   try{const closed=await w.close();assert.equal(closed.originalStatePreserved,true);assert.equal(closed.ownSessionsClosed,true);assert.equal(closed.retainedSyntheticActors,0);result.cleanup.originalStatePreserved=true;result.cleanup.ownSessionsClosed=true}
   catch{result.cleanup.errors.push('OWNED_SESSION_OR_ORIGINAL_STATE_CLOSURE_FAILED')}
   const check=result.checks.find(c=>c.id==='C14-owned-cleanup-and-original-state-preservation')!
   check.status=result.cleanup.errors.length===0?'PASS':'FAIL'
   if(check.status==='FAIL')check.failureCode='OWNED_BASE_FLOW_CLEANUP_FAILED'
  }
 }
 if(result.checks.every(c=>c.status==='PASS')&&result.cleanup.errors.length===0)result.status='PASS_LOCAL_SCOPE'
 assert.equal(result.status==='PASS_LOCAL_SCOPE',baseLocalWorkflowsPassed(result),'COMPLETE_LOCAL_SCOPE_RECEIPT_REQUIRED')
 return result
}
