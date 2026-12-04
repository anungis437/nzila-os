/** Trusted owned-fixture plumbing for the late persona probes. This creates no
 * application authority model and exposes no route or command-line entrypoint.
 */
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import pg from 'pg'
import type {Client} from 'pg'
import {withBearerOrgBinding} from '../../../../packages/platform-auth/src/org-binding'
import {seedDeclaredCanonicalActor} from '../../db/__tests__/native-declared-actor'
import {assertOwnedLocalOrigin,login,runOwnedRuntimeAuthorityTransaction} from './authenticated-casework-load'
import type {seedNextHttpSmoke} from './next-http-smoke'
import {assertCurrentSourceCommitments,type V2Plan} from './source'
import type {SqlExecutor} from '../../lib/authority/store/executor'
import {UE_TEST_ORGS} from '../../tests/fixtures/test-orgs'
import {PLATFORM_ORGANIZATION_ID} from '../../lib/authority/platform-organization'
import {FIXTURE_MFA_SNAPSHOT_SQL,assertFixtureMfaPreserved,type FixtureMfaSnapshot} from './fixture-mfa-preservation'
import {runOwnedFixtureCleanup,type OwnedFixtureCleanupAction} from './owned-fixture-cleanup'

export type PersonaRow=Record<string,unknown>
export interface OwnedPersonaInput{
 origin:string;seed:Client;fixture:Awaited<ReturnType<typeof seedNextHttpSmoke>>
 operatorUrl:string;runtimeUrl:string;authUrl:string;expectedPlanSha256:string
}
export interface OwnedPersonaActor{id:string;email:string}
export const personaRecord=(value:unknown):PersonaRow=>{assert.ok(value!==null&&typeof value==='object'&&!Array.isArray(value),'ACTUAL_OBJECT_RECEIPT_REQUIRED');return value as PersonaRow}
export const personaData=(value:unknown)=>personaRecord(personaRecord(value).data)
export const personaFailureCode=(error:unknown)=>{const code=(error as {code?:unknown}|null)?.code;return typeof code==='string'&&/^[A-Z0-9_]{1,64}$/.test(code)?code:'PERSONA_PROBE_ASSERTION_FAILED'}
const hash=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex')

