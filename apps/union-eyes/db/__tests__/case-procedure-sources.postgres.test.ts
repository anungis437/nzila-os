import {getCaseActor} from '@/lib/cases/case-authorization'
import {createCaseDeadline} from '@/lib/cases/case-deadlines'
import {CreateCaseDeadline} from '@/lib/cases/case-deadline-contract'
import type {TableGeometrySourceArtifact} from '../../../../tooling/scripts/lib/union-eyes-table-geometry'
/** Actual canonical PostgreSQL roles and production-issued business sessions on an owned upgraded clone.
 * Request identity/framework adapters, owned blob storage, pilot analytics and email provider are explicit seams.
 * Own-submission acceptance uses actual ClamAV HTTP scanning. No served HTTP/browser, real Azure blob, provider delivery or legal-source claim.
 * Institution-neutral fixture policy is deliberately synthetic; no actual statutory time limit is asserted. */
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
const proceduralEvidenceDirectory = fileURLToPath(new URL('../../../../artifacts/ue-native-pg/procedural/', import.meta.url))
const proceduralEvidencePath = (name: string) => {
  mkdirSync(proceduralEvidenceDirectory, { recursive: true })
  return proceduralEvidenceDirectory + name
}
import { NextRequest } from 'next/server'
import { normalizeRole } from '@/lib/api-auth-guard'
import { randomUUID, createHash } from 'node:crypto'
import pg from 'pg'
import { createServer,type Server } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { systemContextStorage } from '@/db/system-context-storage'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { beforeAll, afterAll, expect, it, vi } from 'vitest'
import type { RLSTx } from '@/lib/db/with-rls-context'
import type { AuthenticatedOrgBinding } from '@nzila/platform-auth/org-binding'
import { withCanonicalTenantScope } from '@/lib/db/canonical-transaction-scope'
import { serializeRawDates } from '@/db/driver-dates'
import { withNativeCanonicalActor, installNativeBusinessContext, nativeActionUrl,openNativeCanonicalClone,installNativeCloneEnvironment,closeNativeCanonicalSessions } from '@/scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'
const state=vi.hoisted(()=>({signHook:null as null|((key:string)=>Promise<void>),systemAuditHold:null as null|((pid:number)=>Promise<void>),requestBinding:null as AuthenticatedOrgBinding|null,ownObjects:new Map<string,Buffer>(),ownedIntakeCommitted:false,failOwnAudit:false,failDocumentAudit:false,failOwnPut:false,signedOwn:[] as string[],tx:null as RLSTx|null,actor:null as {userId:string;organizationId:string;role:string;email:string;firstName:string;lastName:string;isSystemAdmin:boolean}|null,failTransferAudit:false,failConvergenceAudit:false,failDeadlineAudit:false,failCancellationAudit:false,failCaseUpdateAudit:false,failAttachmentAudit:false,uploadHook:null as null|(()=>Promise<void>),uploaded:[] as string[],deleted:[] as string[],system:null as null|((fn:(tx:RLSTx)=>Promise<unknown>)=>Promise<unknown>)}))
vi.mock('@/db/db',async()=>{const {getActiveSystemDb}=await import('@/db/system-context-storage');const {getActiveTenantDb}=await import('@/db/tenant-context-storage');return{db:new Proxy({}, {get(_target,key){const tx=getActiveSystemDb()??getActiveTenantDb()??state.tx;if(!tx)throw new Error('Actual native transaction required');const value=Reflect.get(tx,key);return typeof value==='function'?value.bind(tx):value}})}})
vi.mock('@/db',async()=>{const {getActiveSystemDb}=await import('@/db/system-context-storage');const {getActiveTenantDb}=await import('@/db/tenant-context-storage');return{db:new Proxy({}, {get(_target,key){const tx=getActiveSystemDb()??getActiveTenantDb()??state.tx;if(!tx)throw new Error('Actual native transaction required');const value=Reflect.get(tx,key);return typeof value==='function'?value.bind(tx):value}})}})
vi.mock('@/lib/db/with-rls-context',async()=>({withSystemContext:async(fn:(tx:RLSTx)=>Promise<unknown>)=>{if(!state.system)throw new Error('Actual native system transaction required');return state.system(fn)},withRLSContext:async(first:unknown,second?:(tx:RLSTx)=>Promise<unknown>)=>{const fn=typeof first==='function'?first:second;const {nestedCanonicalTenantScope,canonicalTenantPrincipal}=await import('@/lib/db/canonical-transaction-scope');const principal=canonicalTenantPrincipal()??state.actor;if(!principal||!fn)throw new Error('Bound native transaction required');const result=await nestedCanonicalTenantScope(principal.userId,typeof first==='object'&&first!==null?(first as {organizationId?:string}).organizationId:principal.organizationId,fn as never);if(result.nested)return result.value;const binding=state.requestBinding;if(!binding||binding.userId!==principal.userId||binding.organizationId!==principal.organizationId||(typeof first==='object'&&first!==null&&(first as {organizationId?:string}).organizationId&&(first as {organizationId?:string}).organizationId!==binding.organizationId))throw new Error('Actual canonical nested or owned request binding required');return drizzle(runtime).transaction(async transaction=>{const tx=transaction as unknown as RLSTx;await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`);await installNativeBusinessContext(statement=>tx.execute(statement),binding);return withCanonicalTenantScope(tx,binding,fn as never)})}}))
vi.mock('@/lib/auth/canonical-context',()=>({withCanonicalApiContext:async(fn:()=>Promise<unknown>)=>fn(),getCanonicalPasswordActor:async()=>state.actor,getCanonicalOrganizationContext:async(options:{organizationId?:string;expectedActorUserId?:string}={})=>{if(!state.actor||options.organizationId&&options.organizationId!==state.actor.organizationId||options.expectedActorUserId&&options.expectedActorUserId!==state.actor.userId)throw new Error('Declared native request identity mismatch');return state.actor}}))
vi.mock('@nzila/platform-auth/entra/server',()=>({auth:async()=>({userId:state.actor?.userId,identityProvider:'password',providerSubject:state.actor?.userId}),currentUser:async()=>state.actor}))
vi.mock('@/lib/api/with-api',async()=>{const actual=await import('@/app/api/__tests__/support/with-api-stub');return{withApi:(options:Parameters<typeof actual.withApiStub>[0],handler:Parameters<typeof actual.withApiStub>[1])=>actual.withApiStub(options,async context=>{try{return await handler(context)}catch(error){let e=error as {code?:string;message?:string;cause?:unknown};while(e.cause)e=e.cause as typeof e;console.error('Native handler deepest failure',{code:e.code,message:e.message});throw error}})}})
vi.mock('@/lib/services/pilot-tracking',()=>({trackPilotEvent:async()=>undefined})) // Explicit out-of-family telemetry seam; no analytics persistence proof.
vi.mock('@/lib/documents/intake-storage',()=>({blobIntakeStorage:{put:async(key:string,bytes:Buffer)=>{const row=(await operator.query('SELECT id FROM document_intakes WHERE storage_key=$1',[key])).rows;state.ownedIntakeCommitted=row.length===1;if(!state.ownedIntakeCommitted)throw new Error('Issued intake was not independently committed before object I/O');if(state.failOwnPut)throw new Error('Controlled own storage refusal');const {assertBufferSafeForUpload}=await import('@/lib/security/clamav');await assertBufferSafeForUpload(bytes,key);if(state.ownObjects.has(key))throw new Error('Create-only owned storage key');state.ownObjects.set(key,Buffer.from(bytes))},read:async(key:string,max:number)=>{const bytes=state.ownObjects.get(key);if(!bytes||bytes.length>max)throw new Error('Owned bytes missing or out of bound');return Buffer.from(bytes)},remove:async(key:string)=>{state.ownObjects.delete(key)}}}));
// Issuance verifies admitted bytes with the real digest and signs an actor-bound application lease (the signing boundary);
// storage itself stays owned by this fixture, and byte reads of anything it does not hold fail closed.
vi.mock('@/lib/documents/download-lease',async original=>{const actual=await original<typeof import('@/lib/documents/download-lease')>();return{...actual,issueDocumentDownloadLease:(...args:Parameters<typeof actual.issueDocumentDownloadLease>)=>{const lease=actual.issueDocumentDownloadLease(...args);state.signedOwn.push(args[0].documentId);return lease}}})
vi.mock('@/lib/blob-client',async original=>({computeSha256:(await original<typeof import('@/lib/blob-client')>()).computeSha256,readBlobBounded:async(key:string,max:number)=>{const bytes=state.ownObjects.get(key);if(!bytes||bytes.length>max)throw new Error('Owned bytes missing or out of bound');return Buffer.from(bytes)},generateSasUrl:async(_container:string,key:string)=>{state.signedOwn.push(key);return 'https://owned-native.invalid/'+key+'?read=only'},putBlob:async()=>{await state.uploadHook?.();const key='owned-native-blob/'+randomUUID();state.uploaded.push(key);return{url:'https://owned-native.invalid/'+key,pathname:key,malwareScan:{status:'clean',engine:'clamav',scannedAt:new Date().toISOString()}}},deleteBlob:async(key:string)=>{state.deleted.push(key)}}))
vi.mock('@/lib/api/framework',async()=> {const actual=(await import('@/app/api/__tests__/support/with-api-stub')).frameworkModule;return{...actual,withApi:(options:Parameters<typeof actual.withApi>[0],handler:Parameters<typeof actual.withApi>[1])=>actual.withApi(options,async context=>{try{return await handler(context)}catch(error){let cause=error as {code?:string;message?:string;cause?:unknown};while(cause.cause)cause=cause.cause as typeof cause;console.error('Controlled native route failure',{code:cause.code,message:cause.message});throw error}})}})
vi.mock('@/lib/audit/atomic-audit',async original=>{const actual=await original<typeof import('@/lib/audit/atomic-audit')>();return{...actual,persistAtomicAudit:async(...args:Parameters<typeof actual.persistAtomicAudit>)=>{if(state.signHook&&args[1].action==='document.download')await state.signHook(String(args[1].resourceId));if(state.failDocumentAudit&&['grievance.document_upload','document.upload','document.version_append','document.label_change'].includes(args[1].action))throw new Error('Controlled document settlement audit failure');if(state.failOwnAudit&&args[1].action==='document.case_submission.accept')throw new Error('Controlled own admission audit failure');if(state.failCaseUpdateAudit&&args[1].action==='case.update')throw new Error('Controlled case field audit failure');if(state.failAttachmentAudit&&args[1].action.startsWith('case.attachment_'))throw new Error('Controlled attachment audit failure');if(state.failDeadlineAudit&&args[1].action==='deadline.overridden')throw new Error('Controlled deadline decision audit failure');if(state.failConvergenceAudit&&args[1].action==='deadline.assignment_convergence.requested')throw new Error('Controlled convergence audit failure');if(state.failTransferAudit&&args[1].action==='grievance_procedure.formalization.transfer')throw new Error('Controlled transfer audit failure');return actual.persistAtomicAudit(...args)}}})
vi.mock('@/lib/deadline-engine/audit', async original => {
  const actual = await original<typeof import('@/lib/deadline-engine/audit')>();
  return { ...actual, writeDeadlineAuditEvent: async (...args: Parameters<typeof actual.writeDeadlineAuditEvent>) => {
    await actual.writeDeadlineAuditEvent(...args);
    if (state.failCancellationAudit && ['deadline.completed', 'deadline.cancelled'].includes(args[0].eventType))
      throw new Error('Controlled cancellation audit settlement failure');
  } };
});
import { GET as legacyCaseDetail, PATCH as legacyCasePatch, DELETE as legacyCaseDelete } from '@/app/api/claims/[id]/route'
import { POST as uploadCaseEvidence, DELETE as removeCaseEvidence } from '@/app/api/cases/[caseId]/evidence/route'
import { POST as openDocumentIntake } from '@/app/api/documents/intakes/route'
import { CaseSubmissionAnswer } from '@/lib/documents/case-submission-contract'
import { issueDocumentDownload } from '@/lib/documents/download-issuance'
import { POST as acceptFormalDocument } from '@/app/api/grievances/[id]/documents/route'
import { GET as repositoryItem, PATCH as relabelDocument } from '@/app/api/documents/repository/[id]/route'
import { POST as createRepositoryDocument } from '@/app/api/documents/repository/route'
import { GET as repositoryList } from '@/app/api/documents/repository/route'
import { POST as appendDocumentVersion } from '@/app/api/documents/repository/[id]/versions/route'
import { POST as intake } from '@/app/api/cases/intake/route'
import { recordProcedureBinding, recordProceduralFact, computeGrievanceDeadline,voidProceduralFact } from '@/lib/procedural-rules/grievance-procedure'
import { createRuleSource,createRuleSetDraft,transitionRuleSet } from '@/lib/procedural-rules/store'
import { ensureOwnDirectoryProfile } from '@/lib/members/own-directory-profile'
import { adoptGuardedIssuanceRule,type GuardedWithin } from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import { DEFAULT_ISSUANCE_TEMPLATES } from '@/lib/authority/issuance'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { requestIssuanceApproval,issueMandate,acceptInstrument,assignCase } from '@/lib/authority/store/lifecycle'
import { recordApprovalDecision } from '@/lib/authority/store/mutations'
import { POST as escalate } from '@/app/api/cases/[caseId]/escalate/route'
import { caller,resetCaller } from '@/app/api/__tests__/support/with-api-stub'
import { updateClaimStatusById } from '@/lib/workflow-engine'
import { claimDetailQuery } from '@/lib/cases/claim-detail-query'
import { GET as primaryDeadlines,POST as createPrimaryDeadline,PATCH as changePrimaryDeadline } from '@/app/api/cases/[caseId]/deadlines/route'
import { GET as formalDeadlines,POST as createFormalDeadline,PATCH as changeFormalDeadline } from '@/app/api/grievances/[id]/deadlines/route'
import { POST as detectOverdue } from '@/app/api/cron/deadline-overdue/route'
import {POST as assignPrimaryCase} from '@/app/api/cases/[caseId]/assign/route'
import {overrideDeadline} from '@/lib/services/deadline-confirmation-service'
import {GET as formalDetail} from '@/app/api/grievances/[id]/route'
import {assignPrimaryRepresentative} from '@/lib/services/case-access-service'
import {refreshDeadlineRemindersForGrievance,processAssignmentConvergence} from '@/lib/deadline-engine/assignment-sync'
import {discoverDeadlineReminderRecipients} from '@/lib/deadline-engine/recipient-authority'
import { runDeadlineReminderWorker } from '@/lib/deadline-engine/reminder-worker'
import type { DeadlineDeliveryIntent } from '@/lib/deadline-engine/delivery-intent'
import type { FrozenDeadlineDeliveryOutcome } from '@/lib/deadline-engine/email-adapter'
const ORG=randomUUID(),FOREIGN=randomUUID()
const people={clerk:'native-case-clerk-'+randomUUID(),member:'native-case-member-'+randomUUID(),nextHandler:'00000000-0000-4000-8000-'+randomUUID().replaceAll('-','').slice(0,12),officer:randomUUID(),chief:'ffffffff-ffff-4fff-8fff-'+randomUUID().replaceAll('-','').slice(0,12),handler:randomUUID(),president:randomUUID(),vice:randomUUID(),treasurer:randomUUID(),outsider:randomUUID(),administrator:randomUUID()}
const roles:Record<string,string>={clerk:'clerk',member:'member',nextHandler:'steward',officer:'officer',chief:'chief_steward',handler:'steward',president:'president',vice:'vice_president',treasurer:'secretary_treasurer',outsider:'member',administrator:'admin'}
let operator:pg.Client, runtime:ReturnType<typeof postgres>,system:ReturnType<typeof postgres>
let ownedFixture:Awaited<ReturnType<typeof openNativeCanonicalClone>>|undefined,restoreNativeEnvironment:(()=>void)|undefined
let receiver:Server,receiverUrl:string
const effects=new Map<string,{id:string;body:string}>();let requests=0
let receiverHold:Promise<void>|null=null,receiverAccepted:(()=>void)|null=null
let caseId:string,manualCaseId:string,internalId:string,ruleId:string
const actor=(who:keyof typeof people)=>({organizationId:ORG,userId:people[who],caseKind:'claim' as const})
const as=async<T>(who:keyof typeof people,fn:(tx:RLSTx)=>Promise<T>,organizationId=ORG,beforeTransaction?:()=>Promise<void>)=>withNativeCanonicalActor(people[who],organizationId,async binding=>{
  await beforeTransaction?.()
  return drizzle(runtime).transaction(async transaction=>{
    const tx=transaction as unknown as RLSTx;await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`);await installNativeBusinessContext(statement=>tx.execute(statement),binding)
    const priorTx=state.tx,priorActor=state.actor;state.tx=tx;state.actor={userId:people[who],organizationId,role:roles[who],email:`native-actor-${createHash('sha256').update(people[who]).digest('hex').slice(0,24)}@example.test`,firstName:'Synthetic',lastName:who,isSystemAdmin:false}
    try{return await withCanonicalTenantScope(tx,binding,fn)}finally{state.tx=priorTx;state.actor=priorActor}
  })
})
/** Actual committed service transactions under a pre-issued native business binding.
 * Framework/session resolution and owned storage are explicit seams; not served HTTP evidence. */
async function requestAs<T>(who:keyof typeof people,operation:()=>Promise<T>,organizationId=ORG){
  return withNativeCanonicalActor(people[who],organizationId,async binding=>{
    const previous=state.actor,priorBinding=state.requestBinding;
    state.actor={userId:people[who],organizationId,role:roles[who],email:`native-actor-${createHash('sha256').update(people[who]).digest('hex').slice(0,24)}@example.test`,firstName:'Synthetic',lastName:who,isSystemAdmin:false};state.requestBinding=binding;
    declareCaller(who,organizationId);
    try{return await operation()}finally{state.actor=previous;state.requestBinding=priorBinding}
  })
}
/** New contention cases must prepare genuine business sessions before either contender
 * acquires a principal/resource lock. Always call finish in finally to release an unused
 * start gate and close the operation's real transaction/session before another test runs.
 */
async function prepareNativeContender<T>(who: keyof typeof people, operation: (tx: RLSTx) => Promise<T>) {
  let release!: () => void, ready!: () => void;
  const start = new Promise<void>(resolve => { release = resolve; });
  const prepared = new Promise<void>(resolve => { ready = resolve; });
  const result = as(who, operation, ORG, async () => { ready(); await start; });
  await Promise.race([prepared, result.then(() => { throw new Error('A native contender ended before session preparation'); })]);
  return { start: release, result, finish: async () => { release(); await result; } };
}
beforeAll(async()=>{
  if(!process.env.UE_NATIVE_RUNTIME_URL&&process.env.UE_NATIVE_TEMPLATE_URL){ownedFixture=await openNativeCanonicalClone(process.env.UE_NATIVE_TEMPLATE_URL);restoreNativeEnvironment=installNativeCloneEnvironment(ownedFixture)}
  if(!process.env.UE_NATIVE_RUNTIME_URL)throw new Error('Explicit owned canonical database or template required')
  const owner=new URL(process.env.UE_AUTHORITY_COMBINED_URL!);const actionKeys=['UE_NATIVE_RUNTIME_URL','UE_NATIVE_SYSTEM_URL','AUTH_DATABASE_URL','AUTH_SYSTEM_DATABASE_URL'] as const
  const restricted=actionKeys.map(key=>{if(!process.env[key])throw new Error('All four installed restricted native credentials are required');return new URL(process.env[key]!)})
  if(restricted.some(url=>url.host!==owner.host||url.pathname!==owner.pathname||url.username===owner.username||!url.password)||new Set(restricted.map(url=>url.username)).size!==4)throw new Error('Restricted native credentials must be distinct on the same owned clone')
  vi.stubEnv('NAR_SIGNING_SECRET','owned-native-case-procedure-signing-secret-20261129');vi.stubEnv('EVIDENCE_SEAL_KEY','owned-native-case-procedure-evidence-secret-20261129')
  operator=new pg.Client({connectionString:process.env.UE_AUTHORITY_COMBINED_URL});await operator.connect();runtime=postgres(nativeActionUrl('union_eyes_runtime'),{max:3,onnotice:()=>undefined});serializeRawDates(runtime)
  system=postgres(nativeActionUrl('union_eyes_system'),{max:2,onnotice:()=>undefined});serializeRawDates(system)
  state.system=fn=>drizzle(system).transaction(async transaction=>{const tx=transaction as unknown as RLSTx;await tx.execute(sql`SET LOCAL ROLE union_eyes_system`);await tx.execute(sql`SELECT set_config('app.current_user_id','',true),set_config('app.current_org_id','',true)`);const observed=new Proxy(tx,{get(target,key){if(key==='execute')return async(statement:Parameters<RLSTx['execute']>[0])=>{const result=await target.execute(statement);const query=state.systemAuditHold?new PgDialect().sqlToQuery(statement as never):null;if(state.systemAuditHold&&query?.params.includes(`audit_logs:${ORG}`)&&query.sql.includes('pg_advisory_xact_lock')){const hold=state.systemAuditHold;state.systemAuditHold=null;const pid=Number((await target.execute(sql`SELECT pg_backend_pid() pid`))[0].pid);await hold(pid)}return result};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value}});try{return await systemContextStorage.run(observed as never,()=>fn(observed))}catch(error){let e=error as {code?:string;message?:string;routine?:string;cause?:unknown};while(e.cause)e=e.cause as typeof e;console.error('Native SYSTEM failure',{code:e.code,message:e.message,routine:e.routine});throw error}})
  receiver=createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;requests++;const key=String(req.headers['idempotency-key']??'');const previous=effects.get(key);if(previous&&previous.body!==body){res.writeHead(409).end();return}const entry=previous??{id:randomUUID(),body};effects.set(key,entry);receiverAccepted?.();await receiverHold;res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({id:entry.id}))});await new Promise<void>(resolve=>receiver.listen(0,'127.0.0.1',resolve));receiverUrl=`http://127.0.0.1:${(receiver.address() as {port:number}).port}`
  for(const id of [ORG,FOREIGN])await operator.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
    VALUES($1,'Synthetic procedure source qualification',$2,'local','{}',0,'{}',false,0,0,'{"timezone":"America/Toronto"}','{}','active',now(),now(),1)`,[id,'procedure-'+id])
  for(const who of Object.keys(people) as Array<keyof typeof people>)await seedDeclaredCanonicalActor(operator,people[who],ORG,roles[who])
  await seedDeclaredCanonicalActor(operator,people.handler,FOREIGN,'steward')
  await operator.query('UPDATE user_management.users SET email_verified=true WHERE user_id=ANY($1::text[])',[Object.values(people)])
  // Declared module admission data is operational fixture state; no financial features or contract persistence are tested.
  const columns=(await operator.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='org_entitlements'")).rows.map(r=>r.column_name)
  const timeColumns=['created_at','updated_at'].filter(c=>columns.includes(c))
  await operator.query(`INSERT INTO org_entitlements(id,organization_id,feature_key,status,granted_at,current_usage${timeColumns.length?','+timeColumns.join(','):''}) VALUES(gen_random_uuid(),$1,'grievance_case_suite','active',now(),0${timeColumns.map(()=>',now()').join('')})`,[ORG])
  for(const who of ['clerk','member','handler','nextHandler','officer','chief','president','vice','treasurer'] as const)await as(who,tx=>ensureOwnDirectoryProfile(tx,state.actor as never))
},180000)
afterAll(async()=>{await runtime?.end({timeout:5});await system?.end({timeout:5});if(receiver)await new Promise<void>(resolve=>receiver.close(()=>resolve()));await operator?.end();await closeNativeCanonicalSessions();restoreNativeEnvironment?.();await ownedFixture?.dispose();vi.unstubAllEnvs()})
it('lets the actual Clerk submit and reopen their own case through the real handlers without staff or unrelated read authority',async()=>{
  const submit=(who:'clerk'|'member')=>as(who,()=>intake(new Request('https://app.example.test/api/cases/intake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({memberId:people[who],caseType:'safety',priority:'medium',title:'Synthetic Clerk case access qualification',description:'Controlled synthetic case for the actual local Clerk member journey and unrelated-reader refusals.',incidentDate:new Date(Date.now()-86400000).toISOString(),location:'Synthetic fixture location',isAnonymous:false})})))
  const own=await submit('clerk');expect(own.status).toBe(201);const ownId=(await own.json()).claimId;expect(ownId).toBeTruthy()
  const other=await submit('member');expect(other.status).toBe(201);const otherId=(await other.json()).claimId
  const read=(who:'clerk'|'member'|'officer',id:string)=>{
    declareCaller(who)
    // The framework stub has a deliberately small rank table. Resolve its
    // request role using the production normalizer; the actual bound database
    // principal and membership remain Clerk throughout the handler and kernel.
    if(who==='clerk')caller.role=normalizeRole(roles[who])
    return as(who,()=>legacyCaseDetail(new NextRequest('https://app.example.test/api/claims/'+id),{params:{id}}))
  }
  const reopened=await read('clerk',ownId)
  expect(reopened).toMatchObject({data:{claimId:ownId}})
  expect(reopened).not.toHaveProperty('data.internalNotes')
  for(const [who,id] of [['clerk',otherId],['member',ownId],['officer',ownId]] as const){
    expect((await read(who,id) as Response).status).toBe(404)
  }
  const stored=(await operator.query('SELECT member_id,assigned_to,status FROM claims WHERE claim_id=$1',[ownId])).rows[0]
  expect(stored).toEqual({member_id:people.clerk,assigned_to:null,status:'submitted'})
})
it('accepts actual primary member intake, keeps distinct public/internal ids and records unknown applicability without a deadline',async()=>{
  const response=await as('member',()=>intake(new Request('https://app.example.test/api/cases/intake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({memberId:people.member,caseType:'safety',priority:'medium',title:'Synthetic primary procedural qualification',description:'Controlled synthetic case used only to exercise actual primary intake integration.',incidentDate:new Date(Date.now()-86400000).toISOString(),location:'Synthetic fixture location',isAnonymous:false})})))
  expect(response.status).toBe(201);const body=await response.json();caseId=body.claimId;expect(caseId).toBeTruthy()
  const row=(await operator.query('SELECT id::text,claim_id::text,status FROM claims WHERE claim_id=$1',[caseId])).rows[0];internalId=row.id;expect(internalId).not.toBe(caseId);expect(row.status).toBe('submitted')
  expect((await operator.query('SELECT id FROM grievances WHERE id=$1',[caseId])).rows).toHaveLength(0)
  expect((await operator.query("SELECT case_kind,claim_id::text,grievance_id,codes FROM grievance_procedural_exceptions WHERE claim_id=$1",[caseId])).rows).toEqual([expect.objectContaining({case_kind:'claim',claim_id:caseId,grievance_id:null,codes:['missing_matter_fact']})])
  expect((await operator.query('SELECT id FROM claim_deadlines WHERE claim_id=$1',[caseId])).rows).toHaveLength(0)
  const manualResponse=await as('member',()=>intake(new Request('https://app.example.test/api/cases/intake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({memberId:people.member,caseType:'safety',priority:'medium',title:'Synthetic manual-date case with unknown applicability',description:'Controlled primary intake whose legal applicability remains unknown while an operational meeting date is recorded.',incidentDate:new Date(Date.now()-86400000).toISOString(),location:'Synthetic fixture location',isAnonymous:false})})));expect(manualResponse.status).toBe(201);manualCaseId=(await manualResponse.json()).claimId
})
it('assigns that original primary case through actual rule adoption, mandate approval, acceptance and assignCase ceremony',async()=>{
  const within:GuardedWithin=(principal,operation)=>as((Object.keys(people) as Array<keyof typeof people>).find(w=>people[w]===principal.userId)!,tx=>operation(tx,drizzleExecutor(tx)))
  const party={organizationId:ORG,member:actor('member'),officer:actor('officer'),handler:actor('handler'),executives:[actor('president'),actor('vice'),actor('treasurer')] as [ReturnType<typeof actor>,ReturnType<typeof actor>,ReturnType<typeof actor>],classes:[actor('member'),actor('handler'),actor('president')] as [ReturnType<typeof actor>,ReturnType<typeof actor>,ReturnType<typeof actor>]}
  for(const [domain,operation] of [['supervisory','issue'],['case_assignment','issue'],['case_assignment','revoke']] as const){const {rationale:_,...template}=DEFAULT_ISSUANCE_TEMPLATES.find(t=>t.domain===domain&&t.operation===operation)!;await adoptGuardedIssuanceRule(within,party,template)}
  const deps={memberships:activeMembershipSource};const grant={id:randomUUID(),organizationId:ORG,issuerUserId:people.president,holderUserId:people.chief,kind:'supervisory' as const,powers:['read','assign'],scope:{resourceIds:[caseId,manualCaseId]},sourceInstrument:'Owned synthetic procedure adapter qualification only',effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+3600000)}
  const request=await as('president',tx=>requestIssuanceApproval(drizzleExecutor(tx),deps,{...grant,instrumentId:grant.id,namedApproverIds:[people.treasurer]}))
  await as('treasurer',tx=>recordApprovalDecision(drizzleExecutor(tx),deps,{organizationId:ORG,approvalRequestId:request,approverUserId:people.treasurer,decision:'approved'}))
  await as('president',tx=>issueMandate(drizzleExecutor(tx),deps,{...grant,approvalRequestId:request}))
  await as('chief',tx=>acceptInstrument(drizzleExecutor(tx),{organizationId:ORG,instrumentType:'mandate',instrumentId:grant.id,holderUserId:people.chief}))
  await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId,assigneeUserId:people.handler,effectiveAt:grant.effectiveAt,expiresAt:grant.expiresAt}))
  await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:manualCaseId,assigneeUserId:people.handler,effectiveAt:grant.effectiveAt,expiresAt:grant.expiresAt}))
})
it('executes one human-reviewed and adopted synthetic rule from primary facts into the existing primary deadline and actual reminder store',async()=>{
  const source=await as('officer',()=>createRuleSource(ORG,people.officer,{kind:'other',title:'Synthetic qualification policy, no legal rule asserted',edition:'owned fixture 1',language:'en',reference:'Controlled algorithm and adapter qualification only',effectiveFrom:'2026-01-01',effectiveTo:'2030-01-01',supersedesSourceId:null}))
  const draft=await as('officer',()=>createRuleSetDraft(ORG,people.officer,{ruleKey:'synthetic_case_adapter',sourceId:source.id,origin:'human_authored',applicability:{regime:'synthetic_case_adapter',procedureRoute:'individual',employerIds:'*',bargainingGroups:'*',classifications:'*'},effectiveFrom:'2026-01-01',effectiveTo:'2030-01-01',definition:{stages:[{key:'review',level:1,label:'Synthetic review stage',waivable:false,isFinal:true}],transitions:[],clocks:[{key:'synthetic_reply',kind:'other',stageKey:'review',triggerEvent:'recorded_event',receiptMode:'occurrence',days:30,calendar:{mode:'calendar_days',weekendDays:[],holidays:'not_applicable',rollForward:'none'},holidayCalendarKey:null,pausable:true,extension:{permitted:false,mutualAgreementRequired:false,parentParticipationRequired:false,maxTotalCalendarDays:null},sourceClause:'Synthetic fixture only; 30 days has no legal meaning'}],requiredDeterminations:[],distinctDecisionMakerPerLevel:false,workflow:{statusStages:{submitted:'review',under_review:'review',assigned:'review',investigation:'review',filed:'review'},statusClocks:{submitted:[],under_review:['synthetic_reply'],assigned:['synthetic_reply'],investigation:['synthetic_reply'],filed:['synthetic_reply']}}}}))
  ruleId=draft.id;await as('vice',()=>transitionRuleSet(ORG,{userId:people.vice,kind:'human'},draft.id,'reviewed','Synthetic source and behavior reviewed for this disposable fixture only'));await as('administrator',()=>transitionRuleSet(ORG,{userId:people.administrator,kind:'human'},draft.id,'adopted','Synthetic fixture adoption only'))
  const now=new Date();await as('handler',()=>recordProcedureBinding(actor('handler'),caseId,{regime:'synthetic_case_adapter',procedureRoute:'individual',employerRef:null,bargainingGroup:null,classification:null,matterCategory:null,referenceDay:now.toISOString().slice(0,10),determinations:{}}))
  await as('handler',()=>recordProceduralFact(actor('handler'),caseId,'trigger',{event:'recorded_event',occurredAt:now.toISOString(),evidenceRef:'controlled actual runtime fact'}))
  const result=await as('handler',()=>computeGrievanceDeadline(actor('handler'),caseId,'synthetic_reply'));expect(result.status).toBe('computed');if(result.status!=='computed')throw new Error('Primary calculation not computed')
  expect(result.evidence.caseSource).toMatchObject({kind:'claim',publicId:caseId,organizationId:ORG});expect(result.evidence.ruleSet?.id).toBe(ruleId)
  const deadlines=(await operator.query('SELECT claim_id::text,confirmation_status,calculation_provenance FROM claim_deadlines WHERE id=$1',[result.deadlineId])).rows;expect(deadlines).toHaveLength(1);expect(deadlines[0]).toMatchObject({claim_id:caseId,confirmation_status:'SYSTEM_CALCULATED',calculation_provenance:{caseSource:{kind:'claim',publicId:caseId}}})
  expect((await operator.query('SELECT id FROM grievance_deadlines WHERE grievance_id=$1',[caseId])).rows).toHaveLength(0)
  const reminders=(await operator.query('SELECT source_table,organization_id::text,recipient_user_id,status FROM deadline_reminders WHERE source_deadline_id=$1',[result.deadlineId])).rows;expect(reminders.length).toBeGreaterThan(0);expect(reminders.every(r=>r.source_table==='claim_deadlines'&&r.organization_id===ORG&&r.status==='pending')).toBe(true)
})
it('refuses internal id, wrong-model namespace, other tenant and unrelated member without creating another deadline',async()=>{
  await expect(as('handler',()=>computeGrievanceDeadline(actor('handler'),internalId,'synthetic_reply'))).rejects.toMatchObject({code:'NOT_FOUND'})
  await expect(as('handler',()=>computeGrievanceDeadline({...actor('handler'),caseKind:'grievance'},caseId,'synthetic_reply'))).rejects.toMatchObject({code:'NOT_FOUND'})
  await expect(as('handler',()=>computeGrievanceDeadline({...actor('handler'),organizationId:FOREIGN},caseId,'synthetic_reply'),FOREIGN)).rejects.toMatchObject({code:'NOT_FOUND'})
  await expect(as('outsider',()=>computeGrievanceDeadline(actor('outsider'),caseId,'synthetic_reply'))).rejects.toMatchObject({code:'NOT_FOUND'})
  expect((await operator.query('SELECT count(*)::int n FROM claim_deadlines WHERE claim_id=$1',[caseId])).rows[0].n).toBe(1)
})

async function submitControlled(intent:DeadlineDeliveryIntent):Promise<FrozenDeadlineDeliveryOutcome>{
  const response=await fetch(receiverUrl,{method:'POST',headers:{'content-type':'application/json','idempotency-key':intent.idempotencyKey},body:JSON.stringify(intent.mail)})
  if(!response.ok)throw new Error('Controlled receiver refused frozen envelope')
  return{kind:'sent',provider:'resend',providerMessageId:(await response.json()).id}
}
async function manualPastDate(title:string,who:keyof typeof people='handler',forcedId?:string){
  const id=forcedId??randomUUID(),dueDay=new Date(Date.now()-2*86400000).toISOString().slice(0,10)
  const result=await as(who,()=>createPrimaryDeadline(new Request('https://app.example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id,title,dueDay})}),{params:Promise.resolve({caseId:manualCaseId})}))
  expect(result.status).toBe(201)
  expect((await operator.query("SELECT id FROM grievance_procedural_exceptions WHERE case_kind='claim' AND claim_id=$1 AND clock_key='case_applicability' AND status='open'",[manualCaseId])).rows).toHaveLength(1)
  resetCaller();caller.organizationId=ORG;caller.userId=people.handler;caller.role=roles.handler
  const detected=await detectOverdue(new Request('https://app.example.test/api/cron/deadline-overdue',{method:'POST'}) as never)
  expect(detected.status).toBe(200);expect(await detected.json()).toMatchObject({failed:0})
  return id
}
it('uses actual primary manual date and overdue HTTP handlers, then replays lost acknowledgement using the committed exact key with one controlled receiver effect',async()=>{
  const id=await manualPastDate('Controlled recovery deadline')
  const pending=(await operator.query("SELECT id FROM deadline_reminders WHERE source_table='claim_deadlines' AND source_deadline_id=$1 AND reminder_kind='overdue' AND status='pending'",[id])).rows
  expect(pending).toHaveLength(2)
  const first=await runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:async intent=>{await submitControlled(intent);return{kind:'uncertain',provider:'resend',code:'LOST_ACK',message:'Controlled acknowledgement loss after receiver acceptance'}}}})
  expect(first.transientFailures).toBe(1);expect(effects.size).toBe(1)
  const frozen=(await operator.query("SELECT first_dispatch_at,delivery_intent,attempt_count FROM deadline_reminders WHERE source_deadline_id=$1 AND delivery_intent IS NOT NULL",[id])).rows[0]
  expect(frozen.attempt_count).toBe(1);expect(frozen.delivery_intent.mail.to).toBeTruthy()
  await state.system!(()=>refreshDeadlineRemindersForGrievance({organizationId:ORG,grievanceId:manualCaseId,caseKind:'claim',actor:{type:'system',id:'controlled-source-refresh'},correlationId:randomUUID(),reason:'unchanged actual source retry'}))
  expect((await operator.query("SELECT count(*)::int n FROM deadline_reminders WHERE source_deadline_id=$1 AND delivery_intent IS NOT NULL AND status='pending'",[id])).rows[0].n).toBe(1)
  const second=await runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}})
  expect(second.sent).toBe(1);expect(effects.size).toBe(1);expect(requests).toBe(2)
  const settled=(await operator.query("SELECT first_dispatch_at,delivery_intent,attempt_count,status FROM deadline_reminders WHERE source_deadline_id=$1 AND delivery_intent IS NOT NULL",[id])).rows[0]
  expect(settled).toMatchObject({...frozen,attempt_count:2,status:'sent'})
},30000)
it('recovers an actual post-acceptance transaction rollback and expired lease without changing envelope or duplicating receiver effect',async()=>{
  const before=effects.size
  await expect(runDeadlineReminderWorker({maxBatch:1,leaseMs:1500,delivery:{supportsIdempotency:true,submit:submitControlled},afterSubmission:async()=>{throw new Error('Controlled process loss before database settlement')}})).rejects.toThrow('Controlled process loss')
  expect(effects.size).toBe(before+1)
  const row=(await operator.query("SELECT id,delivery_intent,status FROM deadline_reminders WHERE status='claimed' AND delivery_intent IS NOT NULL")).rows[0]
  expect(row.status).toBe('claimed');await delay(1600)
  const recovered=await runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}})
  expect(recovered).toMatchObject({leasesRecovered:1,sent:1});expect(effects.size).toBe(before+1)
  expect((await operator.query('SELECT status,delivery_intent FROM deadline_reminders WHERE id=$1',[row.id])).rows[0]).toEqual({status:'sent',delivery_intent:row.delivery_intent})
},30000)
it('requires reconciliation after uncertain acceptance on a transport without deduplication, and neither worker nor overdue discovery silently retries it',async()=>{
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])
  try{
    const id=await manualPastDate('Controlled nondeduplicating boundary')
    const before=requests
    const result=await runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:false,submit:async intent=>{await submitControlled(intent);return{kind:'uncertain',provider:'resend',code:'LOST_ACK',message:'Controlled nondeduplicating acceptance uncertainty'}}}})
    expect(result.sent).toBe(0);expect(requests).toBe(before+1)
    const failed=(await operator.query("SELECT id FROM deadline_reminders WHERE source_deadline_id=$1 AND status='failed' AND last_error_code='OUTCOME_UNKNOWN_RECONCILE'",[id])).rows
    expect(failed).toHaveLength(1)
    await runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}})
    const discovered=await detectOverdue(new Request('https://app.example.test/api/cron/deadline-overdue',{method:'POST'}) as never);expect(discovered.status).toBe(200)
    expect((await operator.query('SELECT id FROM deadline_reminders WHERE source_deadline_id=$1',[id])).rows).toHaveLength(1);expect(requests).toBe(before+1)
    expect((await operator.query('SELECT status,attempt_count FROM deadline_reminders WHERE id=$1',[failed[0].id])).rows[0]).toEqual({status:'failed',attempt_count:1})
    const readback=await as('handler',()=>primaryDeadlines(new Request('https://app.example.test'),{params:Promise.resolve({caseId:manualCaseId})}));expect((await readback.json()).deadlines.find((row:{id:string})=>row.id===id)).toMatchObject({reminderHoldReason:'delivery_reconciliation_required'})
  }finally{await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])}
},30000)
it('rechecks current canonical recipient standing and refuses a revoked recipient before any network effect',async()=>{
  const id=await manualPastDate('Controlled revocation boundary')
  const first=(await operator.query("SELECT recipient_user_id FROM deadline_reminders WHERE source_deadline_id=$1 AND reminder_kind='overdue' AND status='pending' ORDER BY scheduled_for,id LIMIT 1",[id])).rows[0]
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,first.recipient_user_id])
  const before=requests
  try{const result=await runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}});expect(result.cancelledSkipped).toBe(1);expect(requests).toBe(before)}finally{await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,first.recipient_user_id])}
  await runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}})
},30000)

it('keeps unrelated clock review separate from an affected clock, and exposes an honest per-row hold',async()=>{
  const deadline=(await operator.query("SELECT id FROM claim_deadlines WHERE claim_id=$1 AND deadline_type='procedural:synthetic_reply'",[caseId])).rows[0].id
  await as('handler',()=>computeGrievanceDeadline(actor('handler'),caseId,'unrelated_clock'))
  const eligible=await state.system!(()=>discoverDeadlineReminderRecipients(systemContextStorage.getStore() as unknown as RLSTx,{organizationId:ORG,sourceTable:'claim_deadlines',sourceDeadlineId:deadline})) as {recipients:unknown[]}
  expect(eligible.recipients).toHaveLength(2)
  const extra=await as('handler',()=>recordProceduralFact(actor('handler'),caseId,'trigger',{event:'recorded_event',occurredAt:new Date().toISOString(),evidenceRef:'Controlled conflicting occurrence requires review'}))
  const held=await state.system!(()=>discoverDeadlineReminderRecipients(systemContextStorage.getStore() as unknown as RLSTx,{organizationId:ORG,sourceTable:'claim_deadlines',sourceDeadlineId:deadline})) as {recipients:unknown[];skipped:unknown[]}
  expect(held.recipients).toHaveLength(0);expect(held.skipped).toContainEqual(expect.objectContaining({reason:'PROCEDURAL_REVIEW_REQUIRED'}))
  const answer=await as('handler',()=>primaryDeadlines(new Request('https://app.example.test'),{params:Promise.resolve({caseId})}));expect((await answer.json()).deadlines.find((row:{id:string})=>row.id===deadline)).toMatchObject({canManage:false,reminderHoldReason:'procedural_review_required'})
  await as('handler',()=>voidProceduralFact(actor('handler'),caseId,extra.factId,'Controlled duplicate trigger withdrawn; original source occurrence retained'))
  await as('handler',()=>computeGrievanceDeadline(actor('handler'),caseId,'synthetic_reply'))
})
it('rolls back actual owner reassignment and stale reminder cancellation if its mandatory convergence audit fails',async()=>{
  const future=randomUUID();const created=await as('handler',()=>createPrimaryDeadline(new Request('https://app.example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({id:future,title:'Controlled future operational meeting',dueDay:'2027-01-15'})}),{params:Promise.resolve({caseId:manualCaseId})}));expect(created.status).toBe(201)
  const before=(await operator.query('SELECT id,status,recipient_user_id FROM deadline_reminders WHERE source_deadline_id=$1 ORDER BY id',[future])).rows
  state.failConvergenceAudit=true
  try{await expect(as('chief',tx=>assignPrimaryRepresentative(tx,{organizationId:ORG,grievanceId:manualCaseId,caseKind:'claim',issuerUserId:people.chief,assigneeUserId:people.nextHandler}))).rejects.toThrow('Controlled convergence audit failure')}finally{state.failConvergenceAudit=false}
  expect((await operator.query('SELECT id,status,recipient_user_id FROM deadline_reminders WHERE source_deadline_id=$1 ORDER BY id',[future])).rows).toEqual(before)
  expect((await operator.query("SELECT principal_user_id FROM ue_authority_resource_relationships WHERE organization_id=$1 AND resource_id=$2 AND relation IN('owner','assignee') AND status='active' AND revoked_at IS NULL",[ORG,manualCaseId])).rows).toEqual([{principal_user_id:people.handler}])
  expect((await operator.query("SELECT id FROM deadline_reassignment_convergence WHERE case_kind='claim' AND claim_id=$1",[manualCaseId])).rows).toHaveLength(0)
})
it('commits primary owner change and source-bound durable task atomically, then genuinely SYSTEM-replans the new current owner',async()=>{
  const result=await as('chief',tx=>assignPrimaryRepresentative(tx,{organizationId:ORG,grievanceId:manualCaseId,caseKind:'claim',issuerUserId:people.chief,assigneeUserId:people.nextHandler}))
  expect(result.convergenceTaskId).toBeTruthy()
  expect((await operator.query('SELECT case_kind,claim_id::text,grievance_id,status FROM deadline_reassignment_convergence WHERE id=$1',[result.convergenceTaskId])).rows[0]).toEqual({case_kind:'claim',claim_id:manualCaseId,grievance_id:null,status:'pending'})
  expect((await operator.query("SELECT r.id FROM deadline_reminders r JOIN claim_deadlines d ON d.id=r.source_deadline_id WHERE d.claim_id=$1 AND r.recipient_user_id=$2 AND r.status IN('pending','claimed')",[manualCaseId,people.handler])).rows).toHaveLength(0)
  const converged=await state.system!(()=>processAssignmentConvergence(result.convergenceTaskId!,{type:'system',id:'controlled-primary-convergence'})) as {converged:boolean};expect(converged.converged).toBe(true)
  expect((await operator.query("SELECT r.id FROM deadline_reminders r JOIN claim_deadlines d ON d.id=r.source_deadline_id WHERE d.claim_id=$1 AND r.recipient_user_id=$2 AND r.status='pending'",[manualCaseId,people.nextHandler])).rows.length).toBeGreaterThan(0)
})

function deepest(error:unknown){let cause=error as {code?:string;message?:string;cause?:unknown};while(cause?.cause)cause=cause.cause as typeof cause;return{code:cause?.code??null,message:cause?.message??String(error)}}
async function waitForBlocked(blocker:number,expectedPid?:number){
  for(let i=0;i<100;i++){const rows=(await operator.query("SELECT pid,wait_event,pg_blocking_pids(pid) blockers FROM pg_stat_activity WHERE datname=current_database() AND $1=ANY(pg_blocking_pids(pid))",[blocker])).rows;if(rows.some(row=>expectedPid===undefined||row.pid===expectedPid))return rows;await delay(20)}
  throw new Error('Controlled competing transaction did not reach its actual advisory wait')
}
it('serializes actual primary assignment against a competing live worker using observed exclusive locks and an inverted case/deadline pair',async()=>{
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])
  let releaseBlocker!:()=>void,blockerReady!:()=>void
  const ready=new Promise<void>(resolve=>{blockerReady=resolve}),release=new Promise<void>(resolve=>{releaseBlocker=resolve})
  let blockerPid=0,writerPid=0
  let workerCleanup:Promise<unknown>|undefined,writerCleanup:Promise<unknown>|undefined,blockerCleanup:Promise<unknown>|undefined
  try{
    await runDeadlineReminderWorker({maxBatch:25,delivery:{supportsIdempotency:true,submit:submitControlled}})
    const inverted='00000000-0000-4000-8000-'+randomUUID().replaceAll('-','').slice(0,12)
    expect(manualCaseId>inverted).toBe(true);await manualPastDate('Controlled concurrent assignment deadline','nextHandler',inverted)
    const blocker=state.system!(async tx=>{blockerPid=Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid);await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue.case-mail.principal:${people.nextHandler}`},0))`);blockerReady();await release})
    blockerCleanup=blocker
    await ready
    const worker=runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}}).then(value=>({ok:true as const,value}),error=>({ok:false as const,error:deepest(error)}))
    workerCleanup=worker
    const workerWait=await waitForBlocked(blockerPid)
    let writerStarted!:()=>void;const started=new Promise<void>(resolve=>{writerStarted=resolve})
    const writer=as('chief',async tx=>{writerPid=Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid);writerStarted();return assignPrimaryCase(new Request('https://app.example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({assigneeId:people.handler,reason:'Controlled actual concurrent assignment qualification'})}),{params:Promise.resolve({caseId:manualCaseId})})}).then(async response=>({ok:true as const,status:response.status}),error=>({ok:false as const,error:deepest(error)}))
    writerCleanup=writer
    await started
    const writerWait=await waitForBlocked(blockerPid,writerPid)
    const locks=(await operator.query("SELECT pid,mode,granted,classid::text,objid::text,objsubid,pg_blocking_pids(pid) blockers FROM pg_locks WHERE locktype='advisory' AND pid=ANY($1::int[]) ORDER BY pid,granted,mode,classid,objid",[[blockerPid,writerPid,...workerWait.map(row=>row.pid)]])).rows
    releaseBlocker();await blocker
    const outcomes={worker:await worker,writer:await writer}
    const record={environment:'OWNED_UPGRADED_CANONICAL_CLONE',sourceCaseId:manualCaseId,deadlineId:inverted,caseSortsAfterDeadline:true,blockerPid,writerPid,workerWait,writerWait,locks,outcomes}
    const artifact=JSON.stringify({...record,principals:{issuer:people.chief,outgoing:people.nextHandler,incoming:people.handler}},null,2)+'\n';writeFileSync(proceduralEvidencePath(`ACTUAL_ASSIGNMENT_DISPATCH_LOCK_GRAPH-${process.pid}.json`),artifact);writeFileSync(proceduralEvidencePath('ACTUAL_ASSIGNMENT_DISPATCH_LOCK_GRAPH.json'),artifact)
    expect(outcomes.worker.ok,JSON.stringify(outcomes)).toBe(true)
    expect(outcomes.writer,JSON.stringify(outcomes)).toMatchObject({ok:true,status:200})
  }finally{releaseBlocker?.();await Promise.allSettled([workerCleanup,writerCleanup,blockerCleanup]);await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])}
},30000)

it('holds live dispatch locks through actual receiver acceptance, then lets the assigned recipient reschedule under the real primary confirmation service',async()=>{
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])
  let releaseReceiver!:()=>void,signalAccepted!:()=>void,startWriter!:()=>void,sessionReady!:()=>void
  const accepted=new Promise<void>(resolve=>{signalAccepted=resolve}),start=new Promise<void>(resolve=>{startWriter=resolve}),session=new Promise<void>(resolve=>{sessionReady=resolve})
  let writerCleanup:Promise<unknown>|undefined,workerCleanup:Promise<unknown>|undefined,writerPid=0
  try{
    await runDeadlineReminderWorker({maxBatch:25,delivery:{supportsIdempotency:true,submit:submitControlled}})
    const id=await manualPastDate('Controlled source reschedule race','handler','00000000-0000-4000-8000-'+randomUUID().replaceAll('-','').slice(0,12))
    const before=effects.size
    const writer=as('handler',async tx=>{writerPid=Number((await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0].pid);return overrideDeadline({organizationId:ORG,actorId:people.handler,deadlineId:id,sourceTable:'claim_deadlines',overrideDueDate:'2027-02-01',overrideReason:'Controlled operational meeting moved; no legal timeframe asserted'})},ORG,async()=>{sessionReady();await start})
    writerCleanup=writer;await session
    receiverHold=new Promise<void>(resolve=>{releaseReceiver=resolve});receiverAccepted=signalAccepted
    const worker=runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}});workerCleanup=worker
    await Promise.race([accepted,delay(5000).then(()=>{throw new Error('Controlled receiver did not observe a live dispatch')})]);startWriter()
    let observed:unknown[]=[]
    for(let n=0;n<100;n++){observed=(await operator.query("SELECT pid,wait_event,pg_blocking_pids(pid) blockers FROM pg_stat_activity WHERE datname=current_database() AND pid=$1 AND cardinality(pg_blocking_pids(pid))>0",[writerPid])).rows;if(observed.length)break;await delay(20)}
    expect(observed.length).toBeGreaterThan(0)
    releaseReceiver();receiverHold=null;receiverAccepted=null
    expect(await worker).toMatchObject({sent:1});expect(await writer).not.toBeNull();expect(effects.size).toBe(before+1)
    expect((await operator.query('SELECT confirmation_status,override_due_date=due_date correct_override FROM claim_deadlines WHERE id=$1',[id])).rows[0]).toEqual({confirmation_status:'OVERRIDDEN',correct_override:true})
    writeFileSync(proceduralEvidencePath(`ACTUAL_SOURCE_RESCHEDULE_LOCK_GRAPH-${process.pid}.json`),JSON.stringify({environment:'OWNED_UPGRADED_CANONICAL_CLONE',writerIsActualAssignedRecipient:true,caseId:manualCaseId,deadlineId:id,writerPid,observed,providerEffects:1},null,2)+'\n')
  }finally{startWriter?.();releaseReceiver?.();receiverHold=null;receiverAccepted=null;await Promise.allSettled([writerCleanup,workerCleanup]);await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])}
},30000)
it('keeps canonical contact revocation behind the same live provider boundary and refuses every later dispatch to the revoked address',async()=>{
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])
  const contact=new pg.Client({connectionString:process.env.UE_AUTHORITY_COMBINED_URL});await contact.connect()
  let releaseReceiver!:()=>void,signalAccepted!:()=>void,workerCleanup:Promise<unknown>|undefined,contactCleanup:Promise<unknown>|undefined
  const accepted=new Promise<void>(resolve=>{signalAccepted=resolve})
  try{
    await runDeadlineReminderWorker({maxBatch:25,delivery:{supportsIdempotency:true,submit:submitControlled}})
    const id=await manualPastDate('Controlled canonical contact race')
    const before=effects.size;receiverHold=new Promise<void>(resolve=>{releaseReceiver=resolve});receiverAccepted=signalAccepted
    const worker=runDeadlineReminderWorker({maxBatch:1,delivery:{supportsIdempotency:true,submit:submitControlled}});workerCleanup=worker
    await Promise.race([accepted,delay(5000).then(()=>{throw new Error('Controlled receiver did not observe a live dispatch')})])
    const pid=Number((await contact.query('SELECT pg_backend_pid() pid')).rows[0].pid)
    // Controlled fixture-state mutation through the clone operator exercises the real auth source writer locks;
    // it is not a claim that an application administrator may issue this SQL or impersonate a recipient.
    const revoke=contact.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.handler]);contactCleanup=revoke
    let waiting:unknown[]=[]
    for(let n=0;n<100;n++){waiting=(await operator.query('SELECT pid,pg_blocking_pids(pid) blockers FROM pg_stat_activity WHERE pid=$1 AND cardinality(pg_blocking_pids(pid))>0',[pid])).rows;if(waiting.length)break;await delay(20)}
    expect(waiting.length).toBeGreaterThan(0)

    releaseReceiver();receiverHold=null;receiverAccepted=null
    expect(await worker).toMatchObject({sent:1});await revoke;expect(effects.size).toBe(before+1)
    const later=await runDeadlineReminderWorker({maxBatch:25,delivery:{supportsIdempotency:true,submit:submitControlled}});expect(later.sent).toBe(0);expect(effects.size).toBe(before+1)
    writeFileSync(proceduralEvidencePath(`ACTUAL_CONTACT_REVOKE_LOCK_GRAPH-${process.pid}.json`),JSON.stringify({environment:'OWNED_UPGRADED_CANONICAL_CLONE',fixtureOperatorMutation:true,caseId:manualCaseId,deadlineId:id,waiting,providerEffectsBeforeRevocation:1,providerEffectsAfterRevocation:0},null,2)+'\n')
  }finally{releaseReceiver?.();receiverHold=null;receiverAccepted=null;await Promise.allSettled([workerCleanup,contactCleanup]);await contact.end();await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=ANY($2::text[])',[ORG,[people.member,people.handler]])}
},30000)

it('retains a possibly accepted envelope after restart and refuses replay beyond its injected23-hour retry-window boundary',async()=>{
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])
  try{
    await runDeadlineReminderWorker({maxBatch:25,delivery:{supportsIdempotency:true,submit:submitControlled}})
    const id=await manualPastDate('Controlled retry-window boundary'),before=effects.size
    await expect(runDeadlineReminderWorker({maxBatch:1,leaseMs:1500,delivery:{supportsIdempotency:true,submit:submitControlled},afterSubmission:async()=>{throw new Error('Controlled lost settlement before window test')}})).rejects.toThrow('Controlled lost settlement')
    const frozen=(await operator.query('SELECT id,delivery_intent FROM deadline_reminders WHERE source_deadline_id=$1 AND delivery_intent IS NOT NULL',[id])).rows[0]
    expect(effects.size).toBe(before+1);await delay(1600)
    const reviewed=await runDeadlineReminderWorker({maxBatch:1,now:()=>new Date(Date.now()+24*3600000),delivery:{supportsIdempotency:true,submit:submitControlled}})
    expect(reviewed.sent).toBe(0);expect(effects.size).toBe(before+1)
    expect((await operator.query('SELECT status,last_error_code,delivery_intent FROM deadline_reminders WHERE id=$1',[frozen.id])).rows[0]).toEqual({status:'failed',last_error_code:'PROVIDER_WINDOW_EXPIRED_RECONCILE',delivery_intent:frozen.delivery_intent})
    const detected=await detectOverdue(new Request('https://app.example.test/api/cron/deadline-overdue',{method:'POST'}) as never);expect(detected.status).toBe(200)
    expect((await operator.query('SELECT id FROM deadline_reminders WHERE source_deadline_id=$1',[id])).rows).toHaveLength(1)
    // This is an explicitly injected clock boundary; no claim that24 real hours elapsed is made.
  }finally{await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])}
},30000)

async function referral(who:keyof typeof people='handler',body:Record<string,unknown>={}) {
  resetCaller();caller.organizationId=ORG;caller.userId=people[who];caller.role=roles[who];caller.params={caseId};
  return as(who,()=>escalate(new Request(`https://app.example.test/api/cases/${caseId}/escalate`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}) as never,{params:Promise.resolve({caseId})}))
}
it('rolls back a caught transfer-audit failure without leaving a shadow formal row, mirror, copied facts or changed primary date',async()=>{
  const before=(await operator.query('SELECT status,metadata FROM claims WHERE claim_id=$1',[caseId])).rows[0]
  const dates=(await operator.query('SELECT id,due_date,calculation_provenance FROM claim_deadlines WHERE claim_id=$1',[caseId])).rows
  state.failTransferAudit=true
  try{const result=await referral();expect(result).toBeInstanceOf(Response);expect((result as Response).status).toBe(500)}finally{state.failTransferAudit=false}
  expect((await operator.query('SELECT status,metadata FROM claims WHERE claim_id=$1',[caseId])).rows[0]).toEqual(before)
  expect((await operator.query('SELECT id FROM grievances WHERE id=$1',[caseId])).rows).toHaveLength(0)
  expect((await operator.query('SELECT grievance_mirror_id FROM case_authority_scopes WHERE case_id=$1',[caseId])).rows[0]?.grievance_mirror_id??null).toBeNull()
  expect((await operator.query("SELECT id FROM grievance_procedural_facts WHERE case_kind='grievance' AND grievance_id=$1",[caseId])).rows).toHaveLength(0)
  expect((await operator.query('SELECT id,due_date,calculation_provenance FROM claim_deadlines WHERE claim_id=$1',[caseId])).rows).toEqual(dates)
})
it('refuses an unrelated principal immediate referral without creating any formal parent',async()=>{
  const result=await referral('outsider');expect(result).toBeInstanceOf(Response);expect([403,404]).toContain((result as Response).status)
  expect((await operator.query('SELECT id FROM grievances WHERE id=$1',[caseId])).rows).toHaveLength(0)
})
it('refers a submitted primary case immediately through its existing governed bridge, preserving source provenance and a truthful continuation',async()=>{
  const result=await referral();const body=result instanceof Response?await result.json():result
  expect(result instanceof Response?result.status:200).toBe(200)
  expect(body).toMatchObject({claim:{claimId:caseId,status:'resolved',resolutionOutcome:'escalated_to_grievance'},grievance:{id:caseId,status:'filed'}})
  expect((await operator.query('SELECT id::text FROM claims WHERE claim_id=$1',[caseId])).rows[0].id).toBe(internalId)
  expect((await operator.query('SELECT grievant_id,represented_member_user_id FROM grievances WHERE id=$1',[caseId])).rows[0]).toEqual({grievant_id:null,represented_member_user_id:people.member})
  resetCaller();caller.organizationId=ORG;caller.userId=people.member;caller.role='member';caller.params={id:caseId};const continued=await as('member',()=>formalDetail(new Request('https://app.example.test') as never,{params:Promise.resolve({id:caseId})}));expect(continued.status).toBe(200)
  expect((await operator.query("SELECT case_kind,claim_id::text,grievance_id::text FROM grievance_procedure_bindings WHERE claim_id=$1 OR grievance_id=$1 ORDER BY case_kind",[caseId])).rows).toEqual([{case_kind:'claim',claim_id:caseId,grievance_id:null},{case_kind:'grievance',claim_id:null,grievance_id:caseId}])
  const audit=(await operator.query("SELECT details FROM audit_logs WHERE action='grievance_procedure.formalization.transfer' AND resource_id=$1",[caseId])).rows[0]?.details
  expect(audit).toMatchObject({originalClaimId:caseId,consentTransferred:false,approvalsTransferred:false,confirmationsTransferred:false});expect(audit.facts).toHaveLength(1);expect(audit.facts[0].originalClaimFactId).not.toBe(audit.facts[0].formalFactId)
  const member=await as('member',tx=>tx.execute(claimDetailQuery({userId:people.member,organizationId:ORG,role:'member'},caseId)));expect(member[0]).toMatchObject({formalGrievanceId:caseId,resolutionOutcome:'escalated_to_grievance'})
  expect((await operator.query("SELECT id FROM notification_queue WHERE payload->>'purpose'='case_status_notification_v1' AND payload->>'caseId'=$1",[caseId])).rows).toHaveLength(0)
  expect((await operator.query("SELECT message FROM claim_updates WHERE claim_id=$1 AND metadata->>'event'='formal_grievance_continuation'",[internalId])).rows[0]?.message).toContain('does not settle or close')
})
it('refuses primary reopening or a misleading second closure while the governed formal matter continues',async()=>{
  for(const target of ['under_review','closed'] as const){const result=await as('handler',()=>updateClaimStatusById(caseId,target,people.handler,'Synthetic request must not fork ongoing formal case work'));expect(result.success).toBe(false)}
  await expect(as('handler',()=>computeGrievanceDeadline(actor('handler'),caseId,'synthetic_reply'))).rejects.toMatchObject({code:'CONFLICT'})
  expect((await operator.query('SELECT status FROM claims WHERE claim_id=$1',[caseId])).rows[0].status).toBe('resolved')
  expect((await operator.query('SELECT status FROM grievances WHERE id=$1',[caseId])).rows[0].status).toBe('filed')
})

