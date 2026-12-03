/** Restricted LOGIN proof on an owned canonical clone upgraded by the exact117 constructor.
 * People/formal source rows are declared fixture inputs. Actual sessions, self-directory
 * projection, rule adoption, mandate/assignment ceremony and reconciliation services are real.
 * No served HTTP, institution adoption, staging or external-provider claim. */
import {randomUUID} from 'node:crypto'
import pg from 'pg'
import postgres from 'postgres'
import {drizzle} from 'drizzle-orm/postgres-js'
import {sql} from 'drizzle-orm'
import {beforeAll,afterAll,it,expect,vi} from 'vitest'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {withCanonicalTenantScope} from '@/lib/db/canonical-transaction-scope'
import {nativeActionUrl,withNativeCanonicalActor,installNativeBusinessContext,closeNativeCanonicalSessions} from '@/scripts/runtime/native-canonical-fixture'
import {seedDeclaredCanonicalActor} from './native-declared-actor'
import {serializeRawDates} from '@/db/driver-dates'
import {UserRole} from '@/lib/auth/roles'
import {ensureOwnDirectoryProfile} from '@/lib/members/own-directory-profile'
import {drizzleExecutor} from '@/lib/authority/store/route-adapter'
import {activeMembershipSource} from '@/lib/authority/store/active-membership-source'
import {adoptGuardedIssuanceRule,type GuardedWithin} from '@/scripts/bootstrap-v2/runtime-guarded-case-fixtures'
import {DEFAULT_ISSUANCE_TEMPLATES} from '@/lib/authority/issuance'
import {requestIssuanceApproval,issueMandate,acceptInstrument,assignCase} from '@/lib/authority/store/lifecycle'
import {recordApprovalDecision,insertRecusal} from '@/lib/authority/store/mutations'
import {appendCasePersonReviewIn,readCasePersonReviewsIn,readMemberIdentityReviewQueueIn,readCasePersonReceiptIn} from '@/lib/authority/store/case-person-review'
import {CASE_PERSON_REVIEW_OPERATION,casePersonReviewKey,type CasePersonReviewReceipt,type CasePersonReviewInput,type CasePersonReviewRecord} from '@/lib/authority/case-person-review-contract'
import {FORMAL_PERSON_IDENTITY_CATALOG_QUERY,FORMAL_PERSON_SOURCE_CATALOG_QUERY,FORMAL_PERSON_READ_CATALOG_QUERY,formalPersonIdentityViolations,formalPersonSourceViolations,formalPersonReadViolations} from '@/db/auth/formal-person-identity'
const injection=vi.hoisted(()=>({failAudit:false}))
vi.mock('@/lib/audit/atomic-audit',async original=>{
 const actual=await original<typeof import('@/lib/audit/atomic-audit')>()
 return{...actual,persistAtomicAudit:async(...args:Parameters<typeof actual.persistAtomicAudit>)=>{
  await actual.persistAtomicAudit(...args)
  if(injection.failAudit&&args[1].action.startsWith('case.person_identity.'))throw Error('Controlled reconciliation audit failure')
 }}
})
const ORG=randomUUID(),FOREIGN=randomUUID(),CASE=randomUUID(),PERSON=randomUUID()
const people={member:'identity-member:'+randomUUID(),target:'identity-target:'+randomUUID(),handler:'identity-handler:'+randomUUID(),chief:'identity-chief:'+randomUUID(),assigner:'identity-assign-only:'+randomUUID(),admin:'identity-admin:'+randomUUID(),president:'identity-president:'+randomUUID(),vice:'identity-vice:'+randomUUID(),treasurer:'identity-treasurer:'+randomUUID(),unrelated:'identity-unrelated:'+randomUUID(),foreign:'identity-foreign:'+randomUUID()}
const roles={member:'member',target:'member',handler:'steward',chief:'chief_steward',assigner:'chief_steward',admin:'admin',president:'president',vice:'vice_president',treasurer:'secretary_treasurer',unrelated:'steward',foreign:'steward'}
type Who=keyof typeof people
const actor=(who:Who)=>({userId:people[who],organizationId:who==='foreign'?FOREIGN:ORG})
let operator:pg.Client,runtime:ReturnType<typeof postgres>,directoryId:string
const as=<T>(who:Who,operation:(tx:RLSTx)=>Promise<T>,beforeTransaction?:()=>Promise<void>)=>withNativeCanonicalActor(people[who],actor(who).organizationId,async binding=>{
 await beforeTransaction?.()
 return drizzle(runtime).transaction(async transaction=>{
 const tx=transaction as unknown as RLSTx
 await tx.execute(sql`SET LOCAL ROLE union_eyes_runtime`)
 await installNativeBusinessContext(statement=>tx.execute(statement),binding)
 return withCanonicalTenantScope(tx,binding,operation)
})})
const projection=(who:Who,caseId=CASE)=>as(who,async tx=>(await drizzleExecutor(tx).query<{identity:Record<string,unknown>|null}>('SELECT public.ue_case_represented_identity_v1($1::uuid,$2::uuid) AS identity',[ORG,caseId])).rows[0].identity)
const deps={memberships:activeMembershipSource}
let proposalId:string,verificationId:string,finalId:string,proposalInput:Record<string,unknown>,original:CasePersonReviewRecord
beforeAll(async()=>{
 const runtimeUrl=nativeActionUrl('union_eyes_runtime')
 if(!process.env.UE_NATIVE_OPERATOR_URL||!process.env.AUTH_DATABASE_URL||!process.env.AUTH_SYSTEM_DATABASE_URL||!process.env.UE_NATIVE_SYSTEM_URL)throw Error('Owned clone and all four real restricted credentials required')
 operator=new pg.Client({connectionString:process.env.UE_NATIVE_OPERATOR_URL});await operator.connect()
 runtime=postgres(runtimeUrl,{max:2,onnotice:()=>undefined});serializeRawDates(runtime)
 for(const org of [ORG,FOREIGN])await operator.query(`INSERT INTO organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
  VALUES($1,'Owned identity reconciliation fixture',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,[org,'identity-'+org])
 for(const who of Object.keys(people) as Who[])await seedDeclaredCanonicalActor(operator,people[who],actor(who).organizationId,roles[who])
 const profile=await as('target',tx=>ensureOwnDirectoryProfile(tx,{userId:people.target,organizationId:ORG,role:UserRole.MEMBER,email:'identity-target@example.test',firstName:'Synthetic',lastName:'Target',isSystemAdmin:false}))
 directoryId=profile.memberId
 await operator.query(`INSERT INTO grievances(id,organization_id,grievance_number,type,title,description,status,created_by,grievant_id,represented_member_user_id,source_system)
  VALUES($1,$2,$3,'individual','Controlled person correction','Declared source, no institution assertion','filed',$4,$5,NULL,'owned-unresolved-import')`,[CASE,ORG,'IDENTITY-'+CASE,people.member,PERSON])
 const within:GuardedWithin=(principal,operation)=>as((Object.keys(people) as Who[]).find(w=>people[w]===principal.userId)!,tx=>operation(tx,drizzleExecutor(tx)))
 const party={organizationId:ORG,member:actor('member'),officer:actor('chief'),handler:actor('handler'),executives:[actor('president'),actor('vice'),actor('treasurer')] as [ReturnType<typeof actor>,ReturnType<typeof actor>,ReturnType<typeof actor>],classes:[actor('member'),actor('handler'),actor('president')] as [ReturnType<typeof actor>,ReturnType<typeof actor>,ReturnType<typeof actor>]}
 for(const [domain,operation] of [['supervisory','issue'],['case_assignment','issue']] as const){const {rationale:_,...template}=DEFAULT_ISSUANCE_TEMPLATES.find(t=>t.domain===domain&&t.operation===operation)!;await adoptGuardedIssuanceRule(within,party,template)}
 for(const who of ['chief','assigner'] as const){
  const grant={id:randomUUID(),organizationId:ORG,issuerUserId:people.president,holderUserId:people[who],kind:'supervisory' as const,powers:who==='chief'?['read','assign']:['assign'],scope:{resourceIds:[CASE]},sourceInstrument:'Owned synthetic identity fixture only',effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+3600000)}
  const request=await as('president',tx=>requestIssuanceApproval(drizzleExecutor(tx),deps,{...grant,instrumentId:grant.id,namedApproverIds:[people.treasurer]}))
  await as('treasurer',tx=>recordApprovalDecision(drizzleExecutor(tx),deps,{organizationId:ORG,approvalRequestId:request,approverUserId:people.treasurer,decision:'approved'}))
  await as('president',tx=>issueMandate(drizzleExecutor(tx),deps,{...grant,approvalRequestId:request}))
  await as(who,tx=>acceptInstrument(drizzleExecutor(tx),{organizationId:ORG,instrumentType:'mandate',instrumentId:grant.id,holderUserId:people[who]}))
 }
 await as('chief',tx=>assignCase(drizzleExecutor(tx),deps,{organizationId:ORG,issuerUserId:people.chief,caseId:CASE,assigneeUserId:people.handler,effectiveAt:new Date(Date.now()-1000),expiresAt:new Date(Date.now()+3600000)}))
},180000)
afterAll(async()=>{injection.failAudit=false;await runtime?.end({timeout:5});await operator?.end();await closeNativeCanonicalSessions()})
it('admits exact source/owner/ACL/default profiles and refuses raw private-purpose execution',async()=>{
 expect(formalPersonIdentityViolations((await operator.query(FORMAL_PERSON_IDENTITY_CATALOG_QUERY)).rows)).toEqual([])
 expect(formalPersonSourceViolations((await operator.query(FORMAL_PERSON_SOURCE_CATALOG_QUERY)).rows)).toEqual([])
 expect(formalPersonReadViolations((await operator.query(FORMAL_PERSON_READ_CATALOG_QUERY)).rows)).toEqual([])
 await expect(as('handler',tx=>drizzleExecutor(tx).query('SELECT public.ue_case_person_source_v1($1,$2)',[ORG,CASE]))).rejects.toThrow()
 await expect(as('handler',tx=>drizzleExecutor(tx).query('SELECT public.ue_case_person_projection_read_v1($1,$2)',[ORG,CASE]))).rejects.toThrow()
})
it('returns the same non-identifying SQL NULL for unrelated, foreign and unknown cases; retains independent creator and governed staff read',async()=>{
 expect(await projection('unrelated')).toBeNull();expect(await projection('foreign')).toBeNull();expect(await projection('unrelated',randomUUID())).toBeNull()
 for(const who of ['member','handler','chief'] as const)expect(await projection(who)).toMatchObject({principalUserId:null,basis:'unresolved'})
 expect(await projection('target')).toBeNull()
})
it('denies disclosure/proposals to a genuine assign-only mandate without removing assignment authority',async()=>{
 expect(await projection('assigner')).toBeNull()
 expect((await as('assigner',tx=>drizzleExecutor(tx).query<{allowed:boolean}>('SELECT ue_case_domain_authorized($1,$2,$3) AS allowed',[ORG,CASE,'case:assign']))).rows[0].allowed).toBe(true)
 await expect(as('assigner',tx=>readCasePersonReviewsIn(tx,actor('assigner'),CASE))).rejects.toMatchObject({code:'DENIED'})
})
it('rolls back a real proposal on coupled audit failure without leaving a durable partial record',async()=>{
 const view=await as('chief',tx=>readCasePersonReviewsIn(tx,actor('chief'),CASE))
 proposalInput={phase:'proposed',proposalId:randomUUID(),targetDirectoryId:directoryId,expectedSourceFingerprint:view.sourceFingerprint,expectedPersonVersion:view.personVersion,evidenceRef:'Controlled source review',note:'Resolve the recorded import reference'}
 injection.failAudit=true
 try{await expect(as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,proposalInput))).rejects.toThrow('Controlled reconciliation audit failure')}
 finally{injection.failAudit=false}
 expect((await operator.query('SELECT id FROM ue_authority_requests WHERE id=$1',[proposalInput.proposalId])).rows).toEqual([])
})
it('records the proposal through the actual service and independently recovers the same unchanged acknowledgement',async()=>{
 const first=await as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,proposalInput));proposalId=first.record.id;original=first.record
 const retry=await as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,proposalInput))
 expect(retry.replay).toBe(true);expect(retry.record.id).toBe(proposalId)
 const readback=await as('chief',tx=>readCasePersonReceiptIn(tx,actor('chief'),CASE,proposalId,'proposed'))
 expect(readback.record?.id).toBe(proposalId)
 expect((await as('assigner',tx=>drizzleExecutor(tx).query('SELECT result FROM ue_authority_requests WHERE id=$1',[proposalId]))).rows).toEqual([])
 expect((await as('assigner',tx=>drizzleExecutor(tx).query<{context:unknown}>('SELECT ue_case_person_review_context_v1($1,$2,$3) AS context',[ORG,CASE,proposalId]))).rows[0].context).toBeNull()
})
it('allows only real member administration to verify the exact proposed mapping without granting case read',async()=>{
 expect(await projection('admin')).toBeNull()
 const queue=await as('admin',tx=>readMemberIdentityReviewQueueIn(tx,actor('admin')))
 expect(JSON.stringify(queue)).not.toContain('Declared source, no institution assertion')
 const record=await as('admin',tx=>appendCasePersonReviewIn(tx,actor('admin'),CASE,{phase:'verified',proposalId,proposalReceiptId:proposalId,evidenceRef:'Controlled canonical directory review',note:'Verified exact existing principal link'}))
 verificationId=record.record.id
 await expect(as('unrelated',tx=>appendCasePersonReviewIn(tx,actor('unrelated'),CASE,{phase:'verified',proposalId,proposalReceiptId:proposalId,evidenceRef:'No authority',note:'Must refuse'}))).rejects.toThrow()
})
it('finalizes under current read+assignment authority, preserves original source rows and requests existing durable recipient convergence',async()=>{
 const result=await as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,{phase:'finalized',proposalId,verificationReceiptId:verificationId,evidenceRef:'Exact verified receipt',note:'Apply effective linkage without rewriting history'}));finalId=result.record.id
 expect((await operator.query('SELECT represented_member_user_id,grievant_id::text FROM grievances WHERE id=$1',[CASE])).rows).toEqual([{represented_member_user_id:null,grievant_id:PERSON}])
 expect(await projection('target')).toMatchObject({principalUserId:people.target,basis:'governed_reconciliation',identityLineageSha256:expect.stringMatching(/^[a-f0-9]{64}$/)})
 expect(await projection('member')).toMatchObject({principalUserId:people.target}) // Immutable creator remains independent.
 expect((await operator.query('SELECT status FROM deadline_reassignment_convergence WHERE organization_id=$1 AND correlation_id=$2',[ORG,'case-person:'+finalId])).rows).toEqual([{status:'pending'}])
 expect((await operator.query("SELECT action FROM audit_logs WHERE resource_type='case_person_reconciliation' AND resource_id=$1",[finalId])).rows.map(r=>r.action)).toContain('case.person_identity.finalized')
})
it('rechecks current recusal and canonical account standing rather than trusting a finalized correction',async()=>{
 await operator.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.target])
 try{expect(await projection('handler')).toMatchObject({principalUserId:null,knownCanonicalUserId:people.target,reason:'canonical_standing_not_current'});await expect(projection('target')).rejects.toThrow()}
 finally{await operator.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.target])}
 await as('handler',tx=>insertRecusal(drizzleExecutor(tx),{organizationId:ORG,principalUserId:people.handler,resourceType:'case',resourceId:CASE,reason:'Controlled self-recusal'}))
 expect(await projection('handler')).toBeNull()
 expect(await projection('member')).toMatchObject({principalUserId:people.target})
})

const hasMarker=(marker:string)=>(error:unknown)=>{let value=error as {message?:string;cause?:unknown}|undefined;for(let n=0;value&&n<10;n++,value=value.cause as typeof value)if(value.message?.includes(marker))return true;return false}
async function rawAppend(who:Who,receipt:CasePersonReviewReceipt,withAudit=false,beforeCommit?:()=>Promise<void>){
 return as(who,async tx=>{
  const exec=drizzleExecutor(tx),id=receipt.phase==='proposed'?receipt.proposalId:randomUUID()
  const digest=(await exec.query<{value:string}>("SELECT encode(sha256(convert_to(jsonb_build_object('operation',$1::text,'payload',$2::jsonb)::text,'UTF8')),'hex') AS value",[CASE_PERSON_REVIEW_OPERATION,JSON.stringify(receipt.request)])).rows[0].value
  await exec.query('INSERT INTO ue_authority_requests(id,organization_id,idempotency_key,operation,request_hash,actor,result) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',[id,ORG,casePersonReviewKey(receipt.proposalId,receipt.phase),CASE_PERSON_REVIEW_OPERATION,digest,people[who],JSON.stringify(receipt)])
  // The canonical database refuses an unchained audit row; a raw caller still uses the generic chained writer the runtime holds.
  if(withAudit)await (await import('@/lib/audit/canonical-audit-chain')).appendCanonicalAuditLog(tx,{organizationId:ORG,userId:people[who],action:'case.person_identity.'+receipt.phase,resourceType:'case_person_reconciliation',resourceId:id,details:{requestHash:digest,proposalId:receipt.proposalId,caseId:CASE,sourceFingerprint:receipt.sourceFingerprint}})
  await beforeCommit?.()
  return id
 })
}
async function proposedReceipt(){
 const view=await as('chief',tx=>readCasePersonReviewsIn(tx,actor('chief'),CASE)),id=randomUUID()
 const input:CasePersonReviewInput={phase:'proposed',proposalId:id,targetDirectoryId:directoryId,expectedSourceFingerprint:view.sourceFingerprint,expectedPersonVersion:view.personVersion,evidenceRef:'Controlled current source evidence',note:'Recorded identity proposal'}
 return{...original.receipt,proposalId:id,phase:'proposed' as const,request:input,parentReceiptId:null,effectivePersonVersion:null,expectedPersonVersion:view.personVersion,sourceFingerprint:view.sourceFingerprint}
}
it('refuses raw unrelated and assign-only proposals, forged canonical bindings and a valid proposal without its coupled audit',async()=>{
 const receipt=await proposedReceipt()
 await expect(rawAppend('unrelated',receipt,true)).rejects.toSatisfy(hasMarker('CASE_PERSON_REVIEW_CURRENT_PROPOSAL_AUTHORITY_REQUIRED'))
 await expect(rawAppend('assigner',receipt,true)).rejects.toSatisfy(hasMarker('CASE_PERSON_REVIEW_CURRENT_PROPOSAL_AUTHORITY_REQUIRED'))
 await expect(rawAppend('chief',{...receipt,targetUserId:people.unrelated},true)).rejects.toSatisfy(hasMarker('CASE_PERSON_REVIEW_VERIFIED_CANONICAL_PROFILE_REQUIRED'))
 await expect(rawAppend('chief',receipt)).rejects.toSatisfy(hasMarker('CASE_PERSON_REVIEW_MANDATORY_AUDIT_REQUIRED'))
 expect((await operator.query('SELECT id FROM ue_authority_requests WHERE id=$1',[receipt.proposalId])).rows).toEqual([])
})
it('refuses a raw finalized result and fabricated matching audit without the exact verified predecessor and durable convergence',async()=>{
 const receipt=await proposedReceipt(),parent=randomUUID()
 const forged:CasePersonReviewReceipt={...receipt,phase:'finalized',parentReceiptId:parent,effectivePersonVersion:receipt.expectedPersonVersion+1,
  request:{phase:'finalized',proposalId:receipt.proposalId,verificationReceiptId:parent,evidenceRef:'Untrusted forged verification',note:'This must not confer identity authority'}}
 await expect(rawAppend('chief',forged,true)).rejects.toSatisfy(hasMarker('CASE_PERSON_REVIEW_EXACT_PARENT_SOURCE_REQUIRED'))
 expect((await operator.query('SELECT id FROM ue_authority_requests WHERE idempotency_key=$1',[casePersonReviewKey(receipt.proposalId,'finalized')])).rows).toEqual([])
})
async function terminalRace(terminal:'rejected'|'withdrawn'){
 const receipt=await proposedReceipt(),proposal=await as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,receipt.request))
 const verified=await as('admin',tx=>appendCasePersonReviewIn(tx,actor('admin'),CASE,{phase:'verified',proposalId:receipt.proposalId,proposalReceiptId:proposal.record.id,evidenceRef:'Controlled membership evidence',note:'Reviewed exact stored proposal'}))
 // Both genuine bindings exist before either contender acquires authority/source locks.
 let ready=0,release!:()=>void
 const barrier=new Promise<void>(resolve=>{release=resolve}),before=async()=>{ready++;if(ready===2)release();await barrier}
 const finalInput:CasePersonReviewInput={phase:'finalized',proposalId:receipt.proposalId,verificationReceiptId:verified.record.id,evidenceRef:'Exact verified predecessor',note:'Finalize once under current authority'}
 const terminalInput:CasePersonReviewInput={phase:terminal,proposalId:receipt.proposalId,proposalReceiptId:proposal.record.id,evidenceRef:'Controlled terminal outcome',note:'Close the original proposal'}
 const terminalWho=terminal==='rejected'?'admin':'chief'
 const results=await Promise.allSettled([
  as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,finalInput),before),
  as(terminalWho,tx=>appendCasePersonReviewIn(tx,actor(terminalWho),CASE,terminalInput),before),
 ])
 expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1)
 expect(results.filter(r=>r.status==='rejected')).toHaveLength(1)
 const rows=(await operator.query("SELECT id::text,result->>'phase' AS phase FROM ue_authority_requests WHERE organization_id=$1 AND operation=$2 AND result->>'proposalId'=$3 AND result->>'phase' IN('finalized','rejected','withdrawn')",[ORG,CASE_PERSON_REVIEW_OPERATION,receipt.proposalId])).rows
 expect(rows).toHaveLength(1);expect(['finalized',terminal]).toContain(rows[0].phase)
 expect((await operator.query("SELECT id FROM audit_logs WHERE organization_id=$1 AND resource_type='case_person_reconciliation' AND resource_id=$2 AND action=$3",[ORG,rows[0].id,'case.person_identity.'+rows[0].phase])).rows).toHaveLength(1)
 if(rows[0].phase==='finalized'){
  const replay=await as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,finalInput));expect(replay.replay).toBe(true);expect(replay.record.id).toBe(rows[0].id)
  await expect(as(terminalWho,tx=>appendCasePersonReviewIn(tx,actor(terminalWho),CASE,terminalInput))).rejects.toThrow()
 }else await expect(as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,finalInput))).rejects.toThrow()
}
it('serializes actual member-admin rejection against current staff finalization with one durable terminal outcome',()=>terminalRace('rejected'),60000)
it('serializes original-proposer withdrawal against finalization without a second terminal outcome',()=>terminalRace('withdrawn'),60000)

it('refuses a source-correct raw finalization with a matching audit but no actual same-transaction recipient convergence',async()=>{
 const receipt=await proposedReceipt(),proposal=await as('chief',tx=>appendCasePersonReviewIn(tx,actor('chief'),CASE,receipt.request))
 const verified=await as('admin',tx=>appendCasePersonReviewIn(tx,actor('admin'),CASE,{phase:'verified',proposalId:receipt.proposalId,proposalReceiptId:proposal.record.id,evidenceRef:'Controlled exact source',note:'Verified actual proposed principal'}))
 const final:CasePersonReviewReceipt={...receipt,phase:'finalized',parentReceiptId:verified.record.id,effectivePersonVersion:receipt.expectedPersonVersion+1,
  request:{phase:'finalized',proposalId:receipt.proposalId,verificationReceiptId:verified.record.id,evidenceRef:'Recorded verified predecessor',note:'Missing convergence must abort'}}
 await expect(rawAppend('chief',final,true)).rejects.toSatisfy(hasMarker('CASE_PERSON_REVIEW_DURABLE_RECIPIENT_REFRESH_REQUIRED'))
 expect((await operator.query('SELECT id FROM ue_authority_requests WHERE idempotency_key=$1',[casePersonReviewKey(receipt.proposalId,'finalized')])).rows).toEqual([])
})

it('serializes a raw valid proposal through audit settlement against the actual canonical recipient revocation writer',async()=>{
 const receipt=await proposedReceipt(),writer=new pg.Client({connectionString:process.env.UE_NATIVE_OPERATOR_URL})
 await writer.connect()
 const writerPid=(await writer.query<{pid:number}>('SELECT pg_backend_pid() AS pid')).rows[0].pid
 let entered!:()=>void,release!:()=>void,settled=false
 const started=new Promise<void>(resolve=>{entered=resolve}),hold=new Promise<void>(resolve=>{release=resolve})
 const writing=rawAppend('chief',receipt,true,async()=>{entered();await hold})
 let revocation:Promise<{error?:unknown}>|undefined
 try{
  await started
  revocation=writer.query('UPDATE user_management.organization_users SET is_active=false WHERE organization_id=$1 AND user_id=$2',[ORG,people.target]).then(()=>{settled=true;return{}},error=>{settled=true;return{error}})
  let waiting=false
  for(let attempt=0;attempt<100;attempt++){
   const row=(await operator.query("SELECT state,wait_event_type,wait_event FROM pg_stat_activity WHERE pid=$1",[writerPid])).rows[0]
   if(row?.state==='active'&&row.wait_event_type==='Lock'&&row.wait_event==='advisory'){waiting=true;break}
   await new Promise(resolve=>setTimeout(resolve,10))
  }
  expect(waiting).toBe(true);expect(settled).toBe(false)
  release();await writing
  expect((await revocation).error).toBeUndefined()
  expect(await projection('chief')).toMatchObject({principalUserId:null,reason:'canonical_standing_not_current'})
  const next=await proposedReceipt()
  await expect(rawAppend('chief',next,true)).rejects.toSatisfy(hasMarker('CASE_PERSON_REVIEW_VERIFIED_CANONICAL_PROFILE_REQUIRED'))
  expect((await operator.query('SELECT id FROM ue_authority_requests WHERE id=$1',[next.proposalId])).rows).toEqual([])
 }finally{
  release();await writing.catch(()=>undefined);await revocation
  await writer.query('UPDATE user_management.organization_users SET is_active=true WHERE organization_id=$1 AND user_id=$2',[ORG,people.target]);await writer.end()
 }
},60000)
