/** A correction is three separately authorised, immutable records, never an UPDATE of the
 * historical person/case row. Rejection/withdrawal closes only the proposal. */
import {randomUUID} from 'node:crypto'
import type {RLSTx} from '@/lib/db/with-rls-context'
import {requestAssignmentConvergence} from '@/lib/deadline-engine/assignment-sync'
import {lockReminderPlanAuditIn} from '@/lib/deadline-engine/reminder-recovery'
import {activeMembershipSource} from './active-membership-source'
import {persistAtomicAudit} from '@/lib/audit/atomic-audit'
import {organizationMemberAdminIn} from '@/lib/membership/lifecycle/service'
import {CASE_PERSON_REVIEW_OPERATION,casePersonReviewInput,casePersonReviewReceiptSchema,casePersonSourceSchema,
 casePersonSourceSql,casePersonSourceDigestSql,casePersonReviewKey,type CasePersonReviewInput,type CasePersonReviewRecord,type CasePersonReviewReceipt} from '../case-person-review-contract'
import {AuthorityStoreError,bindSessionActor,isUuid,isPrincipalId,type SqlExecutor} from './executor'
import {drizzleExecutor,decideCase} from './route-adapter'
import {lockAuthorityReadSet} from './read-lock'
type Actor={userId:string;organizationId:string}
type Stored={id:string;actor:string;request_hash:string;result:unknown;recorded_at:string}
const columns=`id::text,actor,request_hash,result,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS recorded_at`
const record=(r:Stored):CasePersonReviewRecord=>({id:r.id,actorUserId:r.actor,recordedAt:r.recorded_at,receipt:casePersonReviewReceiptSchema.parse(r.result)})
const denied=()=>new AuthorityStoreError('DENIED','Current case assignment or membership verification authority is required')
const phaseAdmin=(phase:CasePersonReviewInput['phase'])=>phase==='verified'||phase==='rejected'

async function liveActor(exec:SqlExecutor,a:Actor){
 if(!isUuid(a.organizationId))throw denied()
 await bindSessionActor(exec,a.userId)
 const rows=(await exec.query<{allowed:boolean}>('SELECT user_management.auth_business_org_authorized($1::uuid,NULL::text[]) AS allowed',[a.organizationId])).rows
 if(rows.length!==1||rows[0].allowed!==true)throw denied()
}
async function action(tx:RLSTx,a:Actor,caseId:string,phase:CasePersonReviewInput['phase']){
 if(phaseAdmin(phase))await organizationMemberAdminIn(tx,{organizationId:a.organizationId,actorUserId:a.userId},false)
 else {
  if((await decideCase(tx,{...a,caseId,action:'case:assign'})).effect!=='allow')throw denied()
  // Assignment is not disclosure. Only the original unchanged proposal can be
  // withdrawn without reading the case's current source/person facts.
  if(phase!=='withdrawn'&&(await decideCase(tx,{...a,caseId,action:'case:read'})).effect!=='allow'
   &&(await decideCase(tx,{...a,caseId,action:'case:read_internal'})).effect!=='allow')throw denied()
 }
}
async function currentSource(exec:SqlExecutor,a:Actor,caseId:string){
 const rows=(await exec.query<{snapshot:unknown;fingerprint:string}>(`SELECT ${casePersonSourceSql('g')} AS snapshot,${casePersonSourceDigestSql('g')} AS fingerprint
  FROM public.grievances g WHERE g.organization_id=$1::uuid AND g.id=$2::uuid`,[a.organizationId,caseId])).rows
 if(rows.length!==1)throw new AuthorityStoreError('NOT_FOUND','The formal case source is unavailable')
 return{snapshot:casePersonSourceSchema.parse(rows[0].snapshot),fingerprint:rows[0].fingerprint}
}
async function head(exec:SqlExecutor,a:Actor,caseId:string){
 return Number((await exec.query<{version:number}>(`SELECT coalesce(max((result->>'effectivePersonVersion')::integer),0) AS version
  FROM public.ue_authority_requests WHERE organization_id=$1::uuid AND operation=$2 AND result->>'caseKind'='grievance'
   AND result->>'caseId'=$3 AND result->>'phase'='finalized'`,[a.organizationId,CASE_PERSON_REVIEW_OPERATION,caseId])).rows[0]?.version??0)
}
async function byKey(exec:SqlExecutor,a:Actor,key:string){
 return(await exec.query<Stored>(`SELECT ${columns} FROM public.ue_authority_requests WHERE organization_id=$1::uuid AND operation=$2 AND idempotency_key=$3`,[a.organizationId,CASE_PERSON_REVIEW_OPERATION,key])).rows[0]
}
async function parentRecord(exec:SqlExecutor,a:Actor,id:string,caseId:string){
 const rows=(await exec.query<Stored>(`SELECT ${columns} FROM public.ue_authority_requests WHERE organization_id=$1::uuid AND id=$2::uuid AND operation=$3`,[a.organizationId,id,CASE_PERSON_REVIEW_OPERATION])).rows
 if(rows.length!==1)throw new AuthorityStoreError('NOT_FOUND','The recorded proposal stage was not found')
 const parent=record(rows[0]);if(parent.receipt.caseId!==caseId)throw denied();return parent
}
async function requestDigest(exec:SqlExecutor,input:CasePersonReviewInput){
 return(await exec.query<{digest:string}>(`SELECT encode(sha256(convert_to(jsonb_build_object('operation',$1::text,'payload',$2::jsonb)::text,'UTF8')),'hex') AS digest`,[CASE_PERSON_REVIEW_OPERATION,JSON.stringify(input)])).rows[0].digest
}