it('keeps archived primary dates read-only while the formal deadline endpoint addresses the actual formal table',async()=>{
  const primary=await as('handler',()=>primaryDeadlines(new Request('https://app.example.test'),{params:Promise.resolve({caseId})}))
  expect(primary.status).toBe(200);expect(await primary.json()).toMatchObject({sourceKind:'claim',canManage:false,remindersAvailable:false})
  const body={id:randomUUID(),title:'Formal source deadline',dueDay:'2027-01-01'}
  const request=()=>new Request('https://app.example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const denied=await as('handler',()=>createPrimaryDeadline(request(),{params:Promise.resolve({caseId})}));expect(denied.status).toBe(409)
  const accepted=await as('handler',()=>createFormalDeadline(request(),{params:Promise.resolve({id:caseId})}));expect(accepted.status).toBe(201)
  expect((await operator.query('SELECT id FROM claim_deadlines WHERE id=$1',[body.id])).rows).toHaveLength(0)
  expect((await operator.query('SELECT grievance_id::text FROM grievance_deadlines WHERE id=$1',[body.id])).rows).toEqual([{grievance_id:caseId}])
  const formal=await as('handler',()=>formalDeadlines(new Request('https://app.example.test'),{params:Promise.resolve({id:caseId})}));expect(await formal.json()).toMatchObject({sourceKind:'grievance',canManage:true})
})

it('alternates actual primary and formal human override commands in one pooled canonical session without confusing either physical parent',async()=>{
  const primary=(await operator.query("SELECT id FROM claim_deadlines WHERE claim_id=$1 AND deadline_type='ue_case_member_deadline_v1' ORDER BY created_at,id LIMIT 1",[manualCaseId])).rows[0].id
  const formal=(await operator.query("SELECT id FROM grievance_deadlines WHERE grievance_id=$1 AND deadline_type='ue_case_member_deadline_v1' ORDER BY created_at,id LIMIT 1",[caseId])).rows[0].id
  const result=await as('handler',async tx=>{
    const pid=Number((await tx.execute(sql`SELECT pg_backend_pid() pid`))[0].pid)
    const first=await overrideDeadline({organizationId:ORG,actorId:people.handler,deadlineId:formal,sourceTable:'grievance_deadlines',overrideDueDate:'2027-03-10',overrideReason:'Controlled formal operational date decision; no legal timeframe asserted'})
    const second=await overrideDeadline({organizationId:ORG,actorId:people.handler,deadlineId:primary,sourceTable:'claim_deadlines',overrideDueDate:'2027-03-11',overrideReason:'Controlled primary operational date decision; no legal timeframe asserted'})
    const third=await overrideDeadline({organizationId:ORG,actorId:people.handler,deadlineId:formal,sourceTable:'grievance_deadlines',overrideDueDate:'2027-03-10',overrideReason:'Controlled formal date confirmed again after alternate parent command'})
    expect(first).not.toBeNull();expect(second).not.toBeNull();expect(third).not.toBeNull()
    return {pid,endPid:Number((await tx.execute(sql`SELECT pg_backend_pid() pid`))[0].pid)}
  })
  expect(result.pid).toBe(result.endPid)
  expect((await operator.query('SELECT confirmation_status,confirmed_by,override_due_date=due_date correct FROM claim_deadlines WHERE id=$1',[primary])).rows[0]).toEqual({confirmation_status:'OVERRIDDEN',confirmed_by:people.handler,correct:true})
  expect((await operator.query('SELECT confirmation_status,confirmed_by,override_due_date=due_date correct FROM grievance_deadlines WHERE id=$1',[formal])).rows[0]).toEqual({confirmation_status:'OVERRIDDEN',confirmed_by:people.handler,correct:true})
})
it('preserves both physical parent identities and rolls back a human date decision if its mandatory audit fails',async()=>{
  const primary=(await operator.query("SELECT id FROM claim_deadlines WHERE claim_id=$1 AND deadline_type='ue_case_member_deadline_v1' ORDER BY created_at,id LIMIT 1",[manualCaseId])).rows[0].id
  const formal=(await operator.query("SELECT id FROM grievance_deadlines WHERE grievance_id=$1 AND deadline_type='ue_case_member_deadline_v1' ORDER BY created_at,id LIMIT 1",[caseId])).rows[0].id
  for(const source of ['claim_deadlines','grievance_deadlines'] as const){
    const id=source==='claim_deadlines'?primary:formal
    const before=(await operator.query(`SELECT due_date,override_due_date,confirmation_status,confirmed_at,confirmed_by FROM ${source} WHERE id=$1`,[id])).rows[0]
    state.failDeadlineAudit=true
    try{await expect(as('handler',()=>overrideDeadline({organizationId:ORG,actorId:people.handler,deadlineId:id,sourceTable:source,overrideDueDate:'2027-04-01',overrideReason:'Controlled audit-failure rollback qualification'}))).rejects.toThrow('Controlled deadline decision audit failure')}finally{state.failDeadlineAudit=false}
    expect((await operator.query(`SELECT due_date,override_due_date,confirmation_status,confirmed_at,confirmed_by FROM ${source} WHERE id=$1`,[id])).rows[0]).toEqual(before)
    try{await as('handler',tx=>tx.execute(source==='claim_deadlines'?sql`UPDATE claim_deadlines SET claim_id=${caseId}::uuid WHERE id=${id}::uuid`:sql`UPDATE grievance_deadlines SET grievance_id=${manualCaseId}::uuid WHERE id=${id}::uuid`));throw new Error('Physical parent unexpectedly changed')}catch(error){expect(deepest(error).message).toMatch(/PARENT|IMMUTABLE/)}
  }
})

it('completes an explicitly overridden manual date without falsely replacing its recorded human date decision',async()=>{
  const id=randomUUID(),request=(body:unknown,method='POST')=>new Request('https://app.example.test',{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)})
  const context={params:Promise.resolve({caseId:manualCaseId})}
  expect((await as('handler',()=>createPrimaryDeadline(request({id,title:'Controlled fulfilment versus date confirmation',dueDay:'2027-03-18'}),context))).status).toBe(201)
  await as('handler',()=>overrideDeadline({organizationId:ORG,actorId:people.handler,deadlineId:id,sourceTable:'claim_deadlines',overrideDueDate:'2027-03-19',overrideReason:'Controlled recorded date decision retained on completion'}))
  const before=(await operator.query('SELECT confirmation_status,confirmed_at,confirmed_by,override_due_date,override_reason,override_at,override_by FROM claim_deadlines WHERE id=$1',[id])).rows[0]
  const list=await as('handler',()=>primaryDeadlines(new Request('https://app.example.test'),context));const version=(await list.json()).deadlines.find((row:{id:string})=>row.id===id).version
  const completed=await as('handler',()=>changePrimaryDeadline(request({id,version,action:'complete'},'PATCH'),context));expect(completed.status).toBe(200)
  expect((await operator.query('SELECT confirmation_status,confirmed_at,confirmed_by,override_due_date,override_reason,override_at,override_by FROM claim_deadlines WHERE id=$1',[id])).rows[0]).toEqual(before)
  expect((await operator.query('SELECT status FROM claim_deadlines WHERE id=$1',[id])).rows[0].status).toBe('completed')
})

