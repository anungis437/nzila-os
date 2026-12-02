/** Actual services/API handlers and canonical native sessions on an owned, fully qualified current-source clone.
 * No request/kernel/authority verdict is substituted. This is not served HTTP/browser or institution-policy evidence. */
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import pg from 'pg'
import postgres from 'postgres'
import {drizzle} from 'drizzle-orm/postgres-js'
import {sql} from 'drizzle-orm'
import {NextRequest} from 'next/server'
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest'
import type {AuthenticatedOrgBinding} from '../../../../packages/platform-auth/src/org-binding'
import type {RLSTx} from '@/lib/db/with-rls-context'
import type {CanonicalRequestProfile} from '@/lib/auth/canonical-request-scope'
import {withCanonicalRequestScope,currentCanonicalRequest} from '@/lib/auth/canonical-request-scope'
import {withCanonicalTenantScope,nestedCanonicalTenantScope} from '@/lib/db/canonical-transaction-scope'
import {getActiveTenantDb} from '@/db/tenant-context-storage'
import {getActiveSystemDb,systemContextStorage} from '@/db/system-context-storage'
import {canonicalMembershipRole} from '@/lib/auth/canonical-membership-role'
import {nativeActionUrl,createNativeCanonicalSession,withNativeCanonicalActor,installNativeBusinessContext,closeNativeCanonicalSessions} from '@/scripts/runtime/native-canonical-fixture'
import {serializeRawDates} from '@/db/driver-dates'
import {assertOperationalOwnedClone} from './operational-owned-clone'
import {seedDeclaredCanonicalActor} from './native-declared-actor'
import {insertOrganization} from './page-reads-seed'
import {prepareHealthSafetyNativeGovernance} from './health-safety-native-governance'
import {drizzleExecutor,decideCase} from '@/lib/authority/store/route-adapter'
import type {GuardedWithin,FixtureParty} from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import {declareOwnRecusal} from '@/lib/authority/store/lifecycle'
import {assertCurrentSourceCommitments,type V2Plan} from '@/scripts/bootstrap-v2/source'
import {qualifyOwnedNativeApplicationPrivileges} from './native-application-privileges'
import {registeredSecurityCompanions} from '../auth/security-companions'
import {compileHealthSafetyWorkflowCurrentInstallationSql} from '../auth/health-safety-workflow-programme'