export async function appendCasePersonReviewIn(tx:RLSTx,a:Actor,caseId:string,input:unknown){
 if(!isUuid(caseId))throw new AuthorityStoreError('NOT_FOUND','The formal case was not found')
 const parsed=casePersonReviewInput.safeParse(input)
 if(!parsed.success)throw new AuthorityStoreError('PRECONDITION','Review the identity fields before recording this action')
 const value=parsed.data,exec=drizzleExecutor(tx);await liveActor(exec,a)
 // Verify admin scope before looking up its purpose-specific proposal. Staff still undergo the
 // real case decision after their full principal/resource set is acquired below.
 if(phaseAdmin(value.phase))await organizationMemberAdminIn(tx,{organizationId:a.organizationId,actorUserId:a.userId},false)
 const parentId=value.phase==='proposed'?value.proposalId:value.phase==='finalized'?value.verificationReceiptId:value.proposalReceiptId
 let parent:CasePersonReviewRecord|null=null,targetId:string,target:string
 const context=(await exec.query<{context:unknown}>('SELECT public.ue_case_person_review_context_v1($1::uuid,$2::uuid,$3::uuid) AS context',[a.organizationId,caseId,parentId])).rows[0]?.context
 if(context){
  if(typeof context!=='object'||Array.isArray(context))throw new Error('Malformed case person review prelock source')
  const c=context as Record<string,unknown>
  if(!isUuid(c.targetDirectoryId)||!isPrincipalId(c.targetUserId)||Object.keys(c).length!==7)throw new Error('Malformed case person review prelock source')
  targetId=c.targetDirectoryId;target=c.targetUserId
  if(value.phase!=='proposed')parent=await parentRecord(exec,a,parentId,caseId)
 }else{
  if(value.phase!=='proposed')throw denied()
  targetId=value.targetDirectoryId
  const targets=(await exec.query<{user_id:string}>('SELECT user_id FROM public.organization_members WHERE organization_id=$1::uuid AND id=$2::uuid',[a.organizationId,targetId])).rows
  if(targets.length!==1||!isPrincipalId(targets[0].user_id))throw denied() // No profile-existence oracle before the current case decision.
  target=targets[0].user_id
 }
 const delegated=(await exec.query<{id:string|null}>("SELECT nullif(current_setting('app.authority_delegation_id',true),'') AS id")).rows[0]?.id??null
 await lockAuthorityReadSet(exec,{principalUserId:a.userId,organizationId:a.organizationId,resourceIds:[caseId,targetId],relatedPrincipalIds:[target],delegationId:delegated})
 await action(tx,a,caseId,value.phase)
 const key=casePersonReviewKey(value.proposalId,value.phase),digest=await requestDigest(exec,value),existing=await byKey(exec,a,key)
 const replay=(row:Stored)=>{
  const saved=record(row)
  if(row.actor!==a.userId||row.request_hash!==digest||saved.receipt.caseId!==caseId)throw new AuthorityStoreError('IDEMPOTENCY_CONFLICT','This recorded action has different immutable inputs')
  return{record:saved,replay:true}
 }
 if(existing)return replay(existing)
 let receipt:CasePersonReviewReceipt
 if(value.phase==='proposed'){
  const source=await currentSource(exec,a,caseId),version=await head(exec,a,caseId)
  if(source.fingerprint!==value.expectedSourceFingerprint||version!==value.expectedPersonVersion)
   throw new AuthorityStoreError('PRECONDITION','The case identity changed; reload before opening a new proposal')
  receipt={version:1,proposalId:value.proposalId,phase:value.phase,caseId,caseKind:'grievance',sourceFingerprint:source.fingerprint,sourceSnapshot:source.snapshot,
   targetDirectoryId:targetId,targetUserId:target,expectedPersonVersion:version,effectivePersonVersion:null,parentReceiptId:null,request:value}
 }else{
  receipt={...parent!.receipt,phase:value.phase,parentReceiptId:parent!.id,request:value,
   effectivePersonVersion:value.phase==='finalized'?parent!.receipt.expectedPersonVersion+1:null}
 }
 casePersonReviewReceiptSchema.parse(receipt)
 // The proposal's operation UUID is also its receipt pointer, so lost acknowledgement can
 // prelock/read the SAME recorded intent even after its target profile changes or disappears.
 const id=value.phase==='proposed'?value.proposalId:randomUUID(),inserted=(await exec.query<Stored>(`INSERT INTO public.ue_authority_requests(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at)
  VALUES($1::uuid,$2::uuid,$3,$4,$5,$6,$7::jsonb,transaction_timestamp()) ON CONFLICT(organization_id,idempotency_key) DO NOTHING RETURNING ${columns}`,
 [id,a.organizationId,key,CASE_PERSON_REVIEW_OPERATION,digest,a.userId,JSON.stringify(receipt)])).rows
 if(inserted.length!==1){const saved=await byKey(exec,a,key);if(!saved)throw new AuthorityStoreError('PRECONDITION','The concurrent receipt is unavailable; retry the same action');return replay(saved)}
 if(value.phase==='finalized'){
  await lockReminderPlanAuditIn(tx,a.organizationId)
  // Reuse the durable source refresh queue. This is not an assignment change or a new
  // authority relationship: the existing worker re-resolves current source recipients.
  const {taskId}=await requestAssignmentConvergence(tx as never,{organizationId:a.organizationId,grievanceId:caseId,caseKind:'grievance',
   correlationId:'case-person:'+id,previousAssigneeId:null,newAssigneeId:null})
  await persistAtomicAudit(tx,{organizationId:a.organizationId,userId:a.userId,action:'deadline.person_identity_convergence.requested',resourceType:'case_person_reconciliation',resourceId:id,
   details:{taskId,caseId,sourceTable:'grievance_deadlines',reason:'person_identity_finalized'}})
 }
 await persistAtomicAudit(tx,{organizationId:a.organizationId,userId:a.userId,action:'case.person_identity.'+value.phase,
  resourceType:'case_person_reconciliation',resourceId:id,details:{requestHash:digest,proposalId:value.proposalId,caseId,sourceFingerprint:receipt.sourceFingerprint}})
 return{record:record(inserted[0]),replay:false}
}

