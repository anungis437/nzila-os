/** Distinct production-store ceremony + production-HTTP consent/diagnostics.
 * The public mandate schema intentionally excludes platform_staff; this probe
 * never widens it or inserts a mandate with the fixture operator.
 */
import {runOwnedFixtureCleanup,type OwnedFixtureCleanupAction} from './owned-fixture-cleanup'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DEFAULT_ISSUANCE_TEMPLATES} from '../../lib/authority/issuance'
import {activeMembershipSource} from '../../lib/authority/store/active-membership-source'
import {draftIssuanceRule,requestRuleAdoption,activateIssuanceRule,requestIssuanceApproval,issueMandate,changeMandate,retireIssuanceRule} from '../../lib/authority/store/lifecycle'
import {recordApprovalDecision} from '../../lib/authority/store/mutations'
import {AuthorityStoreError} from '../../lib/authority/store/executor'
import {PLATFORM_ORGANIZATION_ID as P} from '../../lib/authority/platform-organization'
import {UE_TEST_USERS as U,UE_TEST_USER_PASSWORD} from '../../tests/fixtures/test-users'
import {readRuntimeFixtureAuth,type RuntimeFixtureAuth} from '../runtime/fixture-auth'
import {openOwnedPersonaFixture,personaRecord as record,personaData as data,personaFailureCode,type OwnedPersonaInput,type OwnedPersonaActor} from './owned-persona-served-fixture'

export const ACCEPTED_PLATFORM_STAFF_CHECKS=[
 'S01-declared-office-actors-real-password-mfa',
 'S02-source-bound-platform-rule-adoption',
 'S03-independently-approved-unaccepted-staff-mandate',
 'S04-real-holder-acceptance-and-exact-capability',
 'S05-customer-request-and-distinct-consent-reviewer',
 'S06-purpose-consent-aggregate-read-and-audit',
 'S07-target-and-customer-session-boundaries',
 'S08-consent-revocation-ends-diagnostic-read',
 'S09-source-staff-revocation-and-rule-retirement',
 'S10-owned-offices-sessions-and-original-state-preserved',
] as const
type Status='UNEXECUTED'|'PASS'|'FAIL'
type CheckId=(typeof ACCEPTED_PLATFORM_STAFF_CHECKS)[number]
export interface AcceptedPlatformStaffResult{
 status:'PASS'|'FAIL';checks:Array<{id:CheckId;status:Status;failureCode?:string}>
 cleanup:{ownerRoleRestored:boolean;consentTerminal:boolean;mandateRevoked:boolean;rulesRetired:boolean;originalStatePreserved:boolean;ownSessionsClosed:boolean;newOfficeMembershipsInactive:boolean;retainedSyntheticActors:number;errors:string[]}
 limitations:string[]
}
export function acceptedPlatformStaffPassed(result:AcceptedPlatformStaffResult){
 return result.status==='PASS'&&result.checks.length===ACCEPTED_PLATFORM_STAFF_CHECKS.length&&
  ACCEPTED_PLATFORM_STAFF_CHECKS.every(id=>result.checks.filter(row=>row.id===id&&row.status==='PASS').length===1)&&
  result.cleanup.ownerRoleRestored&&result.cleanup.consentTerminal&&result.cleanup.mandateRevoked&&result.cleanup.rulesRetired&&
  result.cleanup.originalStatePreserved&&result.cleanup.ownSessionsClosed&&result.cleanup.newOfficeMembershipsInactive&&result.cleanup.retainedSyntheticActors===2&&result.cleanup.errors.length===0
}
/** This projection is actual stored state counts, never a service-health claim. */
export function assertAcceptedStaffDiagnostic(value:unknown,target:string,grant:string,counts:Record<string,number>){
 const row=record(value)
 assert.deepEqual(Object.keys(row).sort(),['organizationId','grantId','purpose','expiresAt','observedAt','ingestionBatchStates','serviceHealth'].sort(),'DIAGNOSTIC_MUST_EXPOSE_ONLY_DECLARED_AGGREGATES')
 assert.equal(row.organizationId,target);assert.equal(row.grantId,grant);assert.equal(row.purpose,'operational_diagnostics');assert.equal(row.serviceHealth,'not_assessed')
 assert.ok(typeof row.expiresAt==='string'&&Number.isFinite(Date.parse(row.expiresAt)));assert.ok(typeof row.observedAt==='string'&&Number.isFinite(Date.parse(row.observedAt)))
 assert.deepEqual(row.ingestionBatchStates,counts,'DIAGNOSTIC_MUST_MATCH_REAL_TARGET_STATE_COUNTS')
}

