/** Existing platform-owner setup and HTTP authority on one owned serving fixture.
 * Importing this module does nothing. The caller owns final source admission,
 * same-build provenance and the existing seedNextHttpSmoke invocation.
 */
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import type {Client} from 'pg'
import {assertOwnedLocalOrigin,login} from './authenticated-casework-load'
import type {seedNextHttpSmoke} from './next-http-smoke'
import {assertCurrentSourceCommitments,type V2Plan} from './source'
import {PLATFORM_ORGANIZATION_ID} from '../../lib/authority/platform-organization'
import {CANONICAL_ORGANIZATION_AUTHORITY} from '../../lib/auth/organization-authority'
import {UE_TEST_ORGS} from '../../tests/fixtures/test-orgs'
import {FIXTURE_MFA_SNAPSHOT_SQL,assertFixtureMfaPreserved,type FixtureMfaSnapshot} from './fixture-mfa-preservation'

export const PLATFORM_CONTEXT_CHECKS=[
 'P01-existing-fixture-and-unappointed-refusal',
 'P02-owner-organization-create-and-audit',
 'P03-fresh-parent-region-local-geometry',
 'P04-affiliated-directory-private-field-boundary',
 'P05-affiliation-denies-roster-analytics-and-selection',
 'P06-same-principal-canonical-context-and-rotation',
 'P07-restored-officer-has-no-owner-authority',
 'P08-original-fixture-preserved-and-own-sessions-closed',
] as const
type CheckId=(typeof PLATFORM_CONTEXT_CHECKS)[number]
type Status='UNEXECUTED'|'PASS'|'FAIL'
type Row=Record<string,unknown>
export interface PlatformContextServedResult{
 status:'PASS'|'FAIL'
 checks:Array<{id:CheckId;status:Status;failureCode?:string}>
 cleanup:{ownerRoleRestored:boolean;originalBusinessPreserved:boolean;originalIdentityAuthorityPreserved:boolean;ownSessionsClosed:boolean;newGraphRowsRetained:number;errors:string[]}
 limitations:string[]
}
export function platformContextServedPassed(result:PlatformContextServedResult){
 return result.status==='PASS'&&result.checks.length===PLATFORM_CONTEXT_CHECKS.length&&
  PLATFORM_CONTEXT_CHECKS.every(id=>result.checks.filter(check=>check.id===id&&check.status==='PASS').length===1)&&
  result.cleanup.ownerRoleRestored&&result.cleanup.originalBusinessPreserved&&result.cleanup.originalIdentityAuthorityPreserved&&
  result.cleanup.ownSessionsClosed&&result.cleanup.newGraphRowsRetained===3&&result.cleanup.errors.length===0
}
const UUID=/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i
const OWNER_DECISION_SHA256='246645b3df312c5cee5fc8810e8a2440f4d37d41273d8fd84eb9de74ba0878b9'
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex')
const record=(value:unknown):Row=>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value),'OBJECT_RECEIPT_REQUIRED');return value as Row}
const rowData=(value:unknown)=>record(record(value).data)
const array=(value:unknown)=>{assert.ok(Array.isArray(value),'ARRAY_RECEIPT_REQUIRED');return value as Row[]}
const failureCode=(error:unknown)=>{const code=(error as {code?:unknown}|null)?.code;return typeof code==='string'&&/^[A-Z0-9_]{1,64}$/.test(code)?code:'SOURCE_PROBE_ASSERTION_FAILED'}
const directoryKeys=['id','name','slug','organization_type','parent_id','hierarchy_level','hierarchy_path','status'] as const
/** An affiliation is a directory record, never a customer's private profile. */
export function assertPlatformContextDirectory(value:unknown,expectedId:string,extras:readonly string[]=[]){
 const row=record(value)
 assert.equal(row.id,expectedId,'EXACT_AFFILIATED_ORGANIZATION_REQUIRED')
 assert.ok(Object.keys(row).every(key=>[...directoryKeys,...extras].includes(key)),'AFFILIATION_EXPOSED_PRIVATE_FIELD')
 for(const key of directoryKeys)assert.ok(Object.hasOwn(row,key),'DIRECTORY_FIELD_MISSING')
 return row
}