for (const sourceTable of ['claim_deadlines', 'grievance_deadlines'] as const) {
  for (const action of ['complete', 'cancel'] as const) {
    it(`atomically ${action}s ${sourceTable} through its real route, preserves frozen recovery evidence and isolates the other physical source with the same deadline id`, async () => {
      await runDeadlineReminderWorker({ maxBatch: 50, delivery: { supportsIdempotency: true, submit: submitControlled } });
      const id = randomUUID(), primary = sourceTable === 'claim_deadlines';
      const req = (body: unknown, method = 'POST') => new Request('https://app.example.test', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const primaryContext = { params: Promise.resolve({ caseId: manualCaseId }) }, formalContext = { params: Promise.resolve({ id: caseId }) };
      const create = (isPrimary: boolean, dueDay: string) => as('handler', () => isPrimary
        ? createPrimaryDeadline(req({ id, title: 'Controlled source cancellation and retained provider evidence', dueDay }), primaryContext)
        : createFormalDeadline(req({ id, title: 'Controlled source cancellation and retained provider evidence', dueDay }), formalContext));
      expect((await create(primary, new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10))).status).toBe(201);
      expect((await create(!primary, '2027-06-01')).status).toBe(201);
      const otherSource = primary ? 'grievance_deadlines' : 'claim_deadlines';
      const otherBefore = (await operator.query('SELECT * FROM deadline_reminders WHERE source_table=$1 AND source_deadline_id=$2 ORDER BY id', [otherSource, id])).rows;
      expect(otherBefore).toHaveLength(6);
      resetCaller(); caller.organizationId = ORG; caller.userId = people.handler; caller.role = roles.handler;
      expect((await detectOverdue(new Request('https://app.example.test/api/cron/deadline-overdue', { method: 'POST' }) as never)).status).toBe(200);
      const uncertain = await runDeadlineReminderWorker({ maxBatch: 1, delivery: { supportsIdempotency: false, submit: async intent => {
        await submitControlled(intent); return { kind: 'uncertain', provider: 'resend', code: 'LOST_ACK', message: 'Controlled retained uncertainty before source cancellation' };
      } } });
      expect(uncertain.transientFailures).toBe(1);
      await expect(runDeadlineReminderWorker({ maxBatch: 1, delivery: { supportsIdempotency: true, submit: submitControlled },
        afterSubmission: async () => { throw new Error('Controlled source cancellation starts after provider acceptance'); } })).rejects.toThrow('Controlled source cancellation starts');
      const before = (await operator.query('SELECT * FROM deadline_reminders WHERE source_table=$1 AND source_deadline_id=$2 ORDER BY id', [sourceTable, id])).rows;
      expect(before.map(row => row.status).sort()).toEqual(['claimed', 'failed']);
      expect(before.every(row => row.first_dispatch_at && row.delivery_intent)).toBe(true);
      const retained = before.find(row => row.status === 'failed')!;
      const sourceBefore = (await operator.query(`SELECT * FROM ${sourceTable} WHERE id=$1`, [id])).rows[0];
      const auditBefore = (await operator.query('SELECT id FROM deadline_audit_events WHERE source_table=$1 AND source_deadline_id=$2', [sourceTable, id])).rows;
      const list = await as('handler', () => primary ? primaryDeadlines(new Request('https://app.example.test'), primaryContext) : formalDeadlines(new Request('https://app.example.test'), formalContext));
      const version = (await list.json()).deadlines.find((row: { id: string }) => row.id === id).version;
      const change = () => as('handler', () => primary ? changePrimaryDeadline(req({ id, version, action }, 'PATCH'), primaryContext) : changeFormalDeadline(req({ id, version, action }, 'PATCH'), formalContext));
      state.failCancellationAudit = true;
      try { expect((await change()).status).toBe(500); } finally { state.failCancellationAudit = false; }
      expect((await operator.query(`SELECT * FROM ${sourceTable} WHERE id=$1`, [id])).rows[0]).toEqual(sourceBefore);
      expect((await operator.query('SELECT * FROM deadline_reminders WHERE source_table=$1 AND source_deadline_id=$2 ORDER BY id', [sourceTable, id])).rows).toEqual(before);
      expect((await operator.query('SELECT id FROM deadline_audit_events WHERE source_table=$1 AND source_deadline_id=$2', [sourceTable, id])).rows).toEqual(auditBefore);
      expect((await change()).status).toBe(200);
      const after = (await operator.query('SELECT * FROM deadline_reminders WHERE source_table=$1 AND source_deadline_id=$2 ORDER BY id', [sourceTable, id])).rows;
      expect(after.find(row => row.id === retained.id)).toEqual(retained);
      const cancelled = after.find(row => row.id !== retained.id)!;
      expect(cancelled).toMatchObject({ status: 'cancelled', lease_owner: null, lease_expires_at: null,
        first_dispatch_at: before.find(row => row.id === cancelled.id).first_dispatch_at,
        delivery_intent: before.find(row => row.id === cancelled.id).delivery_intent });
      expect((await operator.query('SELECT * FROM deadline_reminders WHERE source_table=$1 AND source_deadline_id=$2 ORDER BY id', [otherSource, id])).rows).toEqual(otherBefore);
      const otherList = await as('handler', () => !primary ? primaryDeadlines(new Request('https://app.example.test'), primaryContext) : formalDeadlines(new Request('https://app.example.test'), formalContext));
      const otherVersion = (await otherList.json()).deadlines.find((row: { id: string }) => row.id === id).version;
      expect((await as('handler', () => !primary ? changePrimaryDeadline(req({ id, version: otherVersion, action }, 'PATCH'), primaryContext) : changeFormalDeadline(req({ id, version: otherVersion, action }, 'PATCH'), formalContext))).status).toBe(200);
      expect((await operator.query('SELECT status FROM deadline_reminders WHERE source_table=$1 AND source_deadline_id=$2', [otherSource, id])).rows.every(row => row.status === 'cancelled')).toBe(true);
      const calls = requests;
      await runDeadlineReminderWorker({ maxBatch: 50, delivery: { supportsIdempotency: true, submit: submitControlled } });
      expect(requests).toBe(calls);
      expect((await operator.query('SELECT status FROM deadline_reminders WHERE id=$1', [retained.id])).rows[0].status).toBe('failed');
    }, 30000);
  }
}