export async function runAcceptedPlatformStaffServedAcceptance(input:OwnedPersonaInput):Promise<AcceptedPlatformStaffResult>{
 const result:AcceptedPlatformStaffResult={status:'FAIL',checks:ACCEPTED_PLATFORM_STAFF_CHECKS.map(id=>({id,status:'UNEXECUTED'})),
  cleanup:{ownerRoleRestored:false,consentTerminal:false,mandateRevoked:false,rulesRetired:false,originalStatePreserved:false,ownSessionsClosed:false,newOfficeMembershipsInactive:false,retainedSyntheticActors:0,errors:[]},
  limitations:[
   'Source-store issuance ceremony and actual HTTP holder acceptance/customer consent/diagnostics on the admitted owned same-build fixture. This is not public platform-staff issuance UI/API acceptance.',
   'Two controlled synthetic executive office actors are declared by the existing canonical fixture producer, using genuine password/MFA sessions. They are not real institutional reviewers and do not receive platform-system eligibility.',
   'Only the dedicated smoke administrator holds platform-system eligibility, is restored to officer before staff issuance, and receives only platform.organization.manage. Owner standing is not used for the diagnostic positive.',
   'Customer consent uses the two existing eligible customer actors and appends only its own requested→approved→revoked row after all base260/authority15/session1 stages.',
   'No raw operator mandate/rule/acceptance/audit INSERT; every such write uses the real restricted runtime bearer and production store or production HTTP.',
   'No case/medical/member content, external delivery, live institution adoption, expiry waiting/concurrency, staging or release qualification is claimed.',
  ]}
 let ctx:Awaited<ReturnType<typeof openOwnedPersonaFixture>>|undefined,active=result.checks[0]
 let first:OwnedPersonaActor|undefined,second:OwnedPersonaActor|undefined,grantId:string|undefined,mandateId:string|undefined
 const rules:string[]=[],deps={memberships:activeMembershipSource},target=U.adminPrimary.orgId
 const step=async(id:CheckId,work:()=>Promise<void>)=>{active=result.checks.find(row=>row.id===id)!;await work();active.status='PASS'}
 const cookie=(id:string)=>{const value=ctx!.cookies.get(id);assert.ok(value);return value}
 const http=async(id:string,pathname:string,method='GET',body?:unknown)=>ctx!.request(cookie(id),pathname,method,body)
 const audited=async(action:string,table:string,id:string,actor:string)=>{
  assert.ok(['ue_authority_issuance_rules','ue_authority_mandates','ue_authority_acceptances','ue_support_access_grants'].includes(table))
  const rows=(await input.seed.query(`SELECT a.content_hash FROM public.audit_logs a JOIN public.${table} t ON a.resource_id=t.id::text AND a.organization_id=t.organization_id AND a.xmin=t.xmin WHERE t.id=$1 AND a.resource_type=$2 AND a.action=$3 AND a.user_id=$4`,[id,table,action,actor])).rows
  assert.equal(rows.length,1,'ACTUAL_SAME_TRANSACTION_IMMUTABLE_AUDIT_REQUIRED');assert.match(rows[0].content_hash,/^[0-9a-f]{64}$/i)
 }
 const grantFingerprint=async()=>(await input.seed.query('SELECT id::text,md5(to_jsonb(g)::text) AS hash FROM public.ue_support_access_grants g WHERE organization_id=$1 ORDER BY id',[target])).rows
 const diagnosticCount=async()=>Number((await input.seed.query("SELECT count(*)::int AS n FROM public.audit_logs WHERE user_id=$1 AND action='support_access.diagnostics.read' AND resource_id=$2",[input.fixture.administrator,grantId])).rows[0].n)
 const staffAuthority=async()=>{
  const rows=(await input.seed.query("SELECT m.role,u.is_system_admin FROM user_management.organization_users m JOIN user_management.users u ON u.user_id=m.user_id WHERE m.user_id=$1 AND m.organization_id=$2 AND m.is_active=true",[input.fixture.administrator,P])).rows
  assert.deepEqual(rows,[{role:'officer',is_system_admin:true}],'ACCEPTED_STAFF_POSITIVE_MUST_NOT_USE_OWNER_STANDING')
 }
 try{
  await step('S01-declared-office-actors-real-password-mfa',async()=>{
   ctx=await openOwnedPersonaFixture(input)
   assert.equal((await input.seed.query("SELECT count(*)::int AS n FROM public.ue_authority_issuance_rules WHERE organization_id=$1 AND domain='platform_staff' AND status='active'",[P])).rows[0].n,0,'PRIOR_PLATFORM_RULE_MUST_NOT_BE_REPLACED')
   assert.equal((await input.seed.query("SELECT count(*)::int AS n FROM public.ue_authority_mandates WHERE organization_id=$1 AND principal_user_id=$2 AND revoked_at IS NULL",[P,input.fixture.administrator])).rows[0].n,0,'PRIOR_STAFF_AUTHORITY_MUST_NOT_BE_CHANGED')
   await staffAuthority()
   first=await ctx.declare('executive',P);second=await ctx.declare('executive',P)
   await ctx.signIn(first,P);await ctx.signIn(second,P)
   await ctx.signIn({id:input.fixture.administrator,email:`${input.fixture.administrator}@example.invalid`},P)
   const fixtureAuth=readRuntimeFixtureAuth(input.operatorUrl);assert.ok(fixtureAuth,'EXISTING_PRIVATE_CORE_FIXTURE_PROVENANCE_REQUIRED')
   for(const person of [U.adminPrimary,U.executivePrimary]){
    const source:RuntimeFixtureAuth['users'][string]=fixtureAuth.users[person.userId];assert.ok(source);assert.equal(source.email,person.email);assert.equal(source.organizationId,person.orgId)
    await ctx.signIn({id:person.userId,email:person.email},person.orgId,UE_TEST_USER_PASSWORD,source.mfaSecret)
   }
  })
  await step('S02-source-bound-platform-rule-adoption',async()=>{
   await ctx!.setOwner(true)
   try{
    for(const operation of ['issue','revoke'] as const){
     const template=DEFAULT_ISSUANCE_TEMPLATES.find(row=>row.domain==='platform_staff'&&row.operation===operation);assert.ok(template)
     const ruleId=await ctx!.as(input.fixture.administrator,P,tx=>draftIssuanceRule(tx,deps,{...template,organizationId:P,draftedBy:input.fixture.administrator}));rules.push(ruleId)
     const approval=await ctx!.as(input.fixture.administrator,P,tx=>requestRuleAdoption(tx,deps,{organizationId:P,ruleId,actorUserId:input.fixture.administrator,sourceInstrument:'Synthetic owned platform source-store qualification, not institutional activation',namedApproverIds:[first!.id,second!.id]}))
     for(const person of [first!,second!])await ctx!.as(person.id,P,tx=>recordApprovalDecision(tx,deps,{organizationId:P,approvalRequestId:approval,approverUserId:person.id,decision:'approved'}))
     await ctx!.as(input.fixture.administrator,P,tx=>activateIssuanceRule(tx,deps,{organizationId:P,ruleId,actorUserId:input.fixture.administrator,approvalRequestId:approval}))
     await audited('authority.rule.activate','ue_authority_issuance_rules',ruleId,input.fixture.administrator)
    }
   }finally{await ctx!.setOwner(false);result.cleanup.ownerRoleRestored=true}
   await staffAuthority()
  })
  await step('S03-independently-approved-unaccepted-staff-mandate',async()=>{
   mandateId=randomUUID();const clock=(await input.seed.query('SELECT clock_timestamp() AS now')).rows[0].now as Date
   const fields={id:mandateId,organizationId:P,issuerUserId:first!.id,holderUserId:input.fixture.administrator,kind:'platform_staff' as const,powers:['platform.organization.manage'],scope:{},sourceInstrument:'Synthetic owned accepted staff fixture, no customer case authority',effectiveAt:new Date(clock.getTime()-1000),expiresAt:new Date(clock.getTime()+1800000)}
   const before=(await input.seed.query('SELECT id::text FROM public.ue_authority_mandates WHERE id=$1',[mandateId])).rows
   await assert.rejects(ctx!.as(first!.id,P,tx=>issueMandate(tx,deps,fields)),error=>error instanceof AuthorityStoreError&&error.code==='DENIED'&&error.message.includes('APPROVAL_NOT_SATISFIED'),'UNAPPROVED_SOURCE_ISSUANCE_MUST_REFUSE')
   assert.deepEqual((await input.seed.query('SELECT id::text FROM public.ue_authority_mandates WHERE id=$1',[mandateId])).rows,before)
   const approval=await ctx!.as(first!.id,P,tx=>requestIssuanceApproval(tx,deps,{...fields,instrumentId:mandateId!,namedApproverIds:[second!.id]}))
   await ctx!.as(second!.id,P,tx=>recordApprovalDecision(tx,deps,{organizationId:P,approvalRequestId:approval,approverUserId:second!.id,decision:'approved'}))
   const issued=await ctx!.as(first!.id,P,tx=>issueMandate(tx,deps,{...fields,approvalRequestId:approval}));assert.equal(issued.mandateId,mandateId)
   await audited('authority.mandate.issue','ue_authority_mandates',mandateId,first!.id)
   const row=(await input.seed.query('SELECT kind,powers,principal_user_id,granted_by,approval_request_id::text,requires_acceptance,status FROM public.ue_authority_mandates WHERE id=$1',[mandateId])).rows[0]
   assert.deepEqual(row,{kind:'platform_staff',powers:['platform.organization.manage'],principal_user_id:input.fixture.administrator,granted_by:first!.id,approval_request_id:approval,requires_acceptance:true,status:'active'})
   assert.equal((await input.seed.query('SELECT count(*)::int AS n FROM public.ue_authority_acceptances WHERE instrument_id=$1',[mandateId])).rows[0].n,0)
   assert.equal((await http(input.fixture.administrator,`/api/platform/support-access?organizationId=${target}`)).status,403,'UNACCEPTED_STAFF_MUST_NOT_EXERCISE_CAPABILITY')
  })
  await step('S04-real-holder-acceptance-and-exact-capability',async()=>{
   const before=(await input.seed.query('SELECT id FROM public.ue_authority_acceptances WHERE instrument_id=$1',[mandateId])).rows
   assert.equal((await http(first!.id,`/api/governance/authority/mandates/${mandateId}/accept`,'POST',{})).status,403,'WRONG_HOLDER_MUST_NOT_ACCEPT')
   assert.deepEqual((await input.seed.query('SELECT id FROM public.ue_authority_acceptances WHERE instrument_id=$1',[mandateId])).rows,before)
   const accepted=await http(input.fixture.administrator,`/api/governance/authority/mandates/${mandateId}/accept`,'POST',{});assert.equal(accepted.status,200)
   const receipt=data(accepted.body);assert.equal(receipt.mandateId,mandateId);assert.equal(typeof receipt.acceptanceId,'string')
   await audited('authority.mandate.accept','ue_authority_acceptances',String(receipt.acceptanceId),input.fixture.administrator)
   await staffAuthority()
   assert.equal((await http(input.fixture.administrator,'/api/platform/stats')).status,403,'UNGRANTED_PLATFORM_CAPABILITY_MUST_REFUSE')
   assert.equal((await http(input.fixture.administrator,`/api/platform/support-access?organizationId=${target}`)).status,404,'MANDATE_ALONE_MUST_NOT_CREATE_CUSTOMER_CONSENT')
  })
  await step('S05-customer-request-and-distinct-consent-reviewer',async()=>{
   const before=await grantFingerprint()
   const response=await http(U.adminPrimary.userId,'/api/admin/support-access','POST',{granteeUserId:input.fixture.administrator,purpose:'operational_diagnostics',durationMinutes:30,reason:`Owned accepted platform-staff qualification ${randomUUID()}`})
   assert.equal(response.status,201);grantId=String(data(response.body).id)
   await audited('support_access.requested','ue_support_access_grants',grantId,U.adminPrimary.userId)
   assert.equal((await grantFingerprint()).length,before.length+1)
   const row=(await input.seed.query('SELECT status,purpose,scope,authority_protocol_version FROM public.ue_support_access_grants WHERE id=$1',[grantId])).rows[0];assert.deepEqual(row,{status:'requested',purpose:'operational_diagnostics',scope:'read',authority_protocol_version:1})
   const requested=await grantFingerprint()
   assert.equal((await http(U.adminPrimary.userId,`/api/admin/support-access/${grantId}`,'POST',{action:'approve'})).status,403,'REQUESTER_MUST_NOT_APPROVE_OWN_CONSENT')
   assert.deepEqual(await grantFingerprint(),requested)
   assert.equal((await http(input.fixture.administrator,`/api/platform/support-access/diagnostics?organizationId=${target}&grantId=${grantId}`)).status,403,'REQUESTED_CONSENT_MUST_NOT_RELEASE_DIAGNOSTICS')
  })
  await step('S06-purpose-consent-aggregate-read-and-audit',async()=>{
   const approved=await http(U.executivePrimary.userId,`/api/admin/support-access/${grantId}`,'POST',{action:'approve',note:'Synthetic controlled QA consent only'});assert.equal(approved.status,200);assert.equal(data(approved.body).status,'approved')
   await audited('support_access.approved','ue_support_access_grants',grantId!,U.executivePrimary.userId)
   const row=(await input.seed.query('SELECT requested_by,decided_by,grantee_user_id,authority_protocol_version,EXTRACT(EPOCH FROM(expires_at-decided_at))*1000 AS duration_ms FROM public.ue_support_access_grants WHERE id=$1',[grantId])).rows[0]
   assert.equal(row.requested_by,U.adminPrimary.userId);assert.equal(row.decided_by,U.executivePrimary.userId);assert.equal(row.grantee_user_id,input.fixture.administrator);assert.equal(row.authority_protocol_version,1);assert.equal(Number(row.duration_ms),1800000)
   const live=await http(input.fixture.administrator,`/api/platform/support-access?organizationId=${target}`);assert.equal(live.status,200);assert.equal(data(live.body).id,grantId)
   await staffAuthority()
   const counts=Object.fromEntries((await input.seed.query('SELECT status::text AS state,count(*)::int AS count FROM public.ingestion_batches WHERE organization_id=$1 GROUP BY status ORDER BY status',[target])).rows.map(row=>[row.state,row.count]))
   const before=await diagnosticCount(),response=await http(input.fixture.administrator,`/api/platform/support-access/diagnostics?organizationId=${target}&grantId=${grantId}`);assert.equal(response.status,200)
   assertAcceptedStaffDiagnostic(data(response.body),target,grantId!,counts);assert.equal(await diagnosticCount(),before+1)
   const audit=(await input.seed.query("SELECT organization_id::text,user_id,content_hash,details FROM public.audit_logs WHERE action='support_access.diagnostics.read' AND resource_id=$1 AND user_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1",[grantId,input.fixture.administrator])).rows[0]
   assert.equal(audit.organization_id,P);assert.equal(audit.user_id,input.fixture.administrator);assert.match(audit.content_hash,/^[0-9a-f]{64}$/i)
   assert.deepEqual(audit.details,{targetOrganizationId:target,grantId,purpose:'operational_diagnostics',projection:'ingestion_state_counts',executionOrganizationId:P})
  })
  await step('S07-target-and-customer-session-boundaries',async()=>{
   const before=await diagnosticCount(),consent=await grantFingerprint()
   assert.equal((await http(input.fixture.administrator,`/api/platform/support-access/diagnostics?organizationId=${U.memberSecondary.orgId}&grantId=${grantId}`)).status,403)
   await ctx!.switchTo(input.fixture.administrator,input.fixture.organizations[0])
   assert.equal((await http(input.fixture.administrator,`/api/platform/support-access/diagnostics?organizationId=${target}&grantId=${grantId}`)).status,403,'REAL_CUSTOMER_SESSION_MUST_NOT_IMPERSONATE_PLATFORM_OR_TARGET')
   await ctx!.switchTo(input.fixture.administrator,P);await staffAuthority()
   assert.equal(await diagnosticCount(),before,'DENIED_READ_MUST_NOT_APPEND_SUCCESS_RECEIPT');assert.deepEqual(await grantFingerprint(),consent)
  })
  await step('S08-consent-revocation-ends-diagnostic-read',async()=>{
   const response=await http(U.adminPrimary.userId,`/api/admin/support-access/${grantId}`,'POST',{action:'revoke'});assert.equal(response.status,200);assert.equal(data(response.body).status,'revoked')
   await audited('support_access.revoked','ue_support_access_grants',grantId!,U.adminPrimary.userId);result.cleanup.consentTerminal=true
   const before=await diagnosticCount();assert.equal((await http(input.fixture.administrator,`/api/platform/support-access/diagnostics?organizationId=${target}&grantId=${grantId}`)).status,403);assert.equal(await diagnosticCount(),before)
   assert.equal((await http(input.fixture.administrator,`/api/platform/support-access?organizationId=${target}`)).status,404)
  })
  await step('S09-source-staff-revocation-and-rule-retirement',async()=>{
   await ctx!.as(first!.id,P,tx=>changeMandate(tx,deps,{organizationId:P,issuerUserId:first!.id,mandateId:mandateId!,change:'revoke'}))
   await audited('authority.mandate.revoke','ue_authority_mandates',mandateId!,first!.id);result.cleanup.mandateRevoked=true
   assert.equal((await http(input.fixture.administrator,`/api/platform/support-access?organizationId=${target}`)).status,403,'REMOVED_MANDATE_MUST_END_STAFF_AUTHORITY')
   for(const ruleId of rules){await ctx!.as(first!.id,P,tx=>retireIssuanceRule(tx,deps,P,ruleId,first!.id));await audited('authority.rule.retire','ue_authority_issuance_rules',ruleId,first!.id)}result.cleanup.rulesRetired=true
  })
 }catch(error){active.status='FAIL';active.failureCode=personaFailureCode(error)}
 finally{
  if(ctx){
   try{
    // Every own record gets its governed closure attempt even when a sibling fails.
    const actions:OwnedFixtureCleanupAction[]=[{id:'own-customer-consent-terminal',run:async()=>{
     if(grantId&&!result.cleanup.consentTerminal){
      const status=(await input.seed.query('SELECT status FROM public.ue_support_access_grants WHERE id=$1',[grantId])).rows[0]?.status
      if(status==='requested'){const response=await http(U.executivePrimary.userId,`/api/admin/support-access/${grantId}`,'POST',{action:'deny'});assert.equal(response.status,200)}
      else if(status==='approved'){const response=await http(U.adminPrimary.userId,`/api/admin/support-access/${grantId}`,'POST',{action:'revoke'});assert.equal(response.status,200)}
      result.cleanup.consentTerminal=['denied','revoked'].includes((await input.seed.query('SELECT status FROM public.ue_support_access_grants WHERE id=$1',[grantId])).rows[0]?.status)
      assert.equal(result.cleanup.consentTerminal,true,'OWN_CONSENT_MUST_BE_TERMINAL')
     }
    }},{id:'own-staff-mandate-revocation',run:async()=>{
     const mandate=mandateId?(await input.seed.query('SELECT revoked_at FROM public.ue_authority_mandates WHERE id=$1',[mandateId])).rows[0]:undefined
     if(mandate&&mandate.revoked_at===null&&!result.cleanup.mandateRevoked)await ctx!.as(first!.id,P,tx=>changeMandate(tx,deps,{organizationId:P,issuerUserId:first!.id,mandateId:mandateId!,change:'revoke'}))
     if(mandate){result.cleanup.mandateRevoked=(await input.seed.query('SELECT revoked_at IS NOT NULL AS revoked FROM public.ue_authority_mandates WHERE id=$1',[mandateId])).rows[0].revoked;assert.equal(result.cleanup.mandateRevoked,true,'OWN_MANDATE_MUST_BE_REVOKED')}
    }}]
    for(const ruleId of rules)actions.push({id:`own-rule-retirement:${ruleId}`,run:async()=>{
     const status=(await input.seed.query('SELECT status FROM public.ue_authority_issuance_rules WHERE id=$1',[ruleId])).rows[0]?.status
     if(status!=='retired')await ctx!.as(first!.id,P,tx=>retireIssuanceRule(tx,deps,P,ruleId,first!.id))
    }})
    actions.push({id:'own-rule-retirement-readback',run:async()=>{
     if(rules.length===2){result.cleanup.rulesRetired=(await input.seed.query("SELECT count(*)::int AS n FROM public.ue_authority_issuance_rules WHERE id=ANY($1::uuid[]) AND status='retired'",[rules])).rows[0].n===2;assert.equal(result.cleanup.rulesRetired,true,'OWN_RULES_MUST_BE_RETIRED')}
    }})
    await runOwnedFixtureCleanup(actions)
   }catch(error){result.cleanup.errors.push('OWNED_GOVERNED_RECORD_CLOSURE_FAILED');active.status='FAIL';active.failureCode=personaFailureCode(error)}
   try{await step('S10-owned-offices-sessions-and-original-state-preserved',async()=>{const closed=await ctx!.close();Object.assign(result.cleanup,closed);assert.equal(closed.retainedSyntheticActors,2)})}
   catch(error){result.cleanup.errors.push('OWNED_FIXTURE_PRESERVATION_FAILED');active.status='FAIL';active.failureCode=personaFailureCode(error)}
  }
 }
 if(result.checks.every(row=>row.status==='PASS')&&result.cleanup.errors.length===0)result.status='PASS'
 assert.equal(result.status==='PASS',acceptedPlatformStaffPassed(result),'COMPLETE_ACCEPTED_STAFF_RECEIPT_REQUIRED')
 return result
}