const URL=process.env.UE_HEALTH_SAFETY_NATIVE_URL
const seams=vi.hoisted(()=>({runtime:null as null|ReturnType<typeof postgres>,system:null as null|ReturnType<typeof postgres>,failAuditAction:''}))
vi.mock('@/db/db',()=>({db:new Proxy({}, {get(_target,key){const tx=getActiveSystemDb()??getActiveTenantDb();if(!tx)throw Error('Actual scoped native transaction required');const value=Reflect.get(tx,key);return typeof value==='function'?value.bind(tx):value}})}))
vi.mock('@/db',()=>({db:new Proxy({}, {get(_target,key){const tx=getActiveSystemDb()??getActiveTenantDb();if(!tx)throw Error('Actual scoped native transaction required');const value=Reflect.get(tx,key);return typeof value==='function'?value.bind(tx):value}})}))
// Provider transport exposes only the principal already verified by the genuine native gateway/request binding.
vi.mock('@nzila/platform-auth/entra/server',()=>({auth:async()=>({userId:currentCanonicalRequest()?.profile.userId??null,identityProvider:'password'}),currentUser:async()=>null}))
vi.mock('@/lib/services/pilot-tracking',()=>({trackPilotEvent:async()=>undefined})) // Out-of-family telemetry, no analytics claim.
vi.mock('@/lib/db/with-rls-context',()=>({
 withRLSContext:async(first:unknown,second?:(tx:RLSTx)=>Promise<unknown>)=>{
  const request=currentCanonicalRequest(),work=typeof first==='function'?first as (tx:RLSTx)=>Promise<unknown>:second
  const actor=typeof first==='object'&&first!==null?first as {userId?:string;organizationId?:string}:undefined
  if(!request||!work||!seams.runtime||actor?.userId&&actor.userId!==request.profile.userId||actor?.organizationId&&actor.organizationId!==request.profile.organizationId)throw Error('Actual canonical request/principal required')
  const nested=await nestedCanonicalTenantScope(request.profile.userId,actor?.organizationId??request.profile.organizationId,work)
  if(nested.nested)return nested.value
  return drizzle(seams.runtime).transaction(async transaction=>{
   const tx=transaction as unknown as RLSTx
   await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`)
   await installNativeBusinessContext(statement=>tx.execute(statement),request.binding)
   return withCanonicalTenantScope(tx,request.binding,work)
  })
 },
 withSystemContext:async(work:(tx:RLSTx)=>Promise<unknown>)=>{
  if(!seams.system)throw Error('Actual native SYSTEM connection required')
  return drizzle(seams.system).transaction(async transaction=>{
   const tx=transaction as unknown as RLSTx
   await tx.execute(sql`SET LOCAL ROLE union_eyes_system`)
   await tx.execute(sql`SELECT set_config('app.current_user_id','',true),set_config('app.current_org_id','',true)`)
   return systemContextStorage.run(tx as never,()=>work(tx))
  })
 },
}))
vi.mock('@/lib/audit/atomic-audit',async original=>{
 const actual=await original<typeof import('@/lib/audit/atomic-audit')>()
 return {...actual,persistAtomicAudit:async(...args:Parameters<typeof actual.persistAtomicAudit>)=>{
  if(seams.failAuditAction===args[1].action){seams.failAuditAction='';throw Error('Controlled mandatory H&S audit failure')}
  return actual.persistAtomicAudit(...args)
 }}
})
import {withRLSContext,withSystemContext} from '@/lib/db/with-rls-context'
import {ensureOwnDirectoryProfile} from '@/lib/members/own-directory-profile'
import {POST as intakeCase} from '@/app/api/cases/intake/route'
import {POST as reportHttp,GET as listHttp} from '@/app/api/health-safety/incidents/route'
import {GET as readHttp} from '@/app/api/health-safety/incidents/[id]/route'
import {submitIncident} from '@/lib/health-safety/incident-intake'
import {readIncident,handleIncident,listIncidents} from '@/lib/health-safety/incident-records'
import {proposeCommitteeContext,handleCommitteeContext,readCommitteeContextIncidents,listIntakeFollowups,handleIntakeFollowup} from '@/lib/health-safety/workflows'

describe.skipIf(!URL)('current H&S services and handlers on an owned qualified native clone',()=>{
 const tag='hs-'+randomUUID().slice(0,8),organizationId=randomUUID(),foreignOrganizationId=randomUUID()
 const roles={member:'member',handler:'health_safety_rep',unassigned:'health_safety_rep',officer:'officer',president:'president',vice:'vice_president',treasurer:'secretary_treasurer',administrator:'admin',foreign:'member',customerPlatformLead:'platform_lead',customerSystemAdmin:'system_admin'} as const
 type Person=keyof typeof roles
 const people=Object.fromEntries(Object.keys(roles).map(name=>[name,randomUUID()])) as Record<Person,string>
 let operator:pg.Client,caseId:string,boundId:string,unboundId:string,followupId:string,committeeContextId:string
 const actor=(who:Person)=>({organizationId:who==='foreign'?foreignOrganizationId:organizationId,userId:people[who]})
 const requestWithBinding=async<T>(who:Person,binding:AuthenticatedOrgBinding,work:()=>Promise<T>)=>{
  expect(binding.userId).toBe(people[who]);expect(binding.organizationId).toBe(actor(who).organizationId)
  const contact=(await operator.query<{email:string}>('SELECT email FROM user_management.users WHERE user_id=$1',[binding.userId])).rows[0]
  if(!contact?.email)throw Error('Declared native contact missing')
  const profile:CanonicalRequestProfile={userId:binding.userId,organizationId:binding.organizationId,role:canonicalMembershipRole(binding.role,binding.isSystemAdmin===true),email:contact.email,firstName:'Synthetic',lastName:who,isSystemAdmin:binding.isSystemAdmin===true}
  return withCanonicalRequestScope(binding,profile,work)
 }
 const request=<T>(who:Person,work:()=>Promise<T>)=>withNativeCanonicalActor(people[who],actor(who).organizationId,binding=>requestWithBinding(who,binding,work))
 const inRole=<T>(who:Person,work:(tx:RLSTx)=>Promise<T>)=>request(who,()=>withRLSContext(actor(who),work))
 const payload=()=>({incidentType:'equipment_failure',severity:'major',incidentDate:'2024-02-29',incidentTime:'10:30',locationDescription:'PRIVATE-HS-LOCATION',description:'PRIVATE-HS-MEDICAL',reportedByName:'PRIVATE-HS-REPORTER',witnessNames:['PRIVATE-HS-WITNESS']})
 const post=(body:unknown,expected=organizationId)=>new NextRequest('http://127.0.0.1/api/health-safety/incidents',{method:'POST',headers:{'content-type':'application/json','x-ue-expected-organization':expected},body:JSON.stringify(body)})
 const requireId=(id:string|undefined)=>{if(!id)throw Error('Actual earlier native result is required');return id}
 const counts=async()=>(await operator.query("SELECT (SELECT count(*) FROM workplace_incidents WHERE organization_id=$1)::int AS incidents,(SELECT count(*) FROM ue_hs_intake_followups WHERE organization_id=$1)::int AS followups,(SELECT count(*) FROM audit_logs WHERE organization_id=$1 AND resource_type IN('workplace_incidents','ue_hs_intake_followups','ue_hs_committee_case_contexts'))::int AS audits",[organizationId])).rows
 const exactState=async()=>(await operator.query(`
  SELECT 'incidents' AS object,md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) AS hash FROM workplace_incidents t WHERE organization_id=$1
  UNION ALL SELECT 'bindings',md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) FROM ue_health_safety_incident_bindings t WHERE organization_id=$1
  UNION ALL SELECT 'contexts',md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) FROM ue_hs_committee_case_contexts t WHERE organization_id=$1
  UNION ALL SELECT 'followups',md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) FROM ue_hs_intake_followups t WHERE organization_id=$1
  UNION ALL SELECT 'audits',md5(COALESCE(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text) FROM audit_logs t WHERE organization_id=$1 AND resource_type IN('workplace_incidents','ue_hs_intake_followups','ue_hs_committee_case_contexts') ORDER BY object`,[organizationId])).rows
 const refused=async(work:()=>Promise<unknown>,code:string,marker:string)=>{
  let actual:{code?:string;message?:string;cause?:unknown}|undefined
  try{await work()}catch(error){actual=error as typeof actual;while(actual?.cause&&typeof actual.cause==='object')actual=actual.cause as typeof actual}
  expect(actual?.code).toBe(code);expect(actual?.message).toContain(marker)
 }
 beforeAll(async()=>{
  if(process.env.UE_CANONICAL_BOOTSTRAP_V2!=='1')throw Error('Canonical native mode required')
  for(const key of ['RESEND_API_KEY','OPENAI_API_KEY','AZURE_OPENAI_API_KEY','AZURE_COMMUNICATION_CONNECTION_STRING'])if(process.env[key])throw Error('Owned native H&S proof requires unavailable external provider credentials')
  assertOperationalOwnedClone(URL!)
  const plan=JSON.parse(readFileSync(new globalThis.URL('../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',import.meta.url),'utf8')) as V2Plan
  assertCurrentSourceCommitments(plan)
  const companion=registeredSecurityCompanions(plan.tables).find(entry=>entry.source==='apps/union-eyes/db/auth/health-safety-workflow-programme.ts')
  expect(companion,'Full current H&S source registration is mandatory').toBeTruthy()
  expect(companion?.compile()).toBe(compileHealthSafetyWorkflowCurrentInstallationSql())
  operator=new pg.Client({connectionString:URL});await operator.connect()
  expect((await qualifyOwnedNativeApplicationPrivileges(operator,plan)).mismatches).toEqual([])
  seams.runtime=postgres(nativeActionUrl('union_eyes_runtime',URL),{max:4,onnotice:()=>undefined});serializeRawDates(seams.runtime)
  seams.system=postgres(nativeActionUrl('union_eyes_system',URL),{max:2,onnotice:()=>undefined});serializeRawDates(seams.system)
  for(const id of [organizationId,foreignOrganizationId])await insertOrganization(operator,tag,{id})
  for(const who of Object.keys(roles) as Person[])await seedDeclaredCanonicalActor(operator,people[who],actor(who).organizationId,roles[who],{systemAdmin:who==='customerPlatformLead'||who==='customerSystemAdmin'})
  for(const who of ['member','handler','unassigned','officer','president','vice','treasurer'] as const)await inRole(who,tx=>ensureOwnDirectoryProfile(tx,currentCanonicalRequest()!.profile))
  // Declared module fixture metadata; no billing or financial behavior is exercised.
  const entitlement=plan.tables.find(table=>table.name==='org_entitlements')
  if(!entitlement)throw Error('Actual source entitlement declaration required')
  const clockColumns=['created_at','updated_at'].filter(name=>entitlement.columns.some(column=>column.name===name))
  await operator.query(`INSERT INTO org_entitlements(id,organization_id,feature_key,status,granted_at,current_usage${clockColumns.length?','+clockColumns.join(','):''}) VALUES(gen_random_uuid(),$1,'grievance_case_suite','active',now(),0${clockColumns.map(()=>',now()').join('')})`,[organizationId])
  const response=await request('member',()=>intakeCase(new Request('http://127.0.0.1/api/cases/intake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({memberId:people.member,caseType:'safety',priority:'medium',title:'Synthetic native health and safety case',description:'Controlled synthetic primary case for actual H&S authority qualification only.',incidentDate:new Date().toISOString(),location:'Synthetic local fixture',isAnonymous:false})})))
  expect(response.status).toBe(201);caseId=(await response.json()).claimId;requireId(caseId)
  const within:GuardedWithin=(principal,operation)=>{
   const who=(Object.keys(people) as Person[]).find(name=>people[name]===principal.userId)
   if(!who)throw Error('Undeclared native governance actor')
   return inRole(who,tx=>operation(tx,drizzleExecutor(tx)))
  }
  const party:FixtureParty={organizationId,member:actor('member'),handler:actor('handler'),officer:actor('officer'),executives:[actor('president'),actor('vice'),actor('treasurer')],classes:[actor('member'),actor('handler'),actor('president')]}
  await (await prepareHealthSafetyNativeGovernance(within,party)).assign(caseId)
 },180000)
 afterAll(async()=>{await seams.runtime?.end({timeout:5});await seams.system?.end({timeout:5});await operator?.end();await closeNativeCanonicalSessions();seams.runtime=null;seams.system=null})

 it('creates an actual receipt-only member report and keeps its content unreadable',async()=>{
  const response=await request('member',()=>reportHttp(post(payload())))
  expect(response.status).toBe(200)
  const body=(await response.json()).data
  expect(body.scope).toBe('submission_receipt');expect(JSON.stringify(body)).not.toMatch(/PRIVATE-HS-/)
  unboundId=body.receipt.id;followupId=body.receipt.followup.id
  expect(body.receipt.followup).toMatchObject({authorityState:'authority_pending',ownerAssigned:false,acknowledged:false})
  for(const who of ['member','handler','administrator'] as const)await expect(request(who,()=>readIncident(actor(who),unboundId))).rejects.toMatchObject({code:'NOT_FOUND'})
 })
 it('refuses anonymous case linking and malformed date/identity assignments before any write',async()=>{
  const before=await counts()
  const unavailable=await request('handler',()=>reportHttp(post({...payload(),isAnonymous:true,caseBinding:{kind:'claim',id:caseId}})))
  expect(unavailable.status).toBe(501)
  for(const extra of [{createdBy:people.handler},{isAnonymous:'true'},{incidentDate:'2026-02-31'},{incidentType:'constructor'}])expect((await request('member',()=>reportHttp(post({...payload(),...extra})))).status).toBe(400)
  expect(await counts()).toEqual(before)
 })
 it('uses the actual designated H&S representative and current typed case authority for clinical handling',async()=>{
  for(const who of ['member','handler','unassigned','administrator'] as const){
   await inRole(who,async tx=>{
    const kernel=await decideCase(tx,{...actor(who),caseId,action:'case:read_third_party_restricted'})
    const rows=await tx.execute(sql`SELECT public.ue_hs_case_authorized(${organizationId}::uuid,${caseId}::uuid,'case:read_third_party_restricted','claim') AS allowed`)
    expect(rows[0].allowed).toBe(kernel.effect==='allow');expect(rows[0].allowed).toBe(who==='handler')
   })
  }
  const response=await request('handler',()=>reportHttp(post({...payload(),caseBinding:{kind:'claim',id:caseId}})))
  expect(response.status).toBe(200);boundId=(await response.json()).data.receipt.id
  const read=await request('handler',()=>readHttp(new NextRequest('http://127.0.0.1/api/health-safety/incidents/'+boundId),{params:Promise.resolve({id:boundId})}))
  expect(read.status).toBe(200);expect(JSON.stringify(await read.json())).toContain('PRIVATE-HS-MEDICAL')
  expect((await operator.query('SELECT incident_type,severity,incident_date FROM workplace_incidents WHERE id=$1',[boundId])).rows[0]).toMatchObject({incident_type:'property_damage',severity:'serious'})
 })
 it('does not grant incident reads through member, unassigned, administrator or foreign titles',async()=>{
  for(const who of ['member','unassigned','administrator','foreign'] as const)await expect(request(who,()=>readIncident(actor(who),requireId(boundId)))).rejects.toMatchObject({code:'NOT_FOUND'})
  const list=await request('member',()=>listHttp(new NextRequest('http://127.0.0.1/api/health-safety/incidents?search=PRIVATE-HS')))
  expect(list.status).toBe(200);expect(JSON.stringify(await list.json())).not.toContain('PRIVATE-HS-')
  await expect(request('handler',()=>submitIncident(actor('handler'),{...payload(),caseBinding:{kind:'grievance',id:caseId}}))).rejects.toMatchObject({code:'FORBIDDEN'})
 })
 it('couples real incident/follow-through settlement and read receipts to mandatory immutable audit',async()=>{
  const before=await counts();seams.failAuditAction='health_safety.followup.opened'
  await expect(request('member',()=>submitIncident(actor('member'),payload()))).rejects.toThrow('Controlled mandatory H&S audit failure')
  expect(await counts()).toEqual(before)
  seams.failAuditAction='health_safety.incident.read'
  await expect(request('handler',()=>readIncident(actor('handler'),requireId(boundId)))).rejects.toThrow('Controlled mandatory H&S audit failure')
  const audit=(await operator.query("SELECT id FROM audit_logs WHERE resource_id=$1 AND action='health_safety.incident.submitted'",[boundId])).rows[0]
  await expect(operator.query("UPDATE audit_logs SET resource_type='other' WHERE id=$1",[audit.id])).rejects.toMatchObject({code:'23000'})
 })
 it('limits operational ownership and acknowledgment to actual current local administrators without content rights',async()=>{
  for(const who of ['member','handler','unassigned','customerPlatformLead','customerSystemAdmin'] as const)await expect(request(who,()=>listIntakeFollowups(actor(who)))).rejects.toMatchObject({code:'FORBIDDEN'})
  const queue=await request('administrator',()=>listIntakeFollowups(actor('administrator')))
  expect(queue.contentAccess).toBe(false);expect(queue.clinicalResolution).toBe(false);expect(JSON.stringify(queue)).not.toMatch(/PRIVATE-HS-/)
  const claimed=await request('administrator',()=>handleIntakeFollowup(actor('administrator'),requireId(followupId),{action:'take_ownership',expectedVersion:1}))
  expect(claimed.data.ownerUserId).toBe(people.administrator)
  const acknowledged=await request('administrator',()=>handleIntakeFollowup(actor('administrator'),followupId,{action:'acknowledge',expectedVersion:2}))
  expect(acknowledged.data).toMatchObject({authorityState:'authority_pending',ownerUserId:people.administrator,acknowledgedBy:people.administrator,version:3})
  await expect(request('administrator',()=>handleIntakeFollowup(actor('administrator'),followupId,{action:'resolve',expectedVersion:3}))).rejects.toMatchObject({code:'NOT_IMPLEMENTED'})
 })
 it('keeps committee review a same-case filter and removes it on actual revocation',async()=>{
  const committeeId=randomUUID()
  await operator.query("INSERT INTO joint_hs_committees(id,organization_id,workplace_name,committee_name,established_date,worker_representatives) VALUES($1,$2,'Synthetic workplace','Synthetic committee',CURRENT_DATE,'[]')",[committeeId,organizationId])
  const proposed=await request('handler',()=>proposeCommitteeContext(actor('handler'),{committeeId,caseBinding:{kind:'claim',id:caseId},sourceInstrument:'Synthetic reviewed source reference only'}));committeeContextId=proposed.data.id
  await expect(request('handler',()=>readCommitteeContextIncidents(actor('handler'),committeeContextId))).rejects.toMatchObject({code:'NOT_FOUND'})
  await request('handler',()=>handleCommitteeContext(actor('handler'),committeeContextId,{action:'review',expectedVersion:1}))
  const visible=await request('handler',()=>readCommitteeContextIncidents(actor('handler'),committeeContextId))
  expect(visible.data.map(row=>row.id)).toContain(boundId);expect(visible.data.map(row=>row.id)).not.toContain(unboundId)
  await expect(request('administrator',()=>readCommitteeContextIncidents(actor('administrator'),committeeContextId))).rejects.toMatchObject({code:'NOT_FOUND'})
  await request('handler',()=>handleCommitteeContext(actor('handler'),committeeContextId,{action:'revoke',expectedVersion:2}))
  await expect(request('handler',()=>readCommitteeContextIncidents(actor('handler'),committeeContextId))).rejects.toMatchObject({code:'NOT_FOUND'})
 })
 it('prepares both genuine sessions before concurrent numbering and records two distinct audited reports',async()=>{
  const prepare=async()=>{
   let release!:()=>void,ready!:()=>void
   const start=new Promise<void>(resolve=>{release=resolve}),prepared=new Promise<void>(resolve=>{ready=resolve})
   const result=request('member',async()=>{ready();await start;return submitIncident(actor('member'),payload())})
   await Promise.race([prepared,result.then(()=>{throw Error('Native contender ended before preparation')})])
   return {start:release,result,finish:async()=>{release();await result}}
  }
  const first=await prepare(),second=await prepare()
  try{first.start();second.start();const values=await Promise.all([first.result,second.result]);expect(new Set(values.map(value=>value.receipt.incidentNumber)).size).toBe(2);expect(new Set(values.map(value=>value.receipt.id)).size).toBe(2)}finally{await Promise.allSettled([first.finish(),second.finish()])}
 })
 it('refuses forged actor/tenant GUCs and SYSTEM access to clinical rows',async()=>{
  await inRole('foreign',async tx=>{
   await tx.execute(sql`SELECT set_config('app.current_user_id',${people.handler},true),set_config('app.current_org_id',${organizationId},true)`)
   expect(await tx.execute(sql`SELECT id FROM workplace_incidents WHERE id=${requireId(boundId)}::uuid`)).toEqual([])
  })
  let denied=false
  try{const rows=await withSystemContext(tx=>tx.execute(sql`SELECT description FROM workplace_incidents WHERE id=${boundId}::uuid`));expect(rows).toEqual([]);denied=true}catch(error){let cause=error as {code?:string;cause?:unknown};while(cause.cause)cause=cause.cause as typeof cause;expect(cause.code).toBe('42501');denied=true}
  expect(denied).toBe(true)
 })
 it('rejects a raw provenance rewrite of a genuinely visible clinical row and preserves exact state',async()=>{
  const before=await exactState()
  await refused(()=>inRole('handler',async tx=>{
   expect((await tx.execute(sql`SELECT id FROM workplace_incidents WHERE id=${requireId(boundId)}::uuid`)).length).toBe(1)
   await tx.execute(sql`UPDATE workplace_incidents SET created_by=${people.member},updated_by=${people.handler} WHERE id=${boundId}::uuid`)
  }),'42501','HS_IDENTITY_AND_PROVENANCE_IMMUTABLE')
  expect(await exactState()).toEqual(before)
 })
 it('rolls back a raw eligible clinical correction at commit when its mandatory immutable audit is absent',async()=>{
  const before=await exactState();let updated=false
  await refused(()=>inRole('handler',async tx=>{
   const rows=await tx.execute(sql`UPDATE workplace_incidents SET corrective_actions_summary='Synthetic unaudited native correction',updated_by=${people.handler},updated_at=clock_timestamp() WHERE id=${requireId(boundId)}::uuid RETURNING id`)
   expect(rows.length).toBe(1);expect(rows[0].id).toBe(boundId);updated=true
  }),'23514','HS_ATOMIC_AUDIT_REQUIRED')
  expect(updated).toBe(true);expect(await exactState()).toEqual(before)
 })
 it('refuses a raw later binding of an already retained unbound report without changing report or queue provenance',async()=>{
  const before=await exactState()
  await refused(()=>inRole('handler',tx=>tx.execute(sql`INSERT INTO ue_health_safety_incident_bindings(incident_id,organization_id,claim_id,bound_by) VALUES(${requireId(unboundId)}::uuid,${organizationId}::uuid,${caseId}::uuid,${people.handler})`)),'42501','NEW_ATTRIBUTED_HS_INTAKE_REQUIRED')
  expect(await exactState()).toEqual(before)
 })
 it('retains committee source provenance against a raw rewrite by the otherwise entitled case handler',async()=>{
  const before=await exactState()
  await refused(()=>inRole('handler',async tx=>{
   expect((await tx.execute(sql`SELECT id FROM ue_hs_committee_case_contexts WHERE id=${requireId(committeeContextId)}::uuid`)).length).toBe(1)
   await tx.execute(sql`UPDATE ue_hs_committee_case_contexts SET source_instrument='Synthetic forbidden provenance replacement' WHERE id=${committeeContextId}::uuid`)
  }),'42501','HS_CONTEXT_SOURCE_AND_IDENTITY_IMMUTABLE')
  expect(await exactState()).toEqual(before)
 })
 it('rejects raw metadata owner forgery and clinical-resolution state with exact row and audit rollback',async()=>{
  const before=await exactState()
  for(const [statement,marker] of [
   [sql`UPDATE ue_hs_intake_followups SET owner_user_id=${people.member} WHERE id=${requireId(followupId)}::uuid`,'HS_FOLLOWUP_OWNER_MUST_BE_CURRENT_ACTOR'],
   [sql`UPDATE ue_hs_intake_followups SET authority_state='resolved' WHERE id=${followupId}::uuid`,'HS_FOLLOWUP_RECEIPT_AND_AUTHORITY_STATE_IMMUTABLE'],
  ] as const){
   await refused(()=>inRole('administrator',async tx=>{
    expect((await tx.execute(sql`SELECT id FROM ue_hs_intake_followups WHERE id=${followupId}::uuid`)).length).toBe(1)
    await tx.execute(statement)
   }),'42501',marker)
   expect(await exactState()).toEqual(before)
  }
 })
 it('rolls back an actual raw operational ownership transition when its coupled immutable audit is missing',async()=>{
  const before=await exactState();let updated=false
  await refused(()=>inRole('president',async tx=>{
   const rows=await tx.execute(sql`UPDATE ue_hs_intake_followups SET owner_user_id=${people.president} WHERE id=${requireId(followupId)}::uuid RETURNING id,owner_user_id,version`)
   expect(rows.length).toBe(1);expect(rows[0]).toMatchObject({id:followupId,owner_user_id:people.president,version:4});updated=true
  }),'23514','HS_WORKFLOW_ATOMIC_AUDIT_REQUIRED')
  expect(updated).toBe(true);expect(await exactState()).toEqual(before)
 })
 it('rechecks current canonical membership after genuine request binding and records no stale-authority read receipt',async()=>{
  const before=await counts()
  try{
   await request('handler',async()=>{
    await operator.query("UPDATE user_management.organization_users SET role='member' WHERE user_id=$1 AND organization_id=$2",[people.handler,organizationId])
    await expect(readIncident(actor('handler'),requireId(boundId))).rejects.toMatchObject({code:'NOT_FOUND'})
   })
  }finally{await operator.query("UPDATE user_management.organization_users SET role='health_safety_rep' WHERE user_id=$1 AND organization_id=$2",[people.handler,organizationId])}
  expect(await counts()).toEqual(before)
 })
 it('uses real database-clock session expiry before a clinical read and preserves row/audit state',async()=>{
  const before=await counts()
  // A separate genuine bearer session owns the expiry counterexample. Other
  // sessions stay valid; no fixture silently renews an expired credential.
  const isolated=await createNativeCanonicalSession(people.handler,organizationId)
  const liveOtherSessions=async()=>(await operator.query("SELECT session_id FROM user_management.user_sessions WHERE user_id=$1 AND organization_id=$2 AND session_id<>$3 AND is_active IS TRUE AND expires_at>clock_timestamp() ORDER BY session_id",[people.handler,organizationId,isolated.sessionId])).rows
  const othersBefore=await liveOtherSessions()
  expect(othersBefore.length).toBeGreaterThan(0)
  try{
   await isolated.withBinding(binding=>requestWithBinding('handler',binding,async()=>{
    const changed=await operator.query("UPDATE user_management.user_sessions SET expires_at=clock_timestamp()+interval '1 second' WHERE session_id=$1 AND user_id=$2 AND organization_id=$3 AND is_active IS TRUE RETURNING session_id",[isolated.sessionId,people.handler,organizationId])
    expect(changed.rows).toEqual([{session_id:isolated.sessionId}])
    await delay(1300)
    const expired=(await operator.query("SELECT count(*)::int AS count FROM user_management.user_sessions WHERE session_id=$1 AND is_active IS TRUE AND expires_at>clock_timestamp()",[isolated.sessionId])).rows[0].count
    expect(expired).toBe(0)
    await expect(readIncident(actor('handler'),requireId(boundId))).rejects.toMatchObject({code:'NOT_FOUND'})
   }))
   expect(await liveOtherSessions()).toEqual(othersBefore)
  }finally{await isolated.revoke()}
  expect(await counts()).toEqual(before)
 })
 it('performs actual correction and closure, then honors a real self-recusal in SQL and the kernel',async()=>{
  await request('handler',()=>handleIncident(actor('handler'),requireId(boundId),'correct',{correctiveActionsSummary:'Synthetic remediation recorded'}))
  expect((await request('handler',()=>handleIncident(actor('handler'),boundId,'close'))).data.status).toBe('closed')
  await inRole('handler',tx=>declareOwnRecusal(drizzleExecutor(tx),{organizationId,principalUserId:people.handler,resourceType:'case',resourceId:caseId,reason:'Synthetic native self-recusal'}))
  await inRole('handler',async tx=>{
   const decision=await decideCase(tx,{...actor('handler'),caseId,action:'case:read_third_party_restricted'})
   expect(decision.effect).toBe('deny')
   expect((await tx.execute(sql`SELECT public.ue_hs_case_authorized(${organizationId}::uuid,${caseId}::uuid,'case:read_third_party_restricted','claim') AS allowed`))[0].allowed).toBe(false)
  })
  await expect(request('handler',()=>readIncident(actor('handler'),boundId))).rejects.toMatchObject({code:'NOT_FOUND'})
  expect((await request('handler',()=>listIncidents(actor('handler'),new URLSearchParams()))).data).toEqual([])
 })
})