function declareCaller(who: keyof typeof people, organizationId = ORG) {
  resetCaller(); caller.organizationId = organizationId; caller.userId = people[who]; caller.role = roles[who];
}
function patchRequest(body: unknown) { return new NextRequest('https://app.example.test/api/claims/owned', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); }
it('uses the legacy item alias with actual canonical case authority, strict public identity and atomic correction audit', async () => {
  declareCaller('handler');
  const context = { params: Promise.resolve({ id: manualCaseId }) };
  const before = (await operator.query('SELECT priority,description,status,incident_date,claim_type,is_anonymous FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0];
  const accepted = await as('handler', () => legacyCasePatch(patchRequest({ priority: 'critical', description: 'Controlled governed case correction' }), context));
  expect(accepted).toMatchObject({ updated: true, claimId: manualCaseId, statusTransitioned: false });
  expect((await operator.query('SELECT priority,description FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0]).toEqual({ priority: 'critical', description: 'Controlled governed case correction' });
  for (const forbidden of ['incidentDate', 'claimType', 'isAnonymous', 'status', 'assignedTo', 'attachments', 'metadata']) {
    const denied = await as('handler', () => legacyCasePatch(patchRequest({ priority: 'low', [forbidden]: 'forbidden mixed edit' }), context));
    expect((denied as Response).status).toBe(400);
  }
  expect((await operator.query('SELECT status,incident_date,claim_type,is_anonymous FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0]).toEqual({ status: before.status, incident_date: before.incident_date, claim_type: before.claim_type, is_anonymous: before.is_anonymous });
  const number = (await operator.query('SELECT claim_number FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0].claim_number;
  expect((await as('handler', () => legacyCasePatch(patchRequest({ priority: 'low' }), { params: Promise.resolve({ id: number }) })) as Response).status).toBe(400);
  expect((await as('handler', () => legacyCasePatch(patchRequest({ priority: 'low' }), { params: Promise.resolve({ id: internalId }) })) as Response).status).toBe(404);
  declareCaller('officer');
  expect((await as('officer', () => legacyCasePatch(patchRequest({ priority: 'low' }), context)) as Response).status).toBe(404);
  declareCaller('handler', FOREIGN);
  expect((await as('handler', () => legacyCasePatch(patchRequest({ priority: 'low' }), context), FOREIGN) as Response).status).toBe(404);
  declareCaller('handler');
  expect((await as('handler', () => legacyCasePatch(patchRequest({ priority: 'low' }), { params: Promise.resolve({ id: caseId }) })) as Response).status).toBe(409);
  state.failCaseUpdateAudit = true;
  try { expect((await as('handler', () => legacyCasePatch(patchRequest({ priority: 'low' }), context)) as Response).status).toBe(500); }
  finally { state.failCaseUpdateAudit = false; }
  expect((await operator.query('SELECT priority FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0].priority).toBe('critical');
  expect((await as('handler', () => legacyCaseDelete(new NextRequest('https://app.example.test', { method: 'DELETE' }), context)) as Response).status).toBe(409);
  expect((await operator.query('SELECT id FROM claims WHERE claim_id=$1', [manualCaseId])).rows).toHaveLength(1);
});

function uploadRequest(name: string) {
  const form = new FormData(); form.append('file', new File(['Synthetic owned attachment bytes: ' + name], name, { type: 'text/plain' }));
  return new NextRequest('https://app.example.test/api/cases/owned/evidence', { method: 'POST', body: form });
}
it('serializes two actual attachment handlers under canonical locks and retains both current appends', async () => {
  declareCaller('handler');
  const context = { params: Promise.resolve({ caseId: manualCaseId }) };
  const before = (await operator.query('SELECT attachments FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0].attachments ?? [];
  let ready!: () => void, release!: () => void, started!: () => void;
  const uploaded = new Promise<void>(resolve => { ready = resolve; }), held = new Promise<void>(resolve => { release = resolve; });
  const secondStarted = new Promise<void>(resolve => { started = resolve; });
  let firstPid = 0, secondPid = 0;
  const first = await prepareNativeContender('handler', async tx => {
    firstPid = Number((await tx.execute(sql`SELECT pg_backend_pid() pid`))[0].pid);
    return uploadCaseEvidence(uploadRequest('controlled-first.txt'), context);
  });
  const second = await prepareNativeContender('handler', async tx => {
    secondPid = Number((await tx.execute(sql`SELECT pg_backend_pid() pid`))[0].pid); started();
    return uploadCaseEvidence(uploadRequest('controlled-second.txt'), context);
  });
  try {
    state.uploadHook = async () => { ready(); await held; }; first.start();
    await Promise.race([uploaded, first.result.then(() => { throw new Error('First attachment request ended before reaching owned storage'); })]);
    state.uploadHook = null; second.start();
    await Promise.race([secondStarted, second.result.then(() => { throw new Error('Second attachment request ended before its transaction began'); })]);
    const wait = await waitForBlocked(firstPid, secondPid);
    expect(wait.some(row => row.pid === secondPid)).toBe(true);
    release(); const results = await Promise.all([first.result, second.result]);
    for (const result of results) expect(result).toHaveProperty('attachment');
    const after = (await operator.query('SELECT attachments FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0].attachments;
    expect(after).toHaveLength(before.length + 2);
    expect(after.map((attachment: { fileName: string }) => attachment.fileName)).toEqual(expect.arrayContaining(['controlled-first.txt', 'controlled-second.txt']));
    writeFileSync(proceduralEvidencePath(`ACTUAL_ATTACHMENT_LOCK_GRAPH-${process.pid}.json`), JSON.stringify({ environment: 'OWNED_UPGRADED_CANONICAL_CLONE', firstPid, secondPid, wait, bothAppendsPersisted: true, source: 'same actual canonical actor and primary case', storage: 'EXPLICIT_OWNED_BLOB_SCANNER_SEAM' }, null, 2) + '\n');
  } finally { state.uploadHook = null; release(); await Promise.allSettled([first.finish(), second.finish()]); }
}, 30000);
it('preserves attachment bytes and metadata on audit failure, current retention, unrelated authority and archived-primary refusals', async () => {
  declareCaller('handler'); const context = { params: Promise.resolve({ caseId: manualCaseId }) };
  const before = (await operator.query('SELECT attachments,metadata FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0];
  const attachment = before.attachments.find((row: { fileName: string }) => row.fileName === 'controlled-first.txt');
  const deletion = () => new NextRequest('https://app.example.test/api/cases/owned/evidence?fileUrl=' + encodeURIComponent(attachment.url), { method: 'DELETE' });
  const deletedBefore = [...state.deleted];
  state.failAttachmentAudit = true;
  try { expect((await as('handler', () => removeCaseEvidence(deletion(), context)) as Response).status).toBe(500); }
  finally { state.failAttachmentAudit = false; }
  expect((await operator.query('SELECT attachments FROM claims WHERE claim_id=$1', [manualCaseId])).rows[0].attachments).toEqual(before.attachments);
  expect(state.deleted).toEqual(deletedBefore);
  await operator.query("UPDATE claims SET metadata=coalesce(metadata,'{}')||'{\"legalHoldActive\":true}'::jsonb WHERE claim_id=$1", [manualCaseId]);
  try { expect((await as('handler', () => removeCaseEvidence(deletion(), context)) as Response).status).toBe(400); }
  finally { await operator.query('UPDATE claims SET metadata=$2::jsonb WHERE claim_id=$1', [manualCaseId, JSON.stringify(before.metadata)]); }
  expect(state.deleted).toEqual(deletedBefore);
  declareCaller('officer');
  expect((await as('officer', () => removeCaseEvidence(deletion(), context)) as Response).status).toBe(404);
  declareCaller('handler');
  const storedBefore = state.uploaded.length;
  expect((await as('handler', () => uploadCaseEvidence(uploadRequest('archived-refusal.txt'), { params: Promise.resolve({ caseId }) })) as Response).status).toBe(409);
  expect(state.uploaded.length).toBe(storedBefore + 1); // Newly staged owned bytes are retained after the refused DB mutation, never destructively guessed away.
  expect((await operator.query('SELECT attachments FROM claims WHERE claim_id=$1', [caseId])).rows[0].attachments ?? []).toEqual([]);
  declareCaller('member'); const memberUploadBefore = state.uploaded.length;
  expect((await as('member', () => uploadCaseEvidence(uploadRequest('member-current-policy-refusal.txt'), context)) as Response).status).toBe(403);
  expect(state.uploaded.length).toBe(memberUploadBefore);
});

let ownIntakeId: string, ownDocumentId: string, ownVersionId: string;
async function stageOwn(name='controlled-own-original.txt', content=Buffer.from('Synthetic subject-authored evidence; no real member content.')) {
  const form=new FormData();form.append('file',new File([new Uint8Array(content)],name,{type:'text/plain'}));form.append('operation','create_document');form.append('caseId',manualCaseId);
  const result=await requestAs('member',()=>openDocumentIntake(new NextRequest('https://app.example.test/api/documents/intakes',{method:'POST',body:form})));
  expect(result.status).toBe(201);return (await result.json()).data.intakeId as string;
}
const acceptOwn=(intakeId:string,who:keyof typeof people='member',organizationId=ORG,extra:Record<string,unknown>={})=>requestAs(who,()=>uploadCaseEvidence(new NextRequest('https://app.example.test/api/cases/owned/evidence',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({intakeId,...extra})}),{params:Promise.resolve({caseId:manualCaseId})}),organizationId);
it('commits actual canonical member intake before object storage, scans its exact bytes and atomically admits a retained original',async()=>{
  if(!process.env.CLAMAV_URL)throw new Error('Actual scanner URL is required for the own-submission native acceptance family');
  vi.stubEnv('CLAMAV_ENFORCE_IN_TEST','true');vi.stubEnv('CLAMAV_FAIL_OPEN','false');vi.stubEnv('AZURE_STORAGE_ACCOUNT_NAME','owned-native');
  ownIntakeId=await stageOwn();expect(state.ownedIntakeCommitted).toBe(true);
  const result=await acceptOwn(ownIntakeId);expect(result).toMatchObject({attachment:{retained:true,uploadedBy:people.member},replay:false});
  if(result instanceof Response)throw new Error('Actual own acceptance was refused');
  const accepted=CaseSubmissionAnswer.parse({success:true,data:result}).data;ownDocumentId=accepted.attachment.documentId;ownVersionId=accepted.attachment.versionId;
  const source=(await operator.query(`SELECT i.status,i.object_state,i.matter_type,i.matter_id::text,i.principal_user_id,d.uploaded_by,d.document_type,d.privacy_label,
    d.blob_path=i.storage_key same_key,d.sha256=i.content_hash same_hash,d.checksum=i.content_hash same_checksum,d.size_bytes=i.size_bytes same_size,
    v.content_hash=i.content_hash version_hash,l.linked_entity_type,l.linked_entity_id::text,l.linked_by
    FROM document_intakes i JOIN documents d ON d.id=i.accepted_document_id JOIN document_versions v ON v.id=i.accepted_version_id JOIN document_links l ON l.document_id=d.id WHERE i.id=$1`,[ownIntakeId])).rows;
  expect(source).toEqual([expect.objectContaining({status:'accepted',object_state:'attached',matter_type:'primary_case_member_submission_v1',matter_id:manualCaseId,principal_user_id:people.member,uploaded_by:people.member,document_type:'member_submission',privacy_label:'case_restricted',same_key:true,same_hash:true,same_checksum:true,same_size:true,version_hash:true,linked_entity_type:'case',linked_entity_id:manualCaseId,linked_by:people.member})]);
  expect((await operator.query("SELECT action FROM audit_logs WHERE resource_id=$1 AND action='document.case_submission.accept'",[ownDocumentId])).rows).toHaveLength(1);
  const replay=await acceptOwn(ownIntakeId);expect(replay).toMatchObject({replay:true,attachment:{documentId:ownDocumentId,versionId:ownVersionId}});
  expect((await operator.query('SELECT id FROM document_versions WHERE document_id=$1',[ownDocumentId])).rows).toHaveLength(1);
},30000);
it('blocks actual EICAR and scanner connection failure before accepting an original',async()=>{
  const before=(await operator.query('SELECT id FROM documents WHERE organization_id=$1',[ORG])).rows.length;
  const postBytes=(bytes:Uint8Array,name:string)=>{const form=new FormData();form.append('file',new File([Uint8Array.from(bytes)],name,{type:'text/plain'}));form.append('caseId',manualCaseId);return requestAs('member',()=>openDocumentIntake(new NextRequest('https://app.example.test',{method:'POST',body:form})))};
  const eicar=Buffer.from('WDVPIVAlQEFQWzRcUFpYNTQoUF4pN0NDKTd9JEVJQ0FSLVNUQU5EQVJELUFOVElWSVJVUy1URVNULUZJTEUhJEgrSCo=','base64');
  expect((await postBytes(new Uint8Array(eicar),'controlled-eicar-refusal.txt')).status).toBe(400);
  const scanner=process.env.CLAMAV_URL!;vi.stubEnv('CLAMAV_URL','http://127.0.0.1:5087');
  try{expect((await postBytes(new Uint8Array(Buffer.from('Synthetic unavailable scan source')),'controlled-unavailable-refusal.txt')).status).toBe(503)}finally{vi.stubEnv('CLAMAV_URL',scanner)}
  expect((await operator.query('SELECT id FROM documents WHERE organization_id=$1',[ORG])).rows).toHaveLength(before);
  expect((await operator.query("SELECT status,object_state FROM document_intakes WHERE original_filename IN('controlled-eicar-refusal.txt','controlled-unavailable-refusal.txt') AND organization_id=$1 ORDER BY original_filename",[ORG])).rows).toEqual([expect.objectContaining({status:'cancelled'}),expect.objectContaining({status:'cancelled'})]);
},30000);
it('refuses another member, tenant, forged classification and primary internal key before accepting or duplicating the original',async()=>{
  for(const [who,organizationId] of [['outsider',ORG],['handler',FOREIGN]] as const){const denied=await acceptOwn(ownIntakeId,who,organizationId);expect(denied).toBeInstanceOf(Response);expect((denied as Response).status).toBe(404)}
  for(const extra of [{uploadedBy:people.handler},{privacyLabel:'public_internal'},{fileUrl:'https://foreign.invalid/file'},{metadata:{caseSubmission:{}}}]){const denied=await acceptOwn(ownIntakeId,'member',ORG,extra);expect(denied).toBeInstanceOf(Response);expect((denied as Response).status).toBe(400)}
  const actualInternal=(await operator.query('SELECT id::text FROM claims WHERE claim_id=$1',[manualCaseId])).rows[0].id;expect(actualInternal).not.toBe(manualCaseId);
  const form=new FormData();form.append('file',new File(['Synthetic wrong-parent original'],'wrong.txt',{type:'text/plain'}));form.append('caseId',actualInternal);
  expect((await requestAs('member',()=>openDocumentIntake(new NextRequest('https://app.example.test',{method:'POST',body:form})))).status).toBe(404);
  expect((await operator.query('SELECT id FROM documents WHERE id=$1',[ownDocumentId])).rows).toHaveLength(1);
});
it('rolls back a mandatory native acceptance audit failure and preserves the independently staged object and existing case',async()=>{
  const intakeId=await stageOwn('controlled-own-audit-rollback.txt');state.failOwnAudit=true;
  try{const failed=await acceptOwn(intakeId);expect(failed).toBeInstanceOf(Response);expect((failed as Response).status).toBe(500)}finally{state.failOwnAudit=false}
  const row=(await operator.query('SELECT status,accepted_document_id,storage_key FROM document_intakes WHERE id=$1',[intakeId])).rows[0];expect(row).toMatchObject({status:'open',accepted_document_id:null});expect(state.ownObjects.has(row.storage_key)).toBe(true);
  expect((await operator.query("SELECT id FROM documents WHERE filename='controlled-own-audit-rollback.txt' AND organization_id=$1",[ORG])).rows).toHaveLength(0);
  expect((await operator.query('SELECT id FROM claims WHERE claim_id=$1',[manualCaseId])).rows).toHaveLength(1);
  state.failOwnPut=true;try{const form=new FormData();form.append('file',new File(['Synthetic failed store'],'failed-owned.txt',{type:'text/plain'}));form.append('caseId',manualCaseId);expect((await requestAs('member',()=>openDocumentIntake(new NextRequest('https://app.example.test',{method:'POST',body:form})))).status).toBe(502)}finally{state.failOwnPut=false}
});
it('enforces retained creator/version/link identity through real restricted SQL and rejects append mutation of the original',async()=>{
  const mutations=[sql`UPDATE documents SET uploaded_by=${people.handler} WHERE id=${ownDocumentId}::uuid`,sql`UPDATE documents SET privacy_label='public_internal' WHERE id=${ownDocumentId}::uuid`,sql`DELETE FROM documents WHERE id=${ownDocumentId}::uuid`,sql`UPDATE document_versions SET content_hash=${'b'.repeat(64)} WHERE id=${ownVersionId}::uuid`,sql`DELETE FROM document_links WHERE document_id=${ownDocumentId}::uuid`,sql`UPDATE document_intakes SET matter_id=${caseId}::uuid WHERE id=${ownIntakeId}::uuid`];
  for(const statement of mutations)await expect(as('member',tx=>tx.execute(statement))).rejects.toThrow();
  const expansions=[{statement:sql`INSERT INTO document_versions(id,organization_id,document_id,version_no,storage_key,content_hash,uploaded_by) VALUES(${randomUUID()}::uuid,${ORG}::uuid,${ownDocumentId}::uuid,2,${`documents/${ORG}/intake/${randomUUID()}/${'f'.repeat(16)}`},${'c'.repeat(64)},${people.member})`,message:'MEMBER_SUBMISSION_ORIGINAL_RETAINED'},
    {statement:sql`INSERT INTO document_links(id,organization_id,document_id,linked_entity_type,linked_entity_id,linked_by) VALUES(${randomUUID()}::uuid,${ORG}::uuid,${ownDocumentId}::uuid,'case',${caseId}::uuid,${people.member})`,message:'MEMBER_SUBMISSION_ORIGINAL_RETAINED'}];
  for(const expansion of expansions){try{await as('member',tx=>tx.execute(expansion.statement));throw new Error('Retained original expansion unexpectedly succeeded')}catch(error){let cause=error as {code?:string;message?:string;cause?:unknown};while(cause.cause)cause=cause.cause as typeof cause;expect(cause.code).toBe('23514');expect(cause.message).toBe(expansion.message)}}
  const append=await requestAs('handler',()=>appendDocumentVersion(new NextRequest('https://app.example.test',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({intakeId:ownIntakeId})}),{params:{id:ownDocumentId}}));expect([400,404,409]).toContain(append.status);
  expect((await operator.query('SELECT uploaded_by,privacy_label FROM documents WHERE id=$1',[ownDocumentId])).rows[0]).toEqual({uploaded_by:people.member,privacy_label:'case_restricted'});
  expect((await operator.query('SELECT id FROM document_versions WHERE document_id=$1',[ownDocumentId])).rows).toHaveLength(1);
});
it('issues a member read only after exact retained-byte verification and refuses current revocation or foreign authority',async()=>{
  const read=()=>as('member',tx=>issueDocumentDownload(tx,{organizationId:ORG,userId:people.member,documentId:ownDocumentId,isStaff:false,route:'owned-native-submission-proof'}));
  expect(await read()).toMatchObject({kind:'issued'});const count=state.signedOwn.length;
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.member]);
  try{await expect(read()).rejects.toMatchObject({code:'MEMBERSHIP_REQUIRED'})}finally{await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.member])}
  expect(state.signedOwn).toHaveLength(count);
  expect(await as('handler',tx=>issueDocumentDownload(tx,{organizationId:FOREIGN,userId:people.handler,documentId:ownDocumentId,isStaff:true,route:'owned-native-foreign-proof'}),FOREIGN)).toMatchObject({kind:'not_found'});
});
it('orders direct procedural hold behind the worker phase0 audit lock before touching the queue, then refuses the affected dispatch',async()=>{
  const now=new Date(),occurredAt=new Date(now.getTime()-31*86400000).toISOString();
  await as('handler',()=>recordProcedureBinding(actor('handler'),manualCaseId,{regime:'synthetic_case_adapter',procedureRoute:'individual',employerRef:null,bargainingGroup:null,classification:null,matterCategory:null,referenceDay:now.toISOString().slice(0,10),determinations:{}}));
  await as('handler',()=>recordProceduralFact(actor('handler'),manualCaseId,'trigger',{event:'recorded_event',occurredAt,evidenceRef:'Explicit disposable-fixture occurrence for concurrency; no legal timeframe asserted'}));
  const computed=await as('handler',()=>computeGrievanceDeadline(actor('handler'),manualCaseId,'synthetic_reply'));expect(computed.status).toBe('computed');if(computed.status!=='computed')throw new Error('Controlled procedural queue source required');
  const overdue=await detectOverdue(new NextRequest('https://app.example.test/api/cron/deadline-overdue',{method:'POST'}));expect(overdue.status).toBe(200);
  const existing=(await operator.query('SELECT source_id::text,definition,applicability FROM procedural_rule_sets WHERE id=$1',[ruleId])).rows[0];
  const duplicate=await as('officer',()=>createRuleSetDraft(ORG,people.officer,{ruleKey:'synthetic_concurrent_review_ambiguity',sourceId:existing.source_id,origin:'human_authored',applicability:existing.applicability,effectiveFrom:'2026-01-01',effectiveTo:'2030-01-01',definition:existing.definition}));
  await as('vice',()=>transitionRuleSet(ORG,{userId:people.vice,kind:'human'},duplicate.id,'reviewed','Controlled ambiguous synthetic source fixture for review refusal'));
  await as('administrator',()=>transitionRuleSet(ORG,{userId:people.administrator,kind:'human'},duplicate.id,'adopted','Controlled competing fixture rules; no actual agreement/timeframe asserted'));
  let release!:()=>void,signal!:()=>void,workerPid=0,writerPid=0;const held=new Promise<void>(resolve=>{release=resolve}),ready=new Promise<void>(resolve=>{signal=resolve});
  const writer=await prepareNativeContender('handler',async tx=>{writerPid=Number((await tx.execute(sql`SELECT pg_backend_pid() pid`))[0].pid);return computeGrievanceDeadline(actor('handler'),manualCaseId,'synthetic_reply')});
  let worker:Promise<unknown>|undefined;const effectsBefore=effects.size;
  try{
    state.systemAuditHold=async pid=>{workerPid=pid;signal();await held};worker=runDeadlineReminderWorker({maxBatch:25,delivery:{supportsIdempotency:true,submit:submitControlled}});
    await Promise.race([ready,worker.then(()=>{throw new Error('Worker did not expose its actual phase0 audit lock')})]);writer.start();
    for(let n=0;n<100&&!writerPid;n++)await delay(10);
    const wait=await waitForBlocked(workerPid,writerPid);expect(wait.some(row=>row.pid===writerPid)).toBe(true);
    const activity=(await operator.query('SELECT pid,wait_event_type,wait_event,query FROM pg_stat_activity WHERE pid=$1',[writerPid])).rows;expect(activity[0]?.query).toContain('pg_advisory_xact_lock');
    release();expect(await writer.result).toMatchObject({status:'exception'});const settled=await worker;expect(settled).toMatchObject({sent:0});expect(effects.size).toBe(effectsBefore);
    expect((await operator.query("SELECT status FROM deadline_reminders WHERE source_table='claim_deadlines' AND source_deadline_id=$1",[computed.deadlineId])).rows.every(row=>row.status==='cancelled')).toBe(true);
    writeFileSync(proceduralEvidencePath(`ACTUAL_DIRECT_COMPUTE_PHASE0_LOCK_GRAPH-${process.pid}.json`),JSON.stringify({environment:'OWNED_UPGRADED_CANONICAL_CLONE',workerPid,writerPid,wait,activity,providerEffects:0,scope:'direct compute/hold versus actual worker phase0 audit lock',oldSourceDeadlockReproduced:false,notes:'Worker uses SKIP LOCKED; this proves current ordering/outcome, not an invented previous deadlock.'},null,2)+'\n');
  }finally{state.systemAuditHold=null;release?.();await Promise.allSettled([writer.finish(),worker]);await as('administrator',()=>transitionRuleSet(ORG,{userId:people.administrator,kind:'human'},duplicate.id,'retired','Controlled competing source fixture retired; original adopted source preserved'))}
},30000);
function jsonDocumentRequest(body: unknown) { return new NextRequest('https://app.example.test', {method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}) }
async function stageDocumentFile(who:keyof typeof people,name:string,options:{grievanceId?:string;caseId?:string;documentId?:string}={}) {
  const form=new FormData();form.append('file',new File(['Synthetic controlled document bytes: '+name],name,{type:'text/plain'}));
  form.append('operation',options.documentId?'append_version':'create_document');
  for(const [key,value] of Object.entries(options))if(value)form.append(key==='documentId'?'targetDocumentId':key,value);
  const response=await requestAs(who,()=>openDocumentIntake(new NextRequest('https://app.example.test',{method:'POST',body:form})));
  expect(response.status).toBe(201);return (await response.json()).data.intakeId as string;
}
let genericCaseDocumentId:string;
it('admits actual primary staff evidence and generic case evidence through exact intake bytes under current case authority',async()=>{
  const staffIntake=await stageDocumentFile('handler','staff-primary-proof.txt',{caseId:manualCaseId});
  const staff=await acceptOwn(staffIntake,'handler');expect(staff).toMatchObject({attachment:{uploadedBy:people.handler},replay:false});
  const staged=await stageDocumentFile('handler','generic-primary-proof.txt');
  const response=await requestAs('handler',()=>createRepositoryDocument(jsonDocumentRequest({intakeId:staged,title:'Synthetic primary evidence',filename:'ignored-client-name.txt',documentType:'evidence',privacyLabel:'team_confidential',linkedEntityType:'case',linkedEntityId:manualCaseId})));
  expect(response.status).toBe(200);const receipt=(await response.json()).data;genericCaseDocumentId=receipt.id;
  expect(JSON.stringify(receipt)).not.toContain('storageKey');expect(receipt.filename).toBe('generic-primary-proof.txt');
  expect((await operator.query('SELECT l.linked_entity_type,l.linked_entity_id::text,v.content_hash=i.content_hash same_hash,i.status FROM documents d JOIN document_links l ON l.document_id=d.id JOIN document_versions v ON v.document_id=d.id JOIN document_intakes i ON i.accepted_version_id=v.id WHERE d.id=$1',[genericCaseDocumentId])).rows).toEqual([{linked_entity_type:'case',linked_entity_id:manualCaseId,same_hash:true,status:'accepted'}]);
});
it('rejects primary public/internal IDs disguised as another link type without accepting the issued object',async()=>{
  const staged=await stageDocumentFile('handler','wrong-label-proof.txt');const actualInternal=(await operator.query('SELECT id::text FROM claims WHERE claim_id=$1',[manualCaseId])).rows[0].id;
  for(const linkedEntityId of [manualCaseId,actualInternal]){
    const response=await requestAs('handler',()=>createRepositoryDocument(jsonDocumentRequest({intakeId:staged,title:'Disguised case context',filename:'f.txt',documentType:'evidence',privacyLabel:'public_internal',linkedEntityType:'member',linkedEntityId})));
    expect(response.status).toBe(400);
  }
  expect((await operator.query('SELECT status,accepted_document_id FROM document_intakes WHERE id=$1',[staged])).rows).toEqual([{status:'open',accepted_document_id:null}]);
});
it('decides an inherited non-case label naming a case by that case authority in actual metadata, repository listing and download issuance',async()=>{
  // Declare one inherited alias in the disposable fixture only; production writes now refuse this shape. Its identifier names this
  // tenant's case, so the document is a case document: the canonical kernel decides every reader on that case, for and against.
  await operator.query("UPDATE document_links SET linked_entity_type='member' WHERE organization_id=$1 AND document_id=$2",[ORG,genericCaseDocumentId]);
  try{
    const listed=async(who:keyof typeof people)=>{const list=await requestAs(who,()=>repositoryList(new NextRequest('https://app.example.test/api/documents/repository')));expect(list.status).toBe(200);return (await list.json()).data.some((row:{id:string})=>row.id===genericCaseDocumentId)}
    const issue=(who:keyof typeof people)=>as(who,tx=>issueDocumentDownload(tx,{organizationId:ORG,userId:people[who],documentId:genericCaseDocumentId,isStaff:true,route:'owned-native-case-alias-proof'}))
    const refusedRead=await requestAs('nextHandler',()=>repositoryItem(new NextRequest('https://app.example.test'),{params:{id:genericCaseDocumentId}}));expect(refusedRead.status).toBe(403);
    expect(await listed('nextHandler')).toBe(false);
    const signed=state.signedOwn.length;expect(await issue('nextHandler')).toMatchObject({kind:'denied'});expect(state.signedOwn).toHaveLength(signed);
    const read=await requestAs('handler',()=>repositoryItem(new NextRequest('https://app.example.test'),{params:{id:genericCaseDocumentId}}));expect(read.status).toBe(200);
    expect(await listed('handler')).toBe(true);
    expect(await issue('handler')).toMatchObject({kind:'issued'});expect(state.signedOwn).toHaveLength(signed+1);
  }finally{await operator.query("UPDATE document_links SET linked_entity_type='case' WHERE organization_id=$1 AND document_id=$2",[ORG,genericCaseDocumentId])}
});
it('appends actual staff case content through the modify decision, returns a safe receipt and independently reads its version',async()=>{
  const staged=await stageDocumentFile('handler','primary-version-proof.txt',{documentId:genericCaseDocumentId});
  const response=await requestAs('handler',()=>appendDocumentVersion(jsonDocumentRequest({intakeId:staged,expectedVersionNo:1}),{params:{id:genericCaseDocumentId}}));
  expect(response.status).toBe(200);const receipt=(await response.json()).data;expect(receipt).toMatchObject({documentId:genericCaseDocumentId,versionNo:2});expect(receipt).not.toHaveProperty('storageKey');
  const replay=await requestAs('handler',()=>appendDocumentVersion(jsonDocumentRequest({intakeId:staged}),{params:{id:genericCaseDocumentId}}));expect(replay.status).toBe(200);expect((await replay.json()).data).toMatchObject({id:receipt.id,replay:true});
  const read=await requestAs('handler',()=>repositoryItem(new NextRequest('https://app.example.test'),{params:{id:genericCaseDocumentId}}));expect(read.status).toBe(200);const data=(await read.json()).data;
  expect(data.fileUrl).toBe(`/api/documents/${genericCaseDocumentId}/download`);expect(data.versions).toEqual(expect.arrayContaining([expect.objectContaining({id:receipt.id})]));expect(JSON.stringify(data)).not.toContain('/intake/');
});
it('rolls back an actual case version, current-file metadata and intake acceptance after mandatory audit failure',async()=>{
  const staged=await stageDocumentFile('handler','version-audit-rollback.txt',{documentId:genericCaseDocumentId});
  const before=(await operator.query('SELECT file_url,blob_path,sha256 FROM documents WHERE id=$1',[genericCaseDocumentId])).rows;
  state.failDocumentAudit=true;try{const response=await requestAs('handler',()=>appendDocumentVersion(jsonDocumentRequest({intakeId:staged,expectedVersionNo:2}),{params:{id:genericCaseDocumentId}}));expect(response.status).toBe(500)}finally{state.failDocumentAudit=false}
  expect((await operator.query('SELECT file_url,blob_path,sha256 FROM documents WHERE id=$1',[genericCaseDocumentId])).rows).toEqual(before);
  expect((await operator.query('SELECT id FROM document_versions WHERE document_id=$1',[genericCaseDocumentId])).rows).toHaveLength(2);
  expect((await operator.query('SELECT status,accepted_version_id FROM document_intakes WHERE id=$1',[staged])).rows).toEqual([{status:'open',accepted_version_id:null}]);
});
it('retains the original member download and verified formal view after governed referral, while archived-primary submission stays refused',async()=>{
  const now=new Date();await as('handler',()=>recordProcedureBinding(actor('handler'),manualCaseId,{regime:'synthetic_case_adapter',procedureRoute:'individual',employerRef:null,bargainingGroup:null,classification:null,matterCategory:null,referenceDay:now.toISOString().slice(0,10),determinations:{}}));
  await as('handler',()=>computeGrievanceDeadline(actor('handler'),manualCaseId,'synthetic_reply'));
  declareCaller('handler');const result=await as('handler',()=>escalate(new NextRequest('https://app.example.test',{method:'POST',headers:{'content-type':'application/json'},body:'{}'}),{params:Promise.resolve({caseId:manualCaseId})}));expect(result).toMatchObject({claim:{resolutionOutcome:'escalated_to_grievance'},grievance:{id:manualCaseId}});
  expect(await as('member',tx=>issueDocumentDownload(tx,{organizationId:ORG,userId:people.member,documentId:ownDocumentId,isStaff:false,route:'owned-native-archived-primary-proof'}))).toMatchObject({kind:'issued'});
  const list=await requestAs('handler',()=>repositoryList(new NextRequest(`https://app.example.test/api/documents/repository?linkedCase=${manualCaseId}`)));expect(list.status).toBe(200);expect((await list.json()).data).toEqual(expect.arrayContaining([expect.objectContaining({id:ownDocumentId})]));
  const replay=await acceptOwn(ownIntakeId);expect(replay).toMatchObject({replay:true,attachment:{documentId:ownDocumentId}});
  const form=new FormData();form.append('file',new File(['New archived write must fail'],'archived-own-refusal.txt',{type:'text/plain'}));form.append('caseId',manualCaseId);expect([403,404,409]).toContain((await requestAs('member',()=>openDocumentIntake(new NextRequest('https://app.example.test',{method:'POST',body:form})))).status);
  expect((await operator.query('SELECT linked_entity_type,linked_entity_id::text FROM document_links WHERE document_id=$1',[ownDocumentId])).rows).toEqual([{linked_entity_type:'case',linked_entity_id:manualCaseId}]);
});

let formalEvidenceId:string,formalEvidenceIntake:string;
const formalInput=(intakeId:string)=>({intakeId,title:'Synthetic formal evidence',documentType:'evidence',privacyLabel:'team_confidential'});
it('accepts a genuine formal-case-bound file under the restricted actor, replays exactly once, and reads its canonical document ID',async()=>{
  formalEvidenceIntake=await stageDocumentFile('handler','formal-source-proof.txt',{grievanceId:manualCaseId});
  const response=await requestAs('handler',()=>acceptFormalDocument(jsonDocumentRequest(formalInput(formalEvidenceIntake)),{params:{id:manualCaseId}}));expect(response.status).toBe(200);
  const receipt=(await response.json()).data;formalEvidenceId=receipt.documentId;expect(receipt).toMatchObject({grievanceId:manualCaseId,replay:false});
  expect((await operator.query('SELECT d.blob_path=i.storage_key same_key,d.sha256=i.content_hash same_hash,v.content_hash=i.content_hash version_hash,l.linked_entity_id::text FROM document_intakes i JOIN documents d ON d.id=i.accepted_document_id JOIN document_versions v ON v.id=i.accepted_version_id JOIN document_links l ON l.document_id=d.id WHERE i.id=$1',[formalEvidenceIntake])).rows).toEqual([{same_key:true,same_hash:true,version_hash:true,linked_entity_id:manualCaseId}]);
  const replay=await requestAs('handler',()=>acceptFormalDocument(jsonDocumentRequest(formalInput(formalEvidenceIntake)),{params:{id:manualCaseId}}));expect(replay.status).toBe(200);expect((await replay.json()).data).toMatchObject({...receipt,replay:true});
  expect((await operator.query('SELECT id FROM document_versions WHERE document_id=$1',[formalEvidenceId])).rows).toHaveLength(1);
  expect((await operator.query("SELECT action FROM audit_logs WHERE resource_id=$1 AND action='grievance.document_upload'",[formalEvidenceId])).rows).toHaveLength(1);
  declareCaller('handler');const read=await as('handler',()=>formalDetail(new NextRequest('https://app.example.test'),{params:{id:manualCaseId}}));expect(read.status).toBe(200);
  const doc=(await read.json()).data.governedDocuments.find((row:{id:string})=>row.id===formalEvidenceId);expect(doc).toMatchObject({id:formalEvidenceId,fileUrl:`/api/documents/${formalEvidenceId}/download`});
});
it('refuses foreign, unrelated, primary-namespace and mixed URL formal acceptance without adding documents',async()=>{
  const count=(await operator.query('SELECT id FROM documents WHERE organization_id=$1',[ORG])).rows.length;
  for(const [who,org] of [['outsider',ORG],['handler',FOREIGN]] as const){const response=await requestAs(who,()=>acceptFormalDocument(jsonDocumentRequest(formalInput(formalEvidenceIntake)),{params:{id:manualCaseId}}),org);expect([403,404]).toContain(response.status)}
  const response=await requestAs('handler',()=>acceptFormalDocument(jsonDocumentRequest({...formalInput(formalEvidenceIntake),fileUrl:'https://caller.invalid/file'}),{params:{id:manualCaseId}}));expect(response.status).toBe(400);
  expect((await operator.query('SELECT id FROM documents WHERE organization_id=$1',[ORG])).rows).toHaveLength(count);
});
it('rolls back formal document/version/link/event and intake acceptance after an actual mandatory audit failure',async()=>{
  const staged=await stageDocumentFile('handler','formal-audit-rollback.txt',{grievanceId:manualCaseId});
  state.failDocumentAudit=true;try{const response=await requestAs('handler',()=>acceptFormalDocument(jsonDocumentRequest(formalInput(staged)),{params:{id:manualCaseId}}));expect(response.status).toBe(500)}finally{state.failDocumentAudit=false}
  expect((await operator.query('SELECT status,accepted_document_id,accepted_version_id FROM document_intakes WHERE id=$1',[staged])).rows).toEqual([{status:'open',accepted_document_id:null,accepted_version_id:null}]);
  expect((await operator.query("SELECT id FROM documents WHERE organization_id=$1 AND filename='formal-audit-rollback.txt'",[ORG])).rows).toHaveLength(0);
});
it('denies revoked membership on formal replay and an unrelated member relabel without changing classification',async()=>{
  await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.handler]);
  try{await expect(requestAs('handler',()=>acceptFormalDocument(jsonDocumentRequest(formalInput(formalEvidenceIntake)),{params:{id:manualCaseId}}))).rejects.toMatchObject({code:'MEMBERSHIP_REQUIRED'})}finally{await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.handler])}
  const response=await requestAs('outsider',()=>relabelDocument(new NextRequest('https://app.example.test',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({privacyLabel:'public_internal'})}),{params:{id:formalEvidenceId}}));expect([403,404]).toContain(response.status);
  expect((await operator.query('SELECT privacy_label FROM documents WHERE id=$1',[formalEvidenceId])).rows).toEqual([{privacy_label:'team_confidential'}]);
});

it('changes a formal label under actual current primary-owner authority and rolls it back if its mandatory audit fails',async()=>{
  const change=(privacyLabel:string)=>requestAs('handler',()=>relabelDocument(new NextRequest('https://app.example.test',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({privacyLabel})}),{params:{id:formalEvidenceId}}));
  const response=await change('case_restricted');expect(response.status).toBe(200);const receipt=(await response.json()).data;
  expect(receipt).toMatchObject({id:formalEvidenceId,privacyLabel:'case_restricted'});expect(receipt).not.toHaveProperty('fileUrl');
  state.failDocumentAudit=true;try{expect((await change('public_internal')).status).toBe(500)}finally{state.failDocumentAudit=false}
  expect((await operator.query('SELECT privacy_label FROM documents WHERE id=$1',[formalEvidenceId])).rows).toEqual([{privacy_label:'case_restricted'}]);
  expect((await operator.query("SELECT action FROM audit_logs WHERE resource_id=$1 AND action='document.label_change'",[formalEvidenceId])).rows).toHaveLength(1);
  expect((await change('team_confidential')).status).toBe(200);
});

it('holds an ordinary document classification through actual signing, then applies its committed stricter label to the next reader',async()=>{
  const intakeId=await stageDocumentFile('handler','ordinary-classification-race.txt');
  const created=await requestAs('handler',()=>createRepositoryDocument(jsonDocumentRequest({intakeId,title:'Synthetic ordinary document',filename:'f.txt',documentType:'evidence',privacyLabel:'public_internal'})));expect(created.status).toBe(200);const documentId=(await created.json()).data.id as string;
  let release!:()=>void,signal!:()=>void,readerPid=0,writerPid=0;const held=new Promise<void>(resolve=>{release=resolve}),ready=new Promise<void>(resolve=>{signal=resolve});
  const writer=await prepareNativeContender('handler',async tx=>{writerPid=Number((await tx.execute(sql`SELECT pg_backend_pid() pid`))[0].pid);declareCaller('handler');return relabelDocument(new NextRequest('https://app.example.test',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({privacyLabel:'privileged'})}),{params:{id:documentId}})});
  let reader:Promise<unknown>|undefined;
  try{
    state.signHook=async()=>{signal();await held};reader=as('member',async tx=>{readerPid=Number((await tx.execute(sql`SELECT pg_backend_pid() pid`))[0].pid);return issueDocumentDownload(tx,{organizationId:ORG,userId:people.member,documentId,isStaff:false,route:'owned-native-ordinary-classification-race'})});
    await Promise.race([ready,reader.then(()=>{throw new Error('Reader did not reach actual signing boundary')})]);writer.start();
    for(let n=0;n<100&&!writerPid;n++)await delay(10);
    expect((await waitForBlocked(readerPid,writerPid)).some(row=>row.pid===writerPid)).toBe(true);
    release();expect(await reader).toMatchObject({kind:'issued'});expect((await writer.result).status).toBe(200);
    state.signHook=null;const signed=state.signedOwn.length;
    expect(await as('member',tx=>issueDocumentDownload(tx,{organizationId:ORG,userId:people.member,documentId,isStaff:false,route:'owned-native-ordinary-after-relabel'}))).toMatchObject({kind:'denied'});expect(state.signedOwn).toHaveLength(signed);
  }finally{state.signHook=null;release?.();await Promise.allSettled([reader,writer.finish()])}
},30000);

it('creates primary and formal deadlines with the same source-local UUID through real typed actors while preserving reminder and audit idempotency',async()=>{
  // This final regression owns both cases, so its pending rows cannot affect earlier worker/count assertions.
  const providerRequestsBefore=requests
  const openIsolatedCase=async(label:string)=>as('member',async()=>{
    const response=await intake(new Request('https://app.example.test/api/cases/intake',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({memberId:people.member,caseType:'safety',priority:'medium',title:label,description:'Controlled independently owned deadline namespace regression '+randomUUID(),incidentDate:new Date(Date.now()-86400000).toISOString(),location:'Synthetic owned namespace fixture',isAnonymous:false})}))
    expect(response.status).toBe(201);const publicId:unknown=(await response.json()).claimId
    if(typeof publicId!=='string')throw new Error('Real member intake public case ID required')
    expect(publicId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);return publicId
  })
  const isolatedPrimaryCaseId=await openIsolatedCase('Owned primary deadline namespace case')
  const isolatedFormalCaseId=await openIsolatedCase('Owned formal deadline namespace case')
  expect(isolatedPrimaryCaseId).not.toBe(isolatedFormalCaseId)
  // Reuse the genuine active source rules, then obtain a NEW mandate scoped only to these NEW cases.
  const deps={memberships:activeMembershipSource},mandateId=randomUUID()
  const grant={id:mandateId,organizationId:ORG,issuerUserId:people.president,holderUserId:people.chief,kind:'supervisory' as const,powers:['read','assign'] as const,scope:{resourceIds:[isolatedPrimaryCaseId,isolatedFormalCaseId]},sourceInstrument:'Owned final deadline namespace fixture '+mandateId,effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+3600000)}
  const approvalRequestId=await as('president',tx=>requestIssuanceApproval(drizzleExecutor(tx),deps,{...grant,instrumentId:mandateId,namedApproverIds:[people.treasurer]}))
  await as('treasurer',tx=>recordApprovalDecision(drizzleExecutor(tx),deps,{organizationId:ORG,approvalRequestId,approverUserId:people.treasurer,decision:'approved'}))
  await as('president',tx=>issueMandate(drizzleExecutor(tx),deps,{...grant,approvalRequestId}))
  await as('chief',tx=>acceptInstrument(drizzleExecutor(tx),{organizationId:ORG,instrumentType:'mandate',instrumentId:mandateId,holderUserId:people.chief}))
  for(const id of [isolatedPrimaryCaseId,isolatedFormalCaseId])await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:id,assigneeUserId:people.handler,effectiveAt:grant.effectiveAt,expiresAt:grant.expiresAt}))
  // This organization holds an adopted procedural rule, so a case records its procedural applicability, and the occurrence its
  // filing clocks run from, before it proceeds.
  await as('handler',()=>recordProcedureBinding(actor('handler'),isolatedFormalCaseId,{regime:'synthetic_case_adapter',procedureRoute:'individual',employerRef:null,bargainingGroup:null,classification:null,matterCategory:null,referenceDay:new Date().toISOString().slice(0,10),determinations:{}}))
  await as('handler',()=>recordProceduralFact(actor('handler'),isolatedFormalCaseId,'trigger',{event:'recorded_event',occurredAt:new Date(Date.now()-86400000).toISOString(),evidenceRef:'Explicit disposable-fixture occurrence for the owned deadline namespace regression; no legal timeframe asserted'}))
  declareCaller('handler');caller.params={caseId:isolatedFormalCaseId}
  const escalated=await as('handler',()=>escalate(new Request('https://app.example.test/api/cases/'+isolatedFormalCaseId+'/escalate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({})})as never,{params:Promise.resolve({caseId:isolatedFormalCaseId})}))
  const escalationBody=escalated instanceof Response?await escalated.json():escalated
  expect(escalated instanceof Response?escalated.status:200).toBe(200)
  expect(escalationBody).toMatchObject({claim:{claimId:isolatedFormalCaseId,status:'resolved',resolutionOutcome:'escalated_to_grievance'},grievance:{id:isolatedFormalCaseId,status:'filed'}})
  expect((await operator.query('SELECT status FROM claims WHERE claim_id=$1',[isolatedPrimaryCaseId])).rows[0].status).toBe('submitted')
  const sourceGeometry=JSON.parse(readFileSync(new URL('../auth/current-table-geometry-contract.json',import.meta.url),'utf8')) as TableGeometrySourceArtifact
  const table=sourceGeometry.tables.find(row=>row.schema==='public'&&row.table==='deadline_reminders')
  if(!table)throw new Error('Source-owned deadline reminder geometry required')
  const columns=['organization_id','source_table','source_deadline_id','recipient_email_hash','offset_days','reminder_kind']
  const sourceArbiters=table.indexes.filter(index=>{
    const keys=index.keys as Array<{column?:unknown;include?:unknown}>|undefined
    return index.unique===true&&index.valid===true&&index.ready===true&&index.live===true&&index.nullsNotDistinct===false&&
      index.predicate==="(status = 'pending'::text)"&&Array.isArray(keys)&&
      JSON.stringify(keys.filter(key=>!key.include).map(key=>key.column))===JSON.stringify(columns)
  })
  expect(sourceArbiters).toHaveLength(1)
  const sourceIndex=sourceArbiters[0].name
  if(typeof sourceIndex!=='string'||!sourceIndex.startsWith('public.'))throw new Error('Source-owned qualified pending index required')
  const installed=(await operator.query<{name:string;unique_flag:boolean;valid:boolean;ready:boolean;nulls_not_distinct:boolean;definition:string;predicate:string}>(`SELECT c.relname name,i.indisunique unique_flag,i.indisvalid valid,i.indisready ready,i.indnullsnotdistinct nulls_not_distinct,pg_get_indexdef(i.indexrelid) definition,pg_get_expr(i.indpred,i.indrelid) predicate
    FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=$1`,[sourceIndex.slice('public.'.length)])).rows
  expect(installed).toHaveLength(1);expect(installed[0]).toMatchObject({unique_flag:true,valid:true,ready:true,nulls_not_distinct:false,predicate:sourceArbiters[0].predicate})
  expect(installed[0].definition).toContain('(organization_id, source_table, source_deadline_id, recipient_email_hash, offset_days, reminder_kind)')
  expect((await operator.query("SELECT to_regclass('public.ue_v2_deadline_reminders_deadline_remind_b3dba5d3910d')::text obsolete")).rows).toEqual([{obsolete:null}])
  const shared=randomUUID(),dueDay=new Date(Date.now()+30*86400000).toISOString().slice(0,10)
  const create=(source:'claim_deadlines'|'grievance_deadlines',title:string)=>as('handler',async tx=>{
    const liveActor=await getCaseActor()
    expect(liveActor).toMatchObject({userId:people.handler,organizationId:ORG,role:'steward'})
    const input=CreateCaseDeadline.parse({id:shared,title,dueDay})
    return createCaseDeadline(tx,{...liveActor,caseKind:source==='claim_deadlines'?'claim':'grievance'},source==='claim_deadlines'?isolatedPrimaryCaseId:isolatedFormalCaseId,input)
  })
  const primary=await create('claim_deadlines','Controlled source-local primary deadline'),formal=await create('grievance_deadlines','Controlled source-local formal deadline')
  expect(primary.created).toBe(true);expect(formal.created).toBe(true);expect(primary.deadline.id).toBe(shared);expect(formal.deadline.id).toBe(shared)
  expect((await operator.query('SELECT claim_id::text FROM claim_deadlines WHERE id=$1',[shared])).rows).toEqual([{claim_id:isolatedPrimaryCaseId}])
  expect((await operator.query('SELECT grievance_id::text FROM grievance_deadlines WHERE id=$1',[shared])).rows).toEqual([{grievance_id:isolatedFormalCaseId}])
  const reminders=(await operator.query<{source_table:string;recipient_email_hash:string;offset_days:number;reminder_kind:string;issued:boolean}>(`SELECT source_table,recipient_email_hash,offset_days,reminder_kind,authority_capability IS NOT NULL issued FROM deadline_reminders WHERE organization_id=$1 AND source_deadline_id=$2 AND status='pending' ORDER BY source_table,recipient_email_hash,offset_days,reminder_kind`,[ORG,shared])).rows
  const left=reminders.filter(row=>row.source_table==='claim_deadlines'),right=reminders.filter(row=>row.source_table==='grievance_deadlines')
  expect(left.length).toBeGreaterThan(0);expect(right.length).toBeGreaterThan(0);expect(reminders.every(row=>row.issued)).toBe(true)
  expect(left.some(a=>right.some(b=>a.recipient_email_hash===b.recipient_email_hash&&a.offset_days===b.offset_days&&a.reminder_kind===b.reminder_kind))).toBe(true)
  const snapshot=async()=>({
    primary:(await operator.query('SELECT to_jsonb(t) row FROM claim_deadlines t WHERE id=$1',[shared])).rows,
    formal:(await operator.query('SELECT to_jsonb(t) row FROM grievance_deadlines t WHERE id=$1',[shared])).rows,
    reminders:(await operator.query('SELECT to_jsonb(t) row FROM deadline_reminders t WHERE organization_id=$1 AND source_deadline_id=$2 ORDER BY id',[ORG,shared])).rows,
    deadlineAudit:(await operator.query('SELECT to_jsonb(t) row FROM deadline_audit_events t WHERE organization_id=$1 AND source_deadline_id=$2 ORDER BY id',[ORG,shared])).rows,
    canonicalAudit:(await operator.query('SELECT to_jsonb(t) row FROM audit_logs t WHERE organization_id=$1 AND resource_id=$2::text ORDER BY id',[ORG,shared])).rows,
  })
  const before=await snapshot();expect(before.deadlineAudit.length).toBeGreaterThan(0);expect(before.canonicalAudit.length).toBeGreaterThan(0)
  expect((await create('claim_deadlines','Controlled source-local primary deadline')).created).toBe(false)
  expect((await create('grievance_deadlines','Controlled source-local formal deadline')).created).toBe(false)
  expect(await snapshot()).toEqual(before);expect(requests).toBe(providerRequestsBefore)
})
