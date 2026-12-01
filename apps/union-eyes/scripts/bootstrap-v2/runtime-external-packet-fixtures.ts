/** Native source-command packet metadata fixture; no archive/provider/HTTP release qualification. */
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import type {WorkflowRuntimeInput} from './runtime-workflow-fixtures'
import type {ColumnTableReport} from './runtime-column-security'
import type {GuardedActor} from './runtime-guarded-case-fixtures'
import type {RLSTx} from '../../lib/db/with-rls-context'
import type {SqlExecutor} from '../../lib/authority/store/executor'

export const EXTERNAL_PACKET_RUNTIME_TABLES=['grievance_handoff_packets','ue_external_packet_requests','ue_external_packet_events'] as const
export type ExternalPacketRuntimeTable=(typeof EXTERNAL_PACKET_RUNTIME_TABLES)[number]
/** Real outputs from the procedure fixture's adopted rules, approval, issue and holder acceptance commands. */
export interface ExternalPacketRuntimeSource {
 caseId:string; issuer:GuardedActor; internalRecipient:GuardedActor; approver:GuardedActor; member:GuardedActor
 sourceInstrument:{reference:string;sha256:string}
 issuerMandateId:string; authorizerMandateId:string; issuanceRuleId:string
}
export type ExternalPacketSourceAccessor=(caseId:string)=>Promise<ExternalPacketRuntimeSource>
const perActor=['LIVE_SOURCE_CLASS_VERIFIED','TITLE_ONLY_PURPOSE_REFUSED','RAW_READ_BOUNDARY','MISSING_USER_READ_DENIED','MISSING_ORG_READ_DENIED','MISSING_BEARER_READ_DENIED','FOREIGN_ORG_CONTEXT_READ_DENIED','ROW_SECURITY_BYPASS_DENIED','RUNTIME_SYSTEM_ESCALATION_DENIED','DENIED_HISTORY_UNCHANGED'] as const
export function externalPacketRuntimeRequiredCases(table:ExternalPacketRuntimeTable){return ['PHASE:FORMAL_AFTER_ORIGINAL_ESCALATION','REAL_SOURCE_COMMAND_GRAPH','BIDIRECTIONAL_PURPOSE_TENANT_BOUNDARY','WRONG_BINDING_REFUSED','AUDIT_FAILURE_ROLLBACK'].map(x=>`${table}:${x}`).concat(['MEMBER','ORG_ADMIN','PLATFORM_ADMIN'].flatMap(a=>perActor.map(x=>`${a}:${x}`)))}
export function externalPacketRuntimeReportComplete(report:ColumnTableReport){
 if(!EXTERNAL_PACKET_RUNTIME_TABLES.some(t=>t===report.table)||report.status!=='PASS'||Object.hasOwn(report,'failure'))return false
 const required=externalPacketRuntimeRequiredCases(report.table as ExternalPacketRuntimeTable)
 return report.cases.length===required.length&&required.every(name=>report.cases.filter(x=>x===name).length===1)
}
export function externalPacketNativeFailure(error:unknown,code:string,marker?:string):boolean{
 let value=error
 for(let n=0;n<6&&value&&typeof value==='object';n++){const e=value as Record<string,unknown>;if(e.code===code&&(!marker||e.message===marker))return true;value=e.cause}
 return false
}
interface Graph {source:ExternalPacketRuntimeSource; packetId:string;packetSha256:string;handoffRecordId:string;attestationRecordId:string;requestId:string;eventId:string;bindingSha256:string}
export async function prepareExternalPacketRuntimeFixtures(input:WorkflowRuntimeInput,sourceForCase:ExternalPacketSourceAccessor){
 assert(input.plan.authExecution,'PACKET_REAL_CANONICAL_AUTH_REQUIRED')
 const parties=input.guarded.parties;assert(parties?.length===2,'PACKET_REAL_CASE_PARTIES_REQUIRED')
 const {openGuardedSessionHarness,failureSummary}=await import('./runtime-guarded-case-fixtures')
 const harness=openGuardedSessionHarness(input),{within,withinRequest}=harness
 const {decideCase}=await import('../../lib/authority/store/route-adapter')
 const {recordRepresentation,EXECUTIVE_OFFICES}=await import('../../lib/representation-workflows/service')
 const {buildHandoffPacketIn}=await import('../../lib/representation-workflows/handoff-packet')
 const {attestPacketIn}=await import('../../lib/representation-workflows/packet-lifecycle')
 const {packetLifecycleKey}=await import('../../lib/representation-workflows/packet-lifecycle-seal')
 const {saveUserSignature}=await import('../../lib/services/correspondence-service')
 const {createExternalRecipientCodeIn,readExternalRecipientCodeIn}=await import('../../lib/representation-workflows/external-recipient-service')
 const {recordExternalRecipientLinkIn}=await import('../../lib/representation-workflows/external-recipient-link-service')
 const {prepareExternalPacketIn,externalPacketChoicesIn}=await import('../../lib/representation-workflows/external-packet-prepare-service')
 const {readExternalPacketIn,consentExternalPacketIn}=await import('../../lib/representation-workflows/external-packet-lifecycle-service')
 const {getActiveTenantDb}=await import('../../db/tenant-context-storage')
 const {ApiError,ErrorCode}=await import('../../lib/api/errors')
 packetLifecycleKey() // Shared guarded QA key must already be scoped by the composer; never overwrite it here.
 const seedRows:Partial<Record<ExternalPacketRuntimeTable,[Record<string,unknown>,Record<string,unknown>]>>={}
 let pairPromise:Promise<[Graph,Graph]>|undefined
 let stage='PAIR_SOURCE_GRAPH'
 const sourceRefusal=(e:unknown)=>externalPacketNativeFailure(e,'42501')||(e instanceof ApiError&&[ErrorCode.FORBIDDEN,ErrorCode.NOT_FOUND].includes(e.code))
 const scoped=async<T>(actor:GuardedActor,work:(tx:RLSTx,exec:SqlExecutor)=>Promise<T>,rollback=false)=>withinRequest(actor,async(tx,exec)=>{assert.equal(getActiveTenantDb(),tx,'PACKET_MUST_USE_BOUND_OWNED_TX');return work(tx,exec)},{rollback})
 async function history(){return(await input.operator.query<{value:unknown}>(`SELECT jsonb_build_object('packets',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.grievance_handoff_packets t),'records',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.grievance_representation_records t),'requests',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.ue_external_packet_requests t),'events',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.ue_external_packet_events t),'authority',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.representation_authorities t),'requestsSource',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.ue_authority_requests t),'approvals',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.ue_authority_approval_requests t),'signatures',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.user_signatures t),'audit',(SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY id),'[]') FROM public.audit_logs t)) value`)).rows[0].value}
 async function source(index:number){
  stage='SOURCE_CASE_CONTEXT'
  const p=parties![index],s=await sourceForCase(p.caseId)
  assert.equal(s.caseId,p.caseId);assert.deepEqual(s.member,p.party.member);assert.deepEqual(s.internalRecipient,p.party.handler)
  assert(p.party.executives.some(a=>a.userId===s.issuer.userId&&a.organizationId===s.issuer.organizationId))
  assert(p.party.executives.some(a=>a.userId===s.approver.userId&&a.organizationId===s.approver.organizationId))
  assert.notEqual(s.issuer.userId,s.approver.userId);assert.notEqual(s.issuer.userId,s.internalRecipient.userId)
  assert.equal(s.issuer.organizationId,p.party.organizationId);assert.equal(s.approver.organizationId,p.party.organizationId)
  assert(s.sourceInstrument.reference.trim());assert(/^[a-f0-9]{64}$/.test(s.sourceInstrument.sha256))
  stage='SOURCE_PHASE_AND_MANDATES'
  await scoped(s.issuer,async(tx,exec)=>{
   const phase=(await exec.query<{formal:boolean;bound:boolean}>(`SELECT EXISTS(SELECT FROM public.grievances WHERE organization_id=$1::uuid AND id=$2::uuid) formal,EXISTS(SELECT FROM public.case_authority_scopes WHERE organization_id=$1::uuid AND case_id=$2::uuid AND grievance_mirror_id=$2::uuid) bound`,[p.party.organizationId,p.caseId])).rows[0]
   assert(phase.formal&&phase.bound,'PACKET_ORIGINAL_FORMAL_ESCALATION_REQUIRED')
   const role=(await exec.query<{role:string}>(`SELECT role FROM user_management.ue_authority_membership_rows($1::uuid,ARRAY[$2]::text[]) WHERE member_active AND user_active AND lifecycle_state='active'`,[s.issuer.organizationId,s.issuer.userId])).rows[0]?.role
   assert(EXECUTIVE_OFFICES.some(r=>r===role),'PACKET_CURRENT_EXECUTIVE_OFFICE_REQUIRED')
   for(const action of ['case:read_internal','case:transition','case:export_sealed_evidence'] as const)assert.equal((await decideCase(tx,{...s.issuer,caseId:s.caseId,action})).effect,'allow')
   const mandates=(await exec.query<{id:string;principal_user_id:string;powers:string[];scope:{resourceIds:string[]};requires_acceptance:boolean;issuance_rule_id:string}>(`SELECT id::text,principal_user_id,powers,scope,requires_acceptance,issuance_rule_id::text FROM public.ue_authority_mandates WHERE organization_id=$1::uuid AND id=ANY($2::uuid[]) AND kind='executive_office' AND status='active' AND effective_at<=clock_timestamp() AND expires_at>clock_timestamp() AND revoked_at IS NULL`,[s.issuer.organizationId,[s.issuerMandateId,s.authorizerMandateId]])).rows
   assert.equal(mandates.length,2)
   const issuer=mandates.find(m=>m.id===s.issuerMandateId);assert(issuer);assert.equal(issuer.principal_user_id,s.issuer.userId);assert(issuer.requires_acceptance);assert.equal(issuer.issuance_rule_id,s.issuanceRuleId);assert.deepEqual(issuer.scope,{resourceIds:[s.caseId]});for(const power of ['read','read_internal','transition','export_sealed_evidence'])assert(issuer.powers.includes(power))
   const authorizer=mandates.find(m=>m.id===s.authorizerMandateId);assert(authorizer);assert.equal(authorizer.principal_user_id,s.approver.userId);assert(authorizer.requires_acceptance);assert.equal(authorizer.issuance_rule_id,s.issuanceRuleId);assert(authorizer.powers.includes('approve')&&authorizer.powers.includes('external_packet.authorize:low:1'));assert.deepEqual(authorizer.scope,{resourceIds:[s.caseId]})
  })
  return s
 }
 async function signature(s:ExternalPacketRuntimeSource){stage='SIGNATURE_PROFILE';return scoped(s.issuer,async(_tx,exec)=>{
  const rows=(await exec.query<{id:string;is_active:boolean;is_default:boolean}>('SELECT id::text,is_active,is_default FROM public.user_signatures WHERE organization_id=$1::uuid AND user_id=$2 ORDER BY created_at,id',[s.issuer.organizationId,s.issuer.userId])).rows
  const active=rows.find(r=>r.is_active);if(active)return active.id
  assert(!rows.some(r=>r.is_default),'PACKET_MUST_NOT_REPLACE_EXISTING_SIGNATURE_DEFAULT')
  const bytes=Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text>Owned native QA signature</text></svg>')
  const saved=await saveUserSignature({...s.issuer,displayName:'Owned native QA signatory',source:'typed',imageUrl:'data:image/svg+xml;base64,'+bytes.toString('base64'),imageHash:createHash('sha256').update(bytes).digest('hex')})
  assert.equal(saved.userId,s.issuer.userId);return saved.id
 })}
 async function prepare(s:ExternalPacketRuntimeSource,packet:{packetId:string;packetSha256:string;attestationRecordId:string},index:number,commandOnly=false){
  const recipient=parties![1-index].party.member
  const codeId=randomUUID()
  stage='RECIPIENT_CODE_CREATE'
  await scoped(recipient,tx=>createExternalRecipientCodeIn(tx,recipient,{operationId:codeId}))
  stage='RECIPIENT_CODE_READ'
  const code=await scoped(recipient,tx=>readExternalRecipientCodeIn(tx,recipient,codeId));assert.equal(code.phase,'available');assert(code.token)
  stage='RECIPIENT_LINK_SERVER_CLOCK'
  const time=await scoped(s.issuer,async(_tx,exec)=>{const at=(await exec.query<{at:string}>("SELECT date_trunc('milliseconds',clock_timestamp())::text at")).rows[0].at;return new Date(at).getTime()})
  const expiresAt=new Date(time+10*60_000).toISOString()
  stage='RECIPIENT_LINK_RECORD'
  const claim=await scoped(s.issuer,tx=>recordExternalRecipientLinkIn(tx,s.issuer,s.caseId,{operationId:randomUUID(),token:code.token,source:s.sourceInstrument.reference,effectiveAt:new Date(time-60_000).toISOString(),expiresAt:new Date(time+20*60_000).toISOString()}))
  stage='PACKET_PREPARE_CHOICES'
  const choices=await scoped(s.issuer,tx=>externalPacketChoicesIn(tx,s.issuer,s.caseId,{riskClass:'low',requiredApprovals:1,expiresAt}))
  assert(choices.recipients.some(r=>r.authorityId===claim.receiptId&&r.recipientUserId===recipient.userId&&r.recipientOrganizationId===recipient.organizationId))
  assert(choices.authorizers.some(a=>a.userId===s.approver.userId),'PACKET_GENUINE_ACCEPTED_PURPOSE_APPROVER_REQUIRED')
  assert(choices.packets.some(p=>p.packetId===packet.packetId&&p.attestationRecordId===packet.attestationRecordId&&p.hasVerifiedSignature))
  const command={operationId:randomUUID(),packetId:packet.packetId,packetSha256:packet.packetSha256,attestationRecordId:packet.attestationRecordId,representationAuthorityId:claim.receiptId,expiresAt,sourceInstrument:s.sourceInstrument,purpose:'national_lro_handoff' as const,consentWording:'I consent to this exact owned synthetic packet purpose; no provider delivery is asserted.',riskClass:'low' as const,requiredApprovals:1,approverUserIds:[s.approver.userId]}
  if(commandOnly)return {requestId:command.operationId,bindingSha256:'',command}
  stage='PACKET_REQUEST_PREPARE'
  const saved=await scoped(s.issuer,tx=>prepareExternalPacketIn(tx,s.issuer,s.caseId,command))
  stage='PACKET_ISSUER_READBACK'
  const view=await scoped(s.issuer,tx=>readExternalPacketIn(tx,s.issuer,saved.requestId));assert.equal(view.binding.containsLegalPrivilege,false,'PACKET_COMPONENT_HAS_NO_PRIVILEGED_TRANSFER_SCOPE');assert.equal(view.binding.containsMedicalOrThirdPartySensitive,false,'PACKET_COMPONENT_HAS_NO_SENSITIVE_TRANSFER_SCOPE');assert.equal(view.binding.documentClasses.length,0,'PACKET_COMPONENT_IS_METADATA_ONLY');assert.equal(view.party,'issuer');assert.equal(view.binding.representationAuthorityId,claim.receiptId)
  return {requestId:saved.requestId,bindingSha256:view.bindingSha256,command}
 }
 async function graph(index:number):Promise<Graph>{
  const s=await source(index),signatureId=await signature(s)
  stage='FINAL_LEVEL_HANDOFF_RECORD'
  const handoff=await scoped(s.issuer,()=>recordRepresentation(s.issuer,s.caseId,'final_level_handoff',{signedOnDay:new Date().toISOString().slice(0,10),receivingComponentRef:'owned-native-component',packetDocumentRefs:[s.sourceInstrument.reference],summary:'Owned synthetic native final-level packet metadata'},null))
  stage='HANDOFF_PACKET_ASSEMBLY'
  const packet=await scoped(s.issuer,tx=>buildHandoffPacketIn(tx,s.issuer,s.caseId,{recipientUserId:s.internalRecipient.userId,handoffRecordId:handoff.recordId}))
  assert.equal(packet.manifest.documents.included.length,0,'PACKET_METADATA_COMPONENT_REQUIRES_NO_INCLUDED_DOCUMENTS')
  stage='EXECUTIVE_ATTESTATION'
  const attested=await scoped(s.issuer,tx=>attestPacketIn(tx,s.issuer,s.caseId,packet.packetId,{operationId:randomUUID(),packetSha256:packet.manifest.packetSha256,signatureId,approveExactPacket:true}))
  const prepared=await prepare(s,{packetId:packet.packetId,packetSha256:packet.manifest.packetSha256,attestationRecordId:attested.recordId},index)
  stage='PACKET_MEMBER_CONSENT'
  const consent=await scoped(s.member,tx=>consentExternalPacketIn(tx,s.member,prepared.requestId,{operationId:randomUUID(),bindingSha256:prepared.bindingSha256,agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false}))
  stage='PACKET_MEMBER_READBACK'
  const view=await scoped(s.member,tx=>readExternalPacketIn(tx,s.member,prepared.requestId));assert.equal(view.party,'member');assert(view.events.some(e=>e.id===consent.eventId&&e.kind==='member_consented'&&e.recordedBy===s.member.userId))
  assert.equal(view.permissions.canDownload,false);assert.equal(view.permissions.canAcknowledge,false);assert.equal(view.delivery,'not_asserted')
  return{source:s,packetId:packet.packetId,packetSha256:packet.manifest.packetSha256,handoffRecordId:handoff.recordId,attestationRecordId:attested.recordId,requestId:prepared.requestId,eventId:consent.eventId,bindingSha256:prepared.bindingSha256}
 }
 const idFor=(table:ExternalPacketRuntimeTable,g:Graph)=>table==='grievance_handoff_packets'?g.packetId:table==='ue_external_packet_requests'?g.requestId:g.eventId
 async function bases(){if(!pairPromise)pairPromise=(async()=>{const pair:[Graph,Graph]=[await graph(0),await graph(1)];for(const table of EXTERNAL_PACKET_RUNTIME_TABLES){const ids=pair.map(g=>idFor(table,g));const rows=(await input.operator.query<Record<string,unknown>>(`SELECT *,ctid::text ue_v2_ctid FROM public.${table} WHERE id=ANY($1::uuid[])`,[ids])).rows;const a=rows.find(r=>r.id===ids[0]),b=rows.find(r=>r.id===ids[1]);assert(a&&b);seedRows[table]=[a,b]}return pair})();return pairPromise}
 async function auditFault<T>(action:string,work:()=>Promise<T>){
  const name='ue_native_packet_audit_fault';assert.equal((await input.operator.query<{present:boolean}>('SELECT to_regprocedure($1) IS NOT NULL present',[`public.${name}()`])).rows[0].present,false)
  await input.operator.query(`CREATE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='${action}' THEN RAISE EXCEPTION 'PACKET_NATIVE_AUDIT_FAULT' USING ERRCODE='22012'; END IF; RETURN NEW; END $$;CREATE TRIGGER ${name} BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.${name}()`)
  let outcome:{ok:true;value:T}|{ok:false;error:unknown};try{outcome={ok:true,value:await work()}}catch(error){outcome={ok:false,error}}
  const failures:unknown[]=[];for(const sql of [`DROP TRIGGER ${name} ON public.audit_logs`,`DROP FUNCTION public.${name}()`])try{await input.operator.query(sql)}catch(error){failures.push(error)}
  if(failures.length)throw new AggregateError(outcome.ok?failures:[outcome.error,...failures],'PACKET_NATIVE_FAULT_CLEANUP_FAILED');if(!outcome.ok)throw outcome.error;return outcome.value
 }
 async function qualifyTable(table:ExternalPacketRuntimeTable):Promise<ColumnTableReport>{
  const cases:string[]=[]
  try{
   assert(EXTERNAL_PACKET_RUNTIME_TABLES.includes(table));const pair=await bases();cases.push(`${table}:PHASE:FORMAL_AFTER_ORIGINAL_ESCALATION`,`${table}:REAL_SOURCE_COMMAND_GRAPH`)
   stage='BIDIRECTIONAL_PURPOSE_TENANT_BOUNDARY'
   for(const [i,g]of pair.entries()){
    if(table==='grievance_handoff_packets')await scoped(g.source.internalRecipient,async(_tx,exec)=>{const rows=(await exec.query<{id:string}>(`SELECT id FROM public.grievance_handoff_packets WHERE id=ANY($1::uuid[])`,[[g.packetId,pair[1-i].packetId]])).rows;assert(rows.some(r=>r.id===g.packetId));assert(!rows.some(r=>r.id===pair[1-i].packetId))})
    else{await scoped(g.source.member,tx=>readExternalPacketIn(tx,g.source.member,g.requestId));await assert.rejects(scoped(g.source.member,tx=>readExternalPacketIn(tx,g.source.member,pair[1-i].requestId)),sourceRefusal)}
   }
   cases.push(`${table}:BIDIRECTIONAL_PURPOSE_TENANT_BOUNDARY`)
   for(const [index,actorClass]of(['MEMBER','ORG_ADMIN','PLATFORM_ADMIN']as const).entries()){
    const actor=parties![0].party.classes[index],before=await history()
    stage='ACTOR_CLASS_CONTEXT'
    await within(actor,async()=>undefined,{actorClass});cases.push(`${actorClass}:LIVE_SOURCE_CLASS_VERIFIED`)
    stage='TITLE_ONLY_PURPOSE_DENIAL'
    await assert.rejects(scoped(actor,async tx=>{if(table==='grievance_handoff_packets')await buildHandoffPacketIn(tx,actor,pair[0].source.caseId,{recipientUserId:pair[0].source.internalRecipient.userId,handoffRecordId:pair[0].handoffRecordId});else await readExternalPacketIn(tx,actor,pair[0].requestId)},true),sourceRefusal);cases.push(`${actorClass}:TITLE_ONLY_PURPOSE_REFUSED`)
    async function deniedRaw(options:Parameters<typeof within>[2]={}){try{await within(actor,async(_tx,exec)=>{const rows=(await exec.query(`SELECT id FROM public.${table} WHERE id=ANY($1::uuid[])`,[[idFor(table,pair[0]),idFor(table,pair[1])]])).rows;assert.equal(rows.length,0)},options)}catch(error){if(!externalPacketNativeFailure(error,'42501'))throw error}}
    stage='RAW_CONTEXT_DENIALS'
    await deniedRaw({actorClass});cases.push(`${actorClass}:RAW_READ_BOUNDARY`)
    for(const missing of ['user','org','bearer']as const){await deniedRaw({actorClass,missing});cases.push(`${actorClass}:MISSING_${missing.toUpperCase()}_READ_DENIED`)}
    await deniedRaw({actorClass,foreignOrg:parties![1].party.organizationId});cases.push(`${actorClass}:FOREIGN_ORG_CONTEXT_READ_DENIED`)
    stage='ROW_SECURITY_BYPASS_DENIAL'
    await assert.rejects(within(actor,async(_tx,exec)=>{await exec.query('SET LOCAL row_security=off');await exec.query(`SELECT id FROM public.${table} WHERE id=$1::uuid`,[idFor(table,pair[0])])},{actorClass}),error=>externalPacketNativeFailure(error,'42501'));cases.push(`${actorClass}:ROW_SECURITY_BYPASS_DENIED`)
    stage='SYSTEM_ROLE_ESCALATION_DENIAL'
    await assert.rejects(within(actor,async(_tx,exec)=>{await exec.query('SET LOCAL ROLE union_eyes_system')},{actorClass}),error=>externalPacketNativeFailure(error,'42501'));cases.push(`${actorClass}:RUNTIME_SYSTEM_ESCALATION_DENIED`)
    stage='DENIED_HISTORY_COMPARISON'
    assert.deepEqual(await history(),before);cases.push(`${actorClass}:DENIED_HISTORY_UNCHANGED`)
   }
   stage='WRONG_BINDING_DENIAL'
   const g=pair[0],before=await history()
   if(table==='grievance_handoff_packets')await assert.rejects(scoped(g.source.issuer,tx=>attestPacketIn(tx,g.source.issuer,g.source.caseId,g.packetId,{operationId:randomUUID(),packetSha256:'0'.repeat(64),signatureId:randomUUID(),approveExactPacket:true}),true),e=>e instanceof ApiError&&e.code===ErrorCode.CONFLICT)
   else await assert.rejects(scoped(g.source.member,tx=>consentExternalPacketIn(tx,g.source.member,g.requestId,{operationId:randomUUID(),bindingSha256:'0'.repeat(64),agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false}),true),e=>e instanceof ApiError&&e.code===ErrorCode.CONFLICT)
   assert.deepEqual(await history(),before);cases.push(`${table}:WRONG_BINDING_REFUSED`)
   stage='AUDIT_FAILURE_ROLLBACK'
   if(table==='grievance_handoff_packets'){
    const start=await history();await assert.rejects(auditFault('grievance_handoff_packet.assemble',()=>scoped(g.source.issuer,tx=>buildHandoffPacketIn(tx,g.source.issuer,g.source.caseId,{recipientUserId:g.source.internalRecipient.userId,handoffRecordId:g.handoffRecordId}))),e=>externalPacketNativeFailure(e,'22012','PACKET_NATIVE_AUDIT_FAULT'));assert.deepEqual(await history(),start)
   }else{
    // Real code+pending claim are established before the snapshot. The request lane faults the FIRST prepare; event lane first commits a real preparation.
    const prepared=await prepare(g.source,g,0,table==='ue_external_packet_requests')
    if(table==='ue_external_packet_requests'){
     const start=await history();await assert.rejects(auditFault('external_packet.prepared',()=>scoped(g.source.issuer,tx=>prepareExternalPacketIn(tx,g.source.issuer,g.source.caseId,prepared.command))),e=>externalPacketNativeFailure(e,'22012','PACKET_NATIVE_AUDIT_FAULT'));assert.deepEqual(await history(),start)
    }else{const start=await history();await assert.rejects(auditFault('external_packet.member_consented',()=>scoped(g.source.member,tx=>consentExternalPacketIn(tx,g.source.member,prepared.requestId,{operationId:randomUUID(),bindingSha256:prepared.bindingSha256,agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false}))),e=>externalPacketNativeFailure(e,'22012','PACKET_NATIVE_AUDIT_FAULT'));assert.deepEqual(await history(),start)}
   }
   cases.push(`${table}:AUDIT_FAILURE_ROLLBACK`);const report:ColumnTableReport={table,status:'PASS',cases};assert(externalPacketRuntimeReportComplete(report));return report
  }catch(error){return{table,status:'FAIL',cases,failure:`${stage}:${failureSummary(error)}`}}
 }
 return{qualifyTable,seedRows,end:()=>harness.end()}
}