/** No case narrative, title, document link or internal event is part of this verification DTO. */
export async function readCasePersonReviewsIn(tx:RLSTx,a:Actor,caseId:string){
 const exec=drizzleExecutor(tx);await liveActor(exec,a)
 await lockAuthorityReadSet(exec,{principalUserId:a.userId,organizationId:a.organizationId,resourceIds:[caseId]})
 await action(tx,a,caseId,'proposed')
 const source=await currentSource(exec,a,caseId),version=await head(exec,a,caseId)
 const rows=(await exec.query<Stored>(`SELECT ${columns} FROM public.ue_authority_requests WHERE organization_id=$1::uuid AND operation=$2
  AND result->>'caseKind'='grievance' AND result->>'caseId'=$3 ORDER BY created_at DESC,id DESC LIMIT 101`,[a.organizationId,CASE_PERSON_REVIEW_OPERATION,caseId])).rows
 if(rows.length>100)throw new AuthorityStoreError('PRECONDITION','This case has more identity history than this view can display; request the audit record')
 return{caseId,caseKind:'grievance' as const,actorUserId:a.userId,sourceFingerprint:source.fingerprint,personVersion:version,canPropose:true,records:rows.map(record)}
}

/** Member administration sees only already-recorded verification facts, never case content. */
export async function readMemberIdentityReviewQueueIn(tx:RLSTx,a:Actor,page=1){
 if(!Number.isInteger(page)||page<1||page>10000)throw new AuthorityStoreError('PRECONDITION','Invalid review page')
 const exec=drizzleExecutor(tx);await liveActor(exec,a)
 await organizationMemberAdminIn(tx,{organizationId:a.organizationId,actorUserId:a.userId})
 const aliased=columns.replace(/\b(id|actor|request_hash|result|created_at)\b/g,field=>'p.'+field)
 const rows=(await exec.query<Stored&{progress:string;profile:{name:string;email:string;status:string}|null}>(`SELECT ${aliased},(SELECT jsonb_build_object('name',d.name,'email',d.email,'status',d.status) FROM public.organization_members d
   WHERE d.organization_id=p.organization_id AND d.id=(p.result->>'targetDirectoryId')::uuid AND d.user_id=p.result->>'targetUserId' AND d.deleted_at IS NULL) AS profile,coalesce((SELECT q.result->>'phase' FROM public.ue_authority_requests q
   WHERE q.organization_id=p.organization_id AND q.operation=p.operation AND q.result->>'proposalId'=p.result->>'proposalId'
    AND q.result->>'caseId'=p.result->>'caseId' ORDER BY CASE WHEN q.result->>'phase' IN('finalized','rejected','withdrawn') THEN 0 WHEN q.result->>'phase'='verified' THEN 1 ELSE 2 END,q.created_at DESC,q.id DESC LIMIT 1),'proposed') AS progress
  FROM public.ue_authority_requests p WHERE p.organization_id=$1::uuid AND p.operation=$2 AND p.result->>'phase'='proposed'
  ORDER BY p.created_at DESC,p.id DESC LIMIT 51 OFFSET $3`,[a.organizationId,CASE_PERSON_REVIEW_OPERATION,(page-1)*50])).rows
 return{page,hasNext:rows.length>50,records:rows.slice(0,50).map(r=>({...record(r),progress:r.progress,profile:r.profile}))}
}