export async function runPlatformContextServedAcceptance(input:{
 origin:string;seed:Client;fixture:Awaited<ReturnType<typeof seedNextHttpSmoke>>;operatorUrl:string;expectedPlanSha256:string
}):Promise<PlatformContextServedResult>{
 const result:PlatformContextServedResult={status:'FAIL',checks:PLATFORM_CONTEXT_CHECKS.map(id=>({id,status:'UNEXECUTED'})),
  cleanup:{ownerRoleRestored:false,originalBusinessPreserved:false,originalIdentityAuthorityPreserved:false,ownSessionsClosed:false,newGraphRowsRetained:0,errors:[]},
  limitations:[
   'Owned local same-build HTTP fixture only. Final source/installer/catalogue admission and build provenance are mandatory caller prerequisites.',
   'The exact existing smoke administrator receives only the owner-decision temporary platform executive setup, then is restored to its original officer membership. This is synthetic setup, not a public appointment workflow.',
   'Owner standing is not an accepted platform_staff mandate. No staff-issuance, independent real reviewer, customer-consent diagnostic or institutional adoption is claimed.',
   'Three fresh affiliation nodes use existing union/region/local types below the dedicated customer root. No historical parent is reassigned; the graph grants no clinical, case, roster or analytics authority.',
   'The same principal has customer-admin and platform-executive memberships. This is not proof of different offices at two independent customer institutions.',
   'Only normal auth activity, new owned sessions, append-only audit records and the three owned graph rows persist. Original business/identity authority and existing sessions are checked; new sessions are closed.',
   'No credentials, cookie jars, identifiers, response bodies, personal content or screenshots are serialized in this result. No external provider is called.',
  ]}
 const origin=assertOwnedLocalOrigin(input.origin),seed=input.seed,fixture=input.fixture
 const cookies=new Map<string,string>(),created:string[]=[]
 const coreOrgs=Object.values(UE_TEST_ORGS).map(row=>row.id)
 const knownOrgs=[...new Set([...fixture.organizations,PLATFORM_ORGANIZATION_ID,...coreOrgs])]
 const people=[fixture.actor,fixture.administrator]
 let active=result.checks[0],promoted=false,preflight=false,plan:V2Plan|undefined
 let businessBefore:Row[]=[],membershipsBefore:Row[]=[],usersBefore:Row[]=[],mfaBefore:FixtureMfaSnapshot[]=[],sessionsBefore:Row[]=[],auditsBefore:Row[]=[]
 const step=async(id:CheckId,work:()=>Promise<void>)=>{active=result.checks.find(check=>check.id===id)!;await work();active.status='PASS'}
 const request=async(cookie:string,pathname:string,method='GET',body?:unknown)=>{
  assert.ok(pathname.startsWith('/')&&!pathname.startsWith('//'),'OWNED_PATH_REQUIRED')
  const response=await fetch(origin+pathname,{method,redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000),headers:{origin,cookie,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})})
  assert.ok(response.url.startsWith(origin+'/'),'OWNED_RESPONSE_REQUIRED')
  const raw=await response.text();assert.ok(raw.length<1024*1024,'BOUNDED_RESPONSE_REQUIRED')
  return {status:response.status,body:raw?JSON.parse(raw) as unknown:null,headers:response.headers}
 }
 const session=async(cookie:string)=>{
  const token=cookie.split(';').map(pair=>pair.trim()).find(pair=>pair.startsWith('nzila_session='))?.slice('nzila_session='.length)
  assert.ok(token,'REAL_ISSUED_SESSION_REQUIRED')
  const rows=(await seed.query('SELECT session_id::text,user_id,organization_id::text,is_active FROM user_management.user_sessions WHERE session_token_hash=$1',[hash(token)])).rows
  assert.equal(rows.length,1,'EXACT_ISSUED_SESSION_REQUIRED');return rows[0] as {session_id:string;user_id:string;organization_id:string;is_active:boolean}
 }
 const switchTo=async(userId:string,organizationId:string)=>{
  const beforeCookie=cookies.get(userId);assert.ok(beforeCookie,'REAL_AUTHENTICATED_CONTEXT_REQUIRED')
  const previous=await session(beforeCookie)
  const selected=await request(beforeCookie,'/api/organizations/switch','POST',{organizationId})
  assert.equal(selected.status,200,'ACTUAL_CONTEXT_SWITCH_REQUIRED')
  const body=record(selected.body);assert.equal(body.success,true);assert.equal(body.organizationAuthority,CANONICAL_ORGANIZATION_AUTHORITY);assert.equal(body.activeOrganizationId,organizationId)
  assert.equal(record(body.organization).id,organizationId)
  const next=selected.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ')
  assert.ok(next.includes('nzila_session='),'REAL_ROTATED_SESSION_REQUIRED');cookies.set(userId,next)
  const current=await session(next);assert.equal(current.user_id,userId);assert.equal(current.organization_id,organizationId);assert.equal(current.is_active,true);assert.notEqual(current.session_id,previous.session_id)
  assert.equal((await seed.query('SELECT is_active FROM user_management.user_sessions WHERE session_id=$1',[previous.session_id])).rows[0].is_active,false,'OLD_CONTEXT_SESSION_MUST_END')
  const old=await request(beforeCookie,'/api/notifications/preferences');assert.equal(old.status,401,'ROTATED_COOKIE_MUST_NOT_REMAIN_AUTHORITY')
  for(const action of ['organization.select','organization.selected']){
   const proof=(await seed.query("SELECT content_hash,details FROM public.audit_logs WHERE organization_id=$1 AND user_id=$2 AND action=$3 AND resource_id=$1::text ORDER BY created_at DESC,id DESC LIMIT 1",[organizationId,userId,action])).rows[0]
   assert.ok(proof,'ACTUAL_SELECTION_RECORD_REQUIRED');assert.match(proof.content_hash,/^[0-9a-f]{64}$/i);assert.equal(proof.details.fromOrganizationId,previous.organization_id)
  }
  return next
 }
 const membershipSnapshot=async()=>(await seed.query('SELECT organization_user_id::text,md5(to_jsonb(m)::text) AS hash FROM user_management.organization_users m WHERE organization_id=ANY($1::uuid[]) ORDER BY organization_user_id',[knownOrgs])).rows
 const userSnapshot=async()=>(await seed.query("SELECT user_id,md5(jsonb_build_object('email',email,'password_hash',password_hash,'is_active',is_active,'is_system_admin',is_system_admin,'lifecycle_state',lifecycle_state,'lifecycle_reason',lifecycle_reason,'lifecycle_changed_at',lifecycle_changed_at,'lifecycle_changed_by',lifecycle_changed_by)::text) AS hash FROM user_management.users WHERE user_id=ANY($1::text[]) ORDER BY user_id",[people])).rows
 const mfaSnapshot=async()=>(await seed.query<FixtureMfaSnapshot>(FIXTURE_MFA_SNAPSHOT_SQL,[people])).rows
 const sessionSnapshot=async()=>(await seed.query('SELECT session_id::text,user_id,organization_id::text,is_active,expires_at FROM user_management.user_sessions WHERE user_id=ANY($1::text[]) ORDER BY session_id',[people])).rows
 const businessSnapshot=async()=>{
  assert.ok(plan,'CURRENT_SOURCE_TABLE_SCOPE_REQUIRED')
  const observed:Row[]=[]
  // Private identity tables have their own exact authority/session snapshots
  // below; this facet covers the source-declared public tenant business stores.
  for(const table of plan.tables.filter(table=>!table.name.includes('.')&&table.name!=='audit_logs'&&table.name!=='organizations'&&table.columns.some(column=>column.name==='organization_id'))){
   assert.match(table.name,/^[a-z_][a-z0-9_]*$/,'SOURCE_TABLE_IDENTIFIER_REQUIRED')
   const rows=await seed.query(`SELECT md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) AS hash FROM public."${table.name}" t WHERE organization_id::text=ANY($1::text[])`,[knownOrgs])
   observed.push({table:table.name,hash:rows.rows[0].hash})
  }
  const organizations=(await seed.query('SELECT id::text,md5(to_jsonb(o)::text) AS hash FROM public.organizations o WHERE id=ANY($1::uuid[]) ORDER BY id',[knownOrgs])).rows
  observed.push(...organizations.map(row=>({table:'organizations',...row})));return observed
 }
 const auditSnapshot=async()=>(await seed.query('SELECT id::text,md5(to_jsonb(a)::text) AS hash FROM public.audit_logs a WHERE organization_id=ANY($1::uuid[]) ORDER BY id',[knownOrgs])).rows
 const refusedCreate=async(cookie:string,reason:string)=>{
  const slug=`ue-owned-context-denied-${randomUUID()}`,before=(await seed.query('SELECT count(*)::int AS n FROM public.organizations')).rows
  const response=await request(cookie,'/api/organizations','POST',{name:'Synthetic refused context node',slug,type:'local',parentId:fixture.organizations[0]})
  assert.equal(response.status,403,'UNAPPOINTED_PLATFORM_AUTHORITY_MUST_FAIL')
  assert.equal((await seed.query('SELECT id FROM public.organizations WHERE slug=$1',[slug])).rowCount,0,'REFUSED_NODE_MUST_NOT_EXIST')
  assert.deepEqual((await seed.query('SELECT count(*)::int AS n FROM public.organizations')).rows,before,'REFUSED_CREATE_MUST_NOT_WRITE')
  const actor=await session(cookie)
  const audit=(await seed.query("SELECT content_hash FROM public.audit_logs WHERE organization_id=$1 AND user_id=$2 AND action='platform.organization.manage.denied' AND resource_type='platform_authority' AND details->>'reason'=$3 ORDER BY created_at DESC,id DESC LIMIT 1",[actor.organization_id,fixture.administrator,reason])).rows[0]
  assert.ok(audit,'ACTUAL_PLATFORM_REFUSAL_RECORD_REQUIRED');assert.match(audit.content_hash,/^[0-9a-f]{64}$/i)
 }
 try{
  await step('P01-existing-fixture-and-unappointed-refusal',async()=>{
   assert.equal(process.env.UE_CANONICAL_BOOTSTRAP_V2,'1');assert.equal(process.env.QA_TEST_ENV,'true')
   const operator=new URL(input.operatorUrl);assert.equal(operator.protocol,'postgresql:');assert.equal(operator.hostname,'127.0.0.1');assert.equal(operator.username,'uev2admin');assert.equal(operator.pathname,'/ue_runtime');assert.ok(Number(operator.port)>1024)
   assert.match(input.expectedPlanSha256,/^[0-9a-f]{64}$/i)
   const bytes=readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url))
   assert.equal(hash(bytes),input.expectedPlanSha256,'FINAL_CURRENT_PLAN_REQUIRED');plan=JSON.parse(bytes.toString('utf8')) as V2Plan;assertCurrentSourceCommitments(plan)
   assert.equal(hash(readFileSync(new URL('../../../../docs/union-eyes/convergence/decisions/platform-staff-mandate-decision-record.md',import.meta.url))),OWNER_DECISION_SHA256,'EXACT_OWNER_SETUP_DECISION_REQUIRED')
   for(const key of ['RESEND_API_KEY','OPENAI_API_KEY','AZURE_OPENAI_API_KEY','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'])assert.ok(!process.env[key],'EXTERNAL_CREDENTIAL_OR_PROXY_MUST_BE_ABSENT')
   assert.match(fixture.administrator,/^ue-v2-http-admin-[0-9a-f-]{36}$/);assert.match(fixture.actor,/^ue-v2-http-[0-9a-f-]{36}$/)
   assert.equal(fixture.organizations.length,3);assert.equal(new Set(fixture.organizations).size,3);for(const id of fixture.organizations)assert.match(id,UUID)
   assert.ok(fixture.organizations.every(id=>!coreOrgs.some(core=>core===id)),'DEDICATED_SMOKE_GRAPH_MUST_BE_SEPARATE_FROM_CORE_FIXTURES')
   const topology=(await seed.query('SELECT current_database() AS database,current_user AS principal')).rows[0];assert.deepEqual(topology,{database:'ue_runtime',principal:'uev2admin'})
   const owner=(await seed.query("SELECT u.user_id,u.email,u.is_active,u.lifecycle_state,u.is_system_admin,m.role,m.is_active AS membership_active FROM user_management.users u JOIN user_management.organization_users m ON m.user_id=u.user_id WHERE u.user_id=$1 AND m.organization_id=$2",[fixture.administrator,PLATFORM_ORGANIZATION_ID])).rows
   assert.deepEqual(owner,[{user_id:fixture.administrator,email:`${fixture.administrator}@example.invalid`,is_active:true,lifecycle_state:'active',is_system_admin:true,role:'officer',membership_active:true}],'ONLY_EXISTING_UNAPPOINTED_SMOKE_ADMINISTRATOR_REQUIRED')
   assert.deepEqual((await seed.query('SELECT user_id,role FROM user_management.organization_users WHERE organization_id=$1 ORDER BY user_id',[PLATFORM_ORGANIZATION_ID])).rows,[{user_id:fixture.administrator,role:'officer'}],'PRIOR_PLATFORM_ACTORS_MUST_NOT_BE_REASSIGNED')
   assert.equal((await seed.query("SELECT count(*)::int AS n FROM public.audit_logs WHERE user_id=$1 AND action='platform.organization.manage.authorized'",[fixture.administrator])).rows[0].n,0,'FRESH_OWNED_PLATFORM_EXERCISE_NAMESPACE_REQUIRED')
   assert.deepEqual((await seed.query('SELECT organization_id::text,role FROM user_management.organization_users WHERE user_id=$1 AND is_active=true ORDER BY organization_id',[fixture.administrator])).rows,[{organization_id:PLATFORM_ORGANIZATION_ID,role:'officer'},{organization_id:fixture.organizations[0],role:'admin'}].sort((a,b)=>a.organization_id.localeCompare(b.organization_id)))
   const health=await fetch(origin+'/api/health',{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)});assert.equal(health.status,200);const body=record(await health.json());assert.equal(body.ok,true);for(const name of ['database','auth','catalogAuthority'])assert.equal(record(record(body.checks)[name]).status,'ok')
   membershipsBefore=await membershipSnapshot();usersBefore=await userSnapshot();mfaBefore=await mfaSnapshot();sessionsBefore=await sessionSnapshot();businessBefore=await businessSnapshot();auditsBefore=await auditSnapshot();preflight=true
   cookies.set(fixture.administrator,await login(origin,{id:fixture.administrator,email:`${fixture.administrator}@example.invalid`},fixture.password,fixture.mfaSecret,fixture.organizations[0]))
   await switchTo(fixture.administrator,PLATFORM_ORGANIZATION_ID)
   await refusedCreate(cookies.get(fixture.administrator)!,'no_live_scoped_platform_staff_mandate')
   // Exact one-time owner setup already declared and exercised by next-http-smoke.
   // Autocommit is required: no uncommitted role is treated as HTTP authority.
   const transition=await seed.query("UPDATE user_management.organization_users SET role='executive' WHERE user_id=$1 AND organization_id=$2 AND role='officer' AND is_active=true RETURNING organization_user_id",[fixture.administrator,PLATFORM_ORGANIZATION_ID])
   assert.equal(transition.rowCount,1,'EXACT_OWNED_OWNER_SETUP_REQUIRED');promoted=true
  })
  await step('P02-owner-organization-create-and-audit',async()=>{
   let parent:string=fixture.organizations[0]
   for(const type of ['union','region','local']){
    const slug=`ue-owned-context-${type}-${randomUUID()}`
    const response=await request(cookies.get(fixture.administrator)!,'/api/organizations','POST',{name:`Synthetic owned ${type} context`,slug,type,parentId:parent})
    assert.equal(response.status,201,'ACTUAL_OWNER_ORGANIZATION_CREATE_REQUIRED')
    const id=rowData(response.body).id;assert.equal(typeof id,'string');assert.match(id as string,UUID);created.push(id as string)
    const stored=(await seed.query("SELECT o.id::text,o.parent_id::text,o.organization_type,a.user_id,a.content_hash FROM public.organizations o JOIN public.audit_logs a ON a.organization_id=o.id AND a.resource_id=o.id::text AND a.resource_type='organizations' AND a.action='organization.create' AND a.xmin=o.xmin WHERE o.id=$1",[id])).rows
    assert.equal(stored.length,1,'ACTUAL_ORGANIZATION_AND_SAME_TRANSACTION_AUDIT_REQUIRED');assert.equal(stored[0].parent_id,parent);assert.equal(stored[0].organization_type,type);assert.equal(stored[0].user_id,fixture.administrator);assert.match(stored[0].content_hash,/^[0-9a-f]{64}$/i)
    parent=id as string
   }
   const exercise=(await seed.query("SELECT count(*)::int AS n FROM public.audit_logs WHERE organization_id=$1 AND user_id=$2 AND action='platform.organization.manage.authorized' AND resource_type='platform_authority' AND details->>'basis'='platform_executive'",[PLATFORM_ORGANIZATION_ID,fixture.administrator])).rows[0]
   assert.equal(exercise.n,3,'EACH_OWNER_EXERCISE_MUST_BE_RECORDED')
  })
  await step('P03-fresh-parent-region-local-geometry',async()=>{
   const root=(await seed.query('SELECT hierarchy_path,hierarchy_level FROM public.organizations WHERE id=$1',[fixture.organizations[0]])).rows[0]
   let expectedPath=[...(root.hierarchy_path as string[]),fixture.organizations[0]],level=Number(root.hierarchy_level)+1
   let parent:string=fixture.organizations[0]
   for(const [index,id] of created.entries()){
    const row=(await seed.query('SELECT id::text,parent_id::text,hierarchy_path,hierarchy_level,organization_type,status FROM public.organizations WHERE id=$1',[id])).rows[0]
    assert.deepEqual(row,{id,parent_id:parent,hierarchy_path:expectedPath,hierarchy_level:level,organization_type:['union','region','local'][index],status:'active'})
    expectedPath=[...expectedPath,id];parent=id;level++
   }
   assert.equal((await seed.query('SELECT count(*)::int AS n FROM user_management.organization_users WHERE organization_id=ANY($1::uuid[])',[created])).rows[0].n,0,'CREATING_GRAPH_MUST_NOT_APPOINT_CUSTOMER_MEMBERS')
  })
  await step('P04-affiliated-directory-private-field-boundary',async()=>{
   await switchTo(fixture.administrator,fixture.organizations[0])
   const list=await request(cookies.get(fixture.administrator)!,'/api/organizations?include_stats=true');assert.equal(list.status,200)
   const rows=array(record(list.body).data)
   for(const id of created){
    assertPlatformContextDirectory(rows.find(row=>row.id===id),id,['parentName','childCount'])
    const response=await request(cookies.get(fixture.administrator)!,`/api/organizations/${id}`);assert.equal(response.status,200);assertPlatformContextDirectory(rowData(response.body),id,['childCount'])
   }
   for(const [index,id] of created.entries()){
    const response=await request(cookies.get(fixture.administrator)!,`/api/organizations/${id}/children`);assert.equal(response.status,200)
    const children=array(record(response.body).data);assert.equal(children.length,index===2?0:1)
    if(index<2)assertPlatformContextDirectory(children[0],created[index+1],['type'])
   }
  })
  await step('P05-affiliation-denies-roster-analytics-and-selection',async()=>{
   const current=cookies.get(fixture.administrator)!,before=(await seed.query('SELECT id::text,md5(to_jsonb(o)::text) AS hash FROM public.organizations o WHERE id=ANY($1::uuid[]) ORDER BY id',[created])).rows
   for(const id of created){
    assert.equal((await request(current,`/api/organizations/${id}/members`)).status,403,'AFFILIATION_MUST_NOT_EXPOSE_ROSTER')
    assert.equal((await request(current,`/api/organizations/${id}/analytics`)).status,404,'AFFILIATION_MUST_NOT_EXPOSE_ANALYTICS')
    const selected=await request(current,'/api/organizations/switch','POST',{organizationId:id});assert.equal(selected.status,403,'OWNER_TITLE_MUST_NOT_SUPPLY_MEMBERSHIP')
    assert.equal(selected.headers.getSetCookie().length,0,'REFUSED_SELECTION_MUST_NOT_REBIND_SESSION')
    assert.equal((await session(current)).organization_id,fixture.organizations[0])
   }
   assert.deepEqual((await seed.query('SELECT id::text,md5(to_jsonb(o)::text) AS hash FROM public.organizations o WHERE id=ANY($1::uuid[]) ORDER BY id',[created])).rows,before,'REFUSED_CONTEXT_MUST_NOT_ALTER_GRAPH')
  })
  await step('P06-same-principal-canonical-context-and-rotation',async()=>{
   const customer=cookies.get(fixture.administrator)!,choices=await request(customer,'/api/users/me/organizations');assert.equal(choices.status,200)
   const memberships=array(record(choices.body).memberships);assert.deepEqual(memberships.map(row=>row.organizationId).sort(),[fixture.organizations[0],PLATFORM_ORGANIZATION_ID].sort())
   assert.equal(record(choices.body).activeOrganizationId,fixture.organizations[0])
   const own=await request(customer,'/api/organizations/current');assert.equal(own.status,200);assert.equal(rowData(own.body).id,fixture.organizations[0])
   const source=(await seed.query('SELECT organization_id::text,role FROM user_management.organization_users WHERE user_id=$1 AND is_active=true ORDER BY organization_id',[fixture.administrator])).rows
   assert.deepEqual(source,[{organization_id:PLATFORM_ORGANIZATION_ID,role:'executive'},{organization_id:fixture.organizations[0],role:'admin'}].sort((a,b)=>a.organization_id.localeCompare(b.organization_id)))
   const platform=await switchTo(fixture.administrator,PLATFORM_ORGANIZATION_ID)
   const current=await request(platform,'/api/organizations/current');assert.equal(current.status,200);assert.equal(rowData(current.body).id,PLATFORM_ORGANIZATION_ID)
   // An unrelated existing member has no affiliation even while the owner does.
   cookies.set(fixture.actor,await login(origin,{id:fixture.actor,email:`${fixture.actor}@example.invalid`},fixture.password,fixture.mfaSecret,fixture.organizations[1]))
   for(const id of created)assert.equal((await request(cookies.get(fixture.actor)!,`/api/organizations/${id}`)).status,404)
  })
 }catch(error){active.status='FAIL';active.failureCode=failureCode(error)}
 finally{
  if(promoted){
   try{
    const restored=await seed.query("UPDATE user_management.organization_users SET role='officer' WHERE user_id=$1 AND organization_id=$2 AND role='executive' AND is_active=true RETURNING organization_user_id",[fixture.administrator,PLATFORM_ORGANIZATION_ID])
    assert.equal(restored.rowCount,1,'EXACT_OWNER_ROLE_RESTORATION_REQUIRED');result.cleanup.ownerRoleRestored=true
    await step('P07-restored-officer-has-no-owner-authority',async()=>{
     await switchTo(fixture.administrator,PLATFORM_ORGANIZATION_ID)
     await refusedCreate(cookies.get(fixture.administrator)!,'no_live_scoped_platform_staff_mandate')
    })
   }catch(error){result.cleanup.errors.push('OWNER_RESTORATION_OR_REMOVAL_PROOF_FAILED');active.status='FAIL';active.failureCode=failureCode(error)}
  }
  if(preflight){
   try{
    await step('P08-original-fixture-preserved-and-own-sessions-closed',async()=>{
     for(const cookie of cookies.values()){const ended=await request(cookie,'/api/auth/logout','POST');assert.equal(ended.status,200);assert.equal(record(ended.body).success,true)}
     const afterSessions=await sessionSnapshot()
     for(const old of sessionsBefore)assert.deepEqual(afterSessions.find(row=>row.session_id===old.session_id),old,'PREEXISTING_SESSION_AUTHORITY_CHANGED')
     const own=afterSessions.filter(row=>!sessionsBefore.some(old=>old.session_id===row.session_id));assert.ok(own.length>0);assert.ok(own.every(row=>row.is_active===false),'NEW_OWNED_SESSION_MUST_BE_CLOSED');result.cleanup.ownSessionsClosed=true
     assert.deepEqual(await membershipSnapshot(),membershipsBefore,'PREEXISTING_MEMBERSHIP_AUTHORITY_CHANGED')
     assert.deepEqual(await userSnapshot(),usersBefore,'PREEXISTING_IDENTITY_AUTHORITY_CHANGED')
     assertFixtureMfaPreserved(mfaBefore,await mfaSnapshot(),new Set(cookies.keys()));result.cleanup.originalIdentityAuthorityPreserved=true
     assert.deepEqual(await businessSnapshot(),businessBefore,'PREEXISTING_TENANT_BUSINESS_STATE_CHANGED')
     const audits=await auditSnapshot();for(const old of auditsBefore)assert.deepEqual(audits.find(row=>row.id===old.id),old,'PREEXISTING_IMMUTABLE_AUDIT_CHANGED')
     result.cleanup.originalBusinessPreserved=true
     result.cleanup.newGraphRowsRetained=(await seed.query('SELECT count(*)::int AS n FROM public.organizations WHERE id=ANY($1::uuid[])',[created])).rows[0].n
     assert.equal(result.cleanup.newGraphRowsRetained,created.length,'OWNED_GRAPH_MUST_BE_RETAINED_NO_DELETION')
    })
   }catch(error){result.cleanup.errors.push('OWNED_SESSION_OR_PRESERVATION_PROOF_FAILED');active.status='FAIL';active.failureCode=failureCode(error)}
  }
 }
 if(result.checks.every(check=>check.status==='PASS')&&result.cleanup.errors.length===0)result.status='PASS'
 assert.equal(result.status==='PASS',platformContextServedPassed(result),'COMPLETE_CONTEXT_RECEIPT_REQUIRED')
 return result
}
