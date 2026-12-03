/** Two customer capacities for one NEW synthetic principal, using the existing
 * declared fixture producer and genuine HTTP password/MFA/context switching.
 */
import assert from 'node:assert/strict'
import {openOwnedPersonaFixture,personaRecord as record,personaData as data,personaFailureCode,type OwnedPersonaInput,type OwnedPersonaActor} from './owned-persona-served-fixture'

export const DUAL_CUSTOMER_CHECKS=[
 'D01-new-declared-dual-customer-identity-and-real-login',
 'D02-member-context-has-no-administrative-roster-or-settings',
 'D03-real-admin-context-and-own-roster-readback',
 'D04-returned-member-context-cannot-borrow-admin-authority',
 'D05-own-memberships-sessions-and-original-state-preserved',
] as const
type CheckId=(typeof DUAL_CUSTOMER_CHECKS)[number]
type Status='UNEXECUTED'|'PASS'|'FAIL'
export interface DualCustomerResult{
 status:'PASS'|'FAIL';checks:Array<{id:CheckId;status:Status;failureCode?:string}>
 cleanup:{ownerRoleRestored:boolean;originalStatePreserved:boolean;ownSessionsClosed:boolean;newOfficeMembershipsInactive:boolean;retainedSyntheticActors:number;errors:string[]}
 limitations:string[]
}
export function dualCustomerPassed(result:DualCustomerResult){
 return result.status==='PASS'&&result.checks.length===DUAL_CUSTOMER_CHECKS.length&&
  DUAL_CUSTOMER_CHECKS.every(id=>result.checks.filter(row=>row.id===id&&row.status==='PASS').length===1)&&
  result.cleanup.ownerRoleRestored&&result.cleanup.originalStatePreserved&&result.cleanup.ownSessionsClosed&&result.cleanup.newOfficeMembershipsInactive&&result.cleanup.retainedSyntheticActors===1&&result.cleanup.errors.length===0
}