/** Picker proposals name existing same-tenant directory profiles. These are advisory choices;
 * append admission rechecks the exact selected identity/current source under the full lock set. */
export async function findCasePersonReviewTargetsIn(tx:RLSTx,a:Actor,caseId:string,search:string){
 const term=search.trim()
 if(term.length<2||term.length>100)throw new AuthorityStoreError('PRECONDITION','Enter between 2 and 100 characters')
 const exec=drizzleExecutor(tx);await liveActor(exec,a)
 await lockAuthorityReadSet(exec,{principalUserId:a.userId,organizationId:a.organizationId,resourceIds:[caseId]})
 await action(tx,a,caseId,'proposed')
 const pattern='%'+term.replace(/[\\%_]/g,c=>'\\'+c)+'%'
 const rows=(await exec.query<{id:string;user_id:string;name:string;email:string}>(`SELECT id::text,user_id,name,email FROM public.organization_members
  WHERE organization_id=$1::uuid AND status='active' AND deleted_at IS NULL AND (name ILIKE $2 ESCAPE E'\\\\' OR email ILIKE $2 ESCAPE E'\\\\') ORDER BY name,id LIMIT 50`,[a.organizationId,pattern])).rows
 const standing=await activeMembershipSource(exec,a.organizationId,rows.map(r=>r.user_id))
 return{profiles:rows.filter(r=>standing.filter(m=>m.organizationId===a.organizationId&&m.userId===r.user_id&&m.status==='active').length===1)
  .map(r=>({directoryId:r.id,name:r.name,email:r.email}))}
}

/** Independent same-actor receipt readback. A committed result never creates continuing
 * authority: current case-assignment or member-admin scope is required again on every read. */
export async function readCasePersonReceiptIn(tx:RLSTx,a:Actor,caseId:string,proposalId:string,phase:CasePersonReviewInput['phase']){
 if(!isUuid(caseId)||!isUuid(proposalId))throw new AuthorityStoreError('NOT_FOUND','The identity receipt was not found')
 const exec=drizzleExecutor(tx);await liveActor(exec,a)
 await lockAuthorityReadSet(exec,{principalUserId:a.userId,organizationId:a.organizationId,resourceIds:phaseAdmin(phase)?[]:[caseId]})
 await action(tx,a,caseId,phase)
 const found=await byKey(exec,a,casePersonReviewKey(proposalId,phase))
 if(!found)return{record:null}
 const saved=record(found)
 if(found.actor!==a.userId||saved.receipt.caseId!==caseId||saved.receipt.proposalId!==proposalId||saved.receipt.phase!==phase)throw denied()
 return{record:saved}
}