export async function openOwnedPersonaFixture(input:OwnedPersonaInput){
 const origin=assertOwnedLocalOrigin(input.origin),seed=input.seed,f=input.fixture
 assert.equal(process.env.UE_CANONICAL_BOOTSTRAP_V2,'1');assert.equal(process.env.QA_TEST_ENV,'true')
 const operator=new URL(input.operatorUrl),runtime=new URL(input.runtimeUrl),auth=new URL(input.authUrl)
 for(const url of [operator,runtime,auth]){assert.equal(url.protocol,'postgresql:');assert.equal(url.hostname,'127.0.0.1');assert.equal(url.pathname,'/ue_runtime');assert.ok(Number(url.port)>1024)}
 assert.equal(operator.username,'uev2admin');assert.equal(runtime.username,'ue_runtime_web');assert.equal(auth.username,'ue_runtime_auth')
 assert.equal(operator.port,runtime.port);assert.equal(auth.port,runtime.port)
 assert.equal(process.env.AUTH_DATABASE_URL,input.authUrl,'ACTUAL_AUTH_TRANSPORT_SOURCE_REQUIRED')
 assert.equal(process.env.DATABASE_URL,input.runtimeUrl,'ACTUAL_RESTRICTED_RUNTIME_SOURCE_REQUIRED')
 for(const key of ['AUTH_SYSTEM_DATABASE_URL','SYSTEM_DATABASE_URL']){
  const value=process.env[key];assert.ok(value,'ACTUAL_OWNED_SERVER_DATABASE_TRANSPORT_REQUIRED')
  const url=new URL(value);assert.equal(url.protocol,'postgresql:');assert.equal(url.hostname,operator.hostname);assert.equal(url.port,operator.port);assert.equal(url.pathname,operator.pathname)
 }
 assert.deepEqual((await seed.query('SELECT current_database() AS database,current_user AS principal')).rows,[{database:'ue_runtime',principal:'uev2admin'}])
 assert.match(input.expectedPlanSha256,/^[0-9a-f]{64}$/i)
 const bytes=readFileSync(new URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url))
 assert.equal(hash(bytes),input.expectedPlanSha256,'EXACT_FINAL_CURRENT_SOURCE_PLAN_REQUIRED')
 const plan=JSON.parse(bytes.toString('utf8')) as V2Plan;assertCurrentSourceCommitments(plan)
 for(const key of ['RESEND_API_KEY','OPENAI_API_KEY','AZURE_OPENAI_API_KEY','HTTP_PROXY','HTTPS_PROXY','ALL_PROXY','http_proxy','https_proxy','all_proxy'])assert.ok(!process.env[key],'EXTERNAL_CREDENTIAL_OR_PROXY_MUST_BE_ABSENT')
 assert.match(f.administrator,/^ue-v2-http-admin-[0-9a-f-]{36}$/);assert.match(f.actor,/^ue-v2-http-[0-9a-f-]{36}$/)
 const core=Object.values(UE_TEST_ORGS).map(org=>org.id)
 assert.equal(f.organizations.length,3);assert.ok(f.organizations.every(id=>!core.some(other=>other===id)))
 const health=await fetch(origin+'/api/health',{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000)})
 assert.equal(health.status,200,'ACTUAL_ADMITTED_SAME_BUILD_APPLICATION_REQUIRED')
 const healthy=personaRecord(await health.json());assert.equal(healthy.ok,true)
 for(const name of ['database','auth','catalogAuthority'])assert.equal(personaRecord(personaRecord(healthy.checks)[name]).status,'ok')
 const graph=(await seed.query("SELECT o.id::text,o.parent_id::text,o.organization_type,o.hierarchy_path,o.hierarchy_level FROM public.organizations o JOIN public.audit_logs a ON a.resource_id=o.id::text AND a.organization_id=o.id AND a.resource_type='organizations' AND a.action='organization.create' AND a.xmin=o.xmin AND a.user_id=$2 WHERE o.slug LIKE 'ue-owned-context-%' AND $1::text=ANY(o.hierarchy_path::text[]) ORDER BY o.hierarchy_level,o.id",[f.organizations[0],f.administrator])).rows as Array<{id:string;parent_id:string;organization_type:string;hierarchy_path:string[];hierarchy_level:number}>
 assert.equal(graph.length,3,'SAME_EARLY_OWNED_GRAPH_REQUIRED')
 for(const [index,row] of graph.entries()){assert.equal(row.organization_type,['union','region','local'][index]);assert.equal(row.parent_id,index===0?f.organizations[0]:graph[index-1].id);assert.ok(!core.some(id=>id===row.id))}
 const scopes=[...new Set([...core,...f.organizations,PLATFORM_ORGANIZATION_ID,...graph.map(row=>row.id)])]
 const cookies=new Map<string,string>(),loggedIn=new Set<string>(),actors=new Map<string,OwnedPersonaActor>()
 const newActors=new Set<string>(),newMemberships:Array<{userId:string;organizationId:string;role:string}>=[]
 const mfaBefore:FixtureMfaSnapshot[]=[]
 let ownerPromoted=false
 const request=async(cookie:string,pathname:string,method='GET',body?:unknown)=>{
  assert.ok(pathname.startsWith('/')&&!pathname.startsWith('//'),'OWNED_HTTP_PATH_REQUIRED')
  const response=await fetch(origin+pathname,{method,redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(30000),headers:{origin,cookie,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})})
  assert.ok(response.url.startsWith(origin+'/'),'OWNED_HTTP_RESPONSE_REQUIRED')
  const text=await response.text();assert.ok(text.length<1024*1024,'BOUNDED_HTTP_RECEIPT_REQUIRED')
  return {status:response.status,body:text?JSON.parse(text) as unknown:null,headers:response.headers}
 }
 const bearer=(id:string)=>{
  const cookie=cookies.get(id);assert.ok(cookie,'ACTUAL_PASSWORD_MFA_CONTEXT_REQUIRED')
  const raw=cookie.split(';').map(pair=>pair.trim()).find(pair=>pair.startsWith('nzila_session='))?.slice('nzila_session='.length)
  assert.ok(raw,'ACTUAL_SERVER_ISSUED_BEARER_REQUIRED');return decodeURIComponent(raw)
 }
 const session=async(id:string)=>(await seed.query('SELECT session_id::text,user_id,organization_id::text,is_active FROM user_management.user_sessions WHERE session_token_hash=$1',[hash(bearer(id))])).rows
 const mfa=async(ids:readonly string[])=>(await seed.query<FixtureMfaSnapshot>(FIXTURE_MFA_SNAPSHOT_SQL,[ids])).rows
 const captureMfa=async(id:string)=>{if(!mfaBefore.some(row=>row.user_id===id)){const rows=await mfa([id]);assert.equal(rows.length,1,'EXACT_MFA_ENROLLMENT_REQUIRED');mfaBefore.push(rows[0])}}
 const signIn=async(person:OwnedPersonaActor,organizationId:string,password=f.password,secret=f.mfaSecret)=>{
  assert.ok(!cookies.has(person.id),'ONE_OWNED_LOGIN_PER_ACTOR_REQUIRED');actors.set(person.id,person);await captureMfa(person.id)
  cookies.set(person.id,await login(origin,person,password,secret,organizationId));loggedIn.add(person.id)
  const rows=await session(person.id);assert.equal(rows.length,1);assert.equal(rows[0].user_id,person.id);assert.equal(rows[0].organization_id,organizationId);assert.equal(rows[0].is_active,true)
 }
 const switchTo=async(id:string,organizationId:string)=>{
  const previous=cookies.get(id);assert.ok(previous)
  const old=(await session(id))[0];assert.ok(old?.is_active)
  const response=await request(previous,'/api/organizations/switch','POST',{organizationId})
  assert.equal(response.status,200,'ACTUAL_MEMBERSHIP_CONTEXT_SWITCH_REQUIRED');const body=personaRecord(response.body);assert.equal(body.success,true);assert.equal(body.activeOrganizationId,organizationId)
  const next=response.headers.getSetCookie().map(row=>row.split(';')[0]).join('; ');assert.ok(next.includes('nzila_session='));cookies.set(id,next)
  const current=(await session(id))[0];assert.equal(current.user_id,id);assert.equal(current.organization_id,organizationId);assert.equal(current.is_active,true);assert.notEqual(current.session_id,old.session_id)
  assert.equal((await seed.query('SELECT is_active FROM user_management.user_sessions WHERE session_id=$1',[old.session_id])).rows[0].is_active,false)
  return response
 }
 const as=async<T>(id:string,organizationId:string,operation:(executor:SqlExecutor)=>Promise<T>)=>{
  assert.ok(actors.has(id),'DECLARED_AND_ACTUALLY_LOGGED_IN_ACTOR_REQUIRED')
  return withBearerOrgBinding(bearer(id),{organizationId,expectedActorUserId:id},async binding=>{
   const client=new pg.Client({connectionString:input.runtimeUrl});await client.connect()
   try{return await runOwnedRuntimeAuthorityTransaction(client,{organizationId:binding.organizationId,userId:binding.userId,sessionToken:binding.sessionToken},operation)}finally{await client.end()}
  })
 }
 const sessionBaseline=(await seed.query('SELECT session_id::text,user_id,organization_id::text,is_active,expires_at FROM user_management.user_sessions ORDER BY session_id')).rows
 const membershipBaseline=(await seed.query('SELECT organization_user_id::text,md5(to_jsonb(m)::text) AS hash FROM user_management.organization_users m WHERE organization_id=ANY($1::uuid[]) ORDER BY organization_user_id',[scopes])).rows
 const userBaseline=(await seed.query("SELECT u.user_id,md5((to_jsonb(u)-'last_login_at'-'last_login_ip'-'updated_at')::text) AS hash,md5(to_jsonb(u)::text) AS full_hash FROM user_management.users u ORDER BY u.user_id")).rows
 const publicSnapshot=async()=>{
  const rows:PersonaRow[]=[]
  for(const table of plan.tables.filter(table=>!table.name.includes('.')&&table.columns.some(column=>column.name==='organization_id'))){
   assert.match(table.name,/^[a-z_][a-z0-9_]*$/)
   const result=(await seed.query(`SELECT md5(to_jsonb(t)::text) AS hash,count(*)::int AS count FROM public."${table.name}" t WHERE organization_id::text=ANY($1::text[]) GROUP BY 1 ORDER BY 1`,[scopes])).rows
   rows.push(...result.map(row=>({table:table.name,...row})))
  }
  const organizations=(await seed.query('SELECT id::text AS hash,md5(to_jsonb(o)::text) AS fingerprint FROM public.organizations o WHERE id=ANY($1::uuid[]) ORDER BY id',[scopes])).rows
  rows.push(...organizations.map(row=>({table:'organizations',...row,count:1})));return rows
 }
 const publicBaseline=await publicSnapshot()
 const declare=async(role:'executive'|'member'|'admin',organizationId:string)=>{
  const id=`ue-owned-persona-${randomUUID()}`
  assert.equal((await seed.query('SELECT user_id FROM user_management.users WHERE user_id=$1',[id])).rowCount,0,'FRESH_DECLARED_ACTOR_REQUIRED')
  await seedDeclaredCanonicalActor(seed,id,organizationId,role,{systemAdmin:false})
  newActors.add(id);newMemberships.push({userId:id,organizationId,role})
  const password=await seed.query('UPDATE user_management.users SET password_hash=(SELECT password_hash FROM user_management.users WHERE user_id=$2) WHERE user_id=$1 AND password_hash IS NULL RETURNING user_id,email,is_system_admin',[id,f.administrator])
  assert.equal(password.rowCount,1);assert.equal(password.rows[0].is_system_admin,false,'SYNTHETIC_OFFICE_IS_NOT_PLATFORM_IDENTITY_ELIGIBILITY')
  const enrollment=await seed.query('INSERT INTO user_management.mfa_totp(user_id,secret_encrypted,enabled_at) SELECT $1,secret_encrypted,enabled_at FROM user_management.mfa_totp WHERE user_id=$2 AND enabled_at IS NOT NULL AND disabled_at IS NULL RETURNING user_id',[id,f.administrator])
  assert.equal(enrollment.rowCount,1,'EXISTING_CONTROLLED_FIXTURE_MFA_SOURCE_REQUIRED')
  const person={id,email:String(password.rows[0].email)};actors.set(id,person);return person
 }
 const addMembership=async(person:OwnedPersonaActor,organizationId:string,role:'member'|'admin')=>{
  assert.ok(newActors.has(person.id),'ONLY_NEW_OWNED_ACTOR_MAY_RECEIVE_FIXTURE_MEMBERSHIP')
  assert.equal((await seed.query('SELECT organization_user_id FROM user_management.organization_users WHERE user_id=$1 AND organization_id=$2',[person.id,organizationId])).rowCount,0)
  await seedDeclaredCanonicalActor(seed,person.id,organizationId,role,{systemAdmin:false});newMemberships.push({userId:person.id,organizationId,role})
 }
 const setOwner=async(executive:boolean)=>{
  if(executive){
   assert.equal(ownerPromoted,false)
   assert.equal(hash(readFileSync(new URL('../../../../docs/union-eyes/convergence/decisions/platform-staff-mandate-decision-record.md',import.meta.url))),'246645b3df312c5cee5fc8810e8a2440f4d37d41273d8fd84eb9de74ba0878b9')
  }
  const from=executive?'officer':'executive',to=executive?'executive':'officer'
  const changed=await seed.query('UPDATE user_management.organization_users SET role=$3 WHERE user_id=$1 AND organization_id=$2 AND role=$4 AND is_active=true RETURNING organization_user_id',[f.administrator,PLATFORM_ORGANIZATION_ID,to,from]);assert.equal(changed.rowCount,1,'EXACT_OWNED_OWNER_SETUP_OR_RESTORATION_REQUIRED');ownerPromoted=executive
 }
 const close=async()=>{
  const actions:OwnedFixtureCleanupAction[]=[{id:'owner-role-restoration',run:async()=>{if(ownerPromoted)await setOwner(false)}}]
  for(const [id,cookie] of cookies)actions.push({id:`session-logout:${id}`,run:async()=>{
   const response=await request(cookie,'/api/auth/logout','POST');assert.equal(response.status,200);assert.equal(personaRecord(response.body).success,true)
  }})
  // Close only newly declared fixture office memberships; retain the rows. This
  // is fixture teardown, not an application offboarding/onboarding claim.
  for(const own of newMemberships)actions.push({id:`office-closure:${own.userId}:${own.organizationId}`,run:async()=>{
   const changed=await seed.query('UPDATE user_management.organization_users SET is_active=false WHERE user_id=$1 AND organization_id=$2 AND role=$3 AND is_active=true RETURNING organization_user_id',[own.userId,own.organizationId,own.role]);assert.equal(changed.rowCount,1,'OWNED_FIXTURE_OFFICE_MUST_CLOSE')
  }})
  actions.push({id:'owner-role-readback',run:async()=>{
   assert.equal(ownerPromoted,false,'OWNED_OWNER_ROLE_MUST_BE_RESTORED')
   const rows=(await seed.query('SELECT role,is_active FROM user_management.organization_users WHERE user_id=$1 AND organization_id=$2',[f.administrator,PLATFORM_ORGANIZATION_ID])).rows
   assert.deepEqual(rows,[{role:'officer',is_active:true}],'EXACT_OWNED_OWNER_RESTORATION_READBACK_REQUIRED')
  }},{id:'own-office-readback',run:async()=>{
   const ownMemberships=(await seed.query('SELECT user_id,organization_id::text,role,is_active FROM user_management.organization_users WHERE user_id=ANY($1::text[]) ORDER BY user_id,organization_id',[[...newActors]])).rows
   assert.deepEqual(ownMemberships,newMemberships.map(own=>({user_id:own.userId,organization_id:own.organizationId,role:own.role,is_active:false})).sort((a,b)=>a.user_id.localeCompare(b.user_id)||a.organization_id.localeCompare(b.organization_id)),'EXACT_NEW_FIXTURE_MEMBERSHIPS_MUST_BE_INACTIVE')
  }},{id:'original-membership-preservation',run:async()=>{
   const memberships=(await seed.query('SELECT organization_user_id::text,user_id,is_active,md5(to_jsonb(m)::text) AS hash FROM user_management.organization_users m WHERE organization_id=ANY($1::uuid[]) ORDER BY organization_user_id',[scopes])).rows
   for(const old of membershipBaseline)assert.equal(memberships.find(row=>row.organization_user_id===old.organization_user_id)?.hash,old.hash,'PREEXISTING_MEMBERSHIP_AUTHORITY_CHANGED')
  }},{id:'original-identity-preservation',run:async()=>{
   const users=(await seed.query("SELECT u.user_id,md5((to_jsonb(u)-'last_login_at'-'last_login_ip'-'updated_at')::text) AS hash,md5(to_jsonb(u)::text) AS full_hash FROM user_management.users u ORDER BY u.user_id")).rows
   for(const old of userBaseline){const row=users.find(row=>row.user_id===old.user_id);assert.equal(row?.hash,old.hash,'PREEXISTING_IDENTITY_OR_CREDENTIAL_CHANGED');if(!loggedIn.has(old.user_id))assert.equal(row?.full_hash,old.full_hash,'UNRELATED_IDENTITY_ACTIVITY_CHANGED')}
  }},{id:'mfa-usage-and-enrollment-preservation',run:async()=>{
   assertFixtureMfaPreserved(mfaBefore,await mfa(mfaBefore.map(row=>row.user_id)),loggedIn)
  }},{id:'all-session-authority-readback',run:async()=>{
   const currentSessions=(await seed.query('SELECT session_id::text,user_id,organization_id::text,is_active,expires_at FROM user_management.user_sessions ORDER BY session_id')).rows
   for(const old of sessionBaseline)assert.deepEqual(currentSessions.find(row=>row.session_id===old.session_id),old,'PREEXISTING_SESSION_AUTHORITY_CHANGED')
   const issued=currentSessions.filter(row=>!sessionBaseline.some(old=>old.session_id===row.session_id));assert.ok(issued.length>0);assert.ok(issued.every(row=>row.is_active===false),'OWNED_SESSION_MUST_NOT_REMAIN_ACTIVE')
  }},{id:'original-business-and-audit-preservation',run:async()=>{
   const currentPublic=await publicSnapshot()
   for(const old of publicBaseline){const current=currentPublic.find(row=>row.table===old.table&&row.hash===old.hash);assert.ok(current,'PREEXISTING_BUSINESS_OR_IMMUTABLE_AUDIT_CHANGED');assert.ok(Number(current.count)>=Number(old.count));if(old.fingerprint!==undefined)assert.equal(current.fingerprint,old.fingerprint)}
  }})
  await runOwnedFixtureCleanup(actions)
  return {ownerRoleRestored:!ownerPromoted,originalStatePreserved:true,ownSessionsClosed:true,newOfficeMembershipsInactive:true,retainedSyntheticActors:newActors.size}
 }

 return {origin,seed,fixture:f,plan,graph,scopes,cookies,request,session,signIn,switchTo,as,declare,addMembership,setOwner,close}
}