export async function runDualCustomerServedAcceptance(input:OwnedPersonaInput):Promise<DualCustomerResult>{
 const result:DualCustomerResult={status:'FAIL',checks:DUAL_CUSTOMER_CHECKS.map(id=>({id,status:'UNEXECUTED'})),cleanup:{ownerRoleRestored:false,originalStatePreserved:false,ownSessionsClosed:false,newOfficeMembershipsInactive:false,retainedSyntheticActors:0,errors:[]},
  limitations:[
   'Explicit controlled QA fixture setup through the existing declared canonical actor producer, not invitation/delivery/onboarding acceptance or a grant to any real institution.',
   'One new principal receives member and admin memberships in two disjoint newly owned smoke graph organizations. No existing smoke/core identity, credential or membership is rewritten.',
   'Genuine password/MFA HTTP sessions and real rotations determine the active organization. A stored admin role elsewhere supplies no active member-context administrative power.',
   'Only own canonical contact projections and immutable audits may be appended. Existing business and identity authority remain preserved; newly created fixture memberships close and all own sessions end.',
   'This is customer role/context and roster/profile proof when executed, not case designation, clinical authority, invitation acceptance, production/staging or release qualification.',
  ]}
 let ctx:Awaited<ReturnType<typeof openOwnedPersonaFixture>>|undefined,active=result.checks[0],person:OwnedPersonaActor|undefined,memberOrg='',adminOrg=''
 const step=async(id:CheckId,work:()=>Promise<void>)=>{active=result.checks.find(row=>row.id===id)!;await work();active.status='PASS'}
 const http=async(pathname:string,method='GET',body?:unknown)=>{const cookie=ctx!.cookies.get(person!.id);assert.ok(cookie);return ctx!.request(cookie,pathname,method,body)}
 const directory=async(organizationId:string,role:string)=>{
  const response=await http('/api/members/self/bootstrap','POST',{});assert.equal(response.status,200,'ACTUAL_CANONICAL_CONTACT_PROJECTION_REQUIRED')
  const receipt=data(response.body);assert.equal(receipt.created,true,'FRESH_OWN_DIRECTORY_ROW_REQUIRED');assert.equal(typeof receipt.memberId,'string')
  const rows=(await input.seed.query('SELECT id::text,user_id,organization_id::text,role,status FROM public.organization_members WHERE id=$1',[receipt.memberId])).rows
  assert.deepEqual(rows,[{id:receipt.memberId,user_id:person!.id,organization_id:organizationId,role,status:'active'}],'EXACT_SAME_PRINCIPAL_SCOPED_DIRECTORY_READBACK_REQUIRED')
  const audits=(await input.seed.query("SELECT a.user_id,a.content_hash FROM public.audit_logs a JOIN public.organization_members m ON m.id::text=a.resource_id AND m.organization_id=a.organization_id AND m.xmin=a.xmin WHERE m.id=$1 AND a.action='member.directory_projected' AND a.resource_type='organization_members'",[receipt.memberId])).rows
  assert.equal(audits.length,1);assert.equal(audits[0].user_id,person!.id);assert.match(audits[0].content_hash,/^[0-9a-f]{64}$/i)
 }
 try{
  await step('D01-new-declared-dual-customer-identity-and-real-login',async()=>{
   ctx=await openOwnedPersonaFixture(input);memberOrg=input.fixture.organizations[1];adminOrg=ctx.graph[2].id;assert.notEqual(memberOrg,adminOrg)
   assert.ok(!ctx.graph[2].hierarchy_path.includes(memberOrg),'DUAL_CUSTOMER_CONTEXTS_MUST_BE_DISJOINT_BRANCHES')
   person=await ctx.declare('member',memberOrg);await ctx.addMembership(person,adminOrg,'admin')
   const memberships=(await input.seed.query('SELECT organization_id::text,role,is_active FROM user_management.organization_users WHERE user_id=$1 ORDER BY organization_id',[person.id])).rows
   assert.deepEqual(memberships,[{organization_id:memberOrg,role:'member',is_active:true},{organization_id:adminOrg,role:'admin',is_active:true}].sort((a,b)=>a.organization_id.localeCompare(b.organization_id)))
   assert.equal((await input.seed.query('SELECT is_system_admin FROM user_management.users WHERE user_id=$1',[person.id])).rows[0].is_system_admin,false)
   await ctx.signIn(person,memberOrg)
   const choices=await http('/api/users/me/organizations');assert.equal(choices.status,200)
   const body=record(choices.body);assert.equal(body.activeOrganizationId,memberOrg);assert.ok(Array.isArray(body.memberships))
   assert.deepEqual((body.memberships as Array<{organizationId:string;role:string}>).map(row=>({organizationId:row.organizationId,role:row.role})).sort((a,b)=>a.organizationId.localeCompare(b.organizationId)),[{organizationId:memberOrg,role:'member'},{organizationId:adminOrg,role:'admin'}].sort((a,b)=>a.organizationId.localeCompare(b.organizationId)))
  })
  await step('D02-member-context-has-no-administrative-roster-or-settings',async()=>{
   await directory(memberOrg,'member')
   const current=await http('/api/organizations/current');assert.equal(current.status,200);const row=data(current.body);assert.equal(row.id,memberOrg)
   for(const key of ['settings','billing_contact_id','subscription_tier','created_by','legacy_org_id'])assert.equal(Object.hasOwn(row,key),false,'MEMBER_PROFILE_MUST_NOT_EXPOSE_ADMINISTRATIVE_METADATA')
   assert.equal((await http(`/api/organizations/${memberOrg}/members`)).status,403,'MEMBER_CONTEXT_MUST_NOT_HAVE_ROSTER_AUTHORITY')
   assert.equal((await http('/api/organization/members')).status,403,'MEMBER_CONTEXT_MUST_NOT_HAVE_STAFF_DIRECTORY_AUTHORITY')
  })
  await step('D03-real-admin-context-and-own-roster-readback',async()=>{
   await ctx!.switchTo(person!.id,adminOrg);await directory(adminOrg,'admin')
   const current=await http('/api/organizations/current');assert.equal(current.status,200);const row=data(current.body);assert.equal(row.id,adminOrg);assert.equal(Object.hasOwn(row,'settings'),true)
   const response=await http(`/api/organizations/${adminOrg}/members`);assert.equal(response.status,200);const rows=record(response.body).data;assert.ok(Array.isArray(rows))
   const mine=(rows as Array<Record<string,unknown>>).find(row=>row.user_id===person!.id);assert.ok(mine);assert.equal(mine.organization_id,adminOrg);assert.equal(mine.role,'admin');assert.equal(mine.status,'active')
   assert.ok((rows as Array<Record<string,unknown>>).every(row=>row.organization_id===adminOrg),'ADMIN_ROSTER_MUST_REMAIN_EXACT_TENANT')
  })
  await step('D04-returned-member-context-cannot-borrow-admin-authority',async()=>{
   const oldAdmin=ctx!.cookies.get(person!.id)!;await ctx!.switchTo(person!.id,memberOrg)
   const current=await http('/api/organizations/current');assert.equal(current.status,200);const row=data(current.body);assert.equal(row.id,memberOrg);assert.equal(Object.hasOwn(row,'settings'),false)
   assert.equal((await http(`/api/organizations/${memberOrg}/members`)).status,403)
   assert.equal((await http(`/api/organization/members?organization=${adminOrg}`)).status,403,'QUERY_TENANT_CANNOT_BORROW_OTHER_MEMBERSHIP_ROLE')
   assert.equal((await ctx!.request(oldAdmin,'/api/organization/members')).status,401,'OLD_ADMIN_SESSION_MUST_NOT_SURVIVE_REAL_SWITCH')
   const rows=(await input.seed.query('SELECT organization_id::text,role FROM user_management.organization_users WHERE user_id=$1 AND is_active=true ORDER BY organization_id',[person!.id])).rows
   assert.deepEqual(rows,[{organization_id:memberOrg,role:'member'},{organization_id:adminOrg,role:'admin'}].sort((a,b)=>a.organization_id.localeCompare(b.organization_id)),'SWITCHING_MUST_NOT_REWRITE_STORED_MEMBERSHIP_CAPACITIES')
  })
 }catch(error){active.status='FAIL';active.failureCode=personaFailureCode(error)}
 finally{
  if(ctx)try{await step('D05-own-memberships-sessions-and-original-state-preserved',async()=>{const closed=await ctx!.close();Object.assign(result.cleanup,closed);assert.equal(closed.retainedSyntheticActors,1)})}
  catch(error){result.cleanup.errors.push('OWNED_DUAL_CUSTOMER_FIXTURE_CLOSURE_FAILED');active.status='FAIL';active.failureCode=personaFailureCode(error)}
 }
 if(result.checks.every(row=>row.status==='PASS')&&result.cleanup.errors.length===0)result.status='PASS'
 assert.equal(result.status==='PASS',dualCustomerPassed(result),'COMPLETE_DUAL_CUSTOMER_RECEIPT_REQUIRED')
 return result
}
