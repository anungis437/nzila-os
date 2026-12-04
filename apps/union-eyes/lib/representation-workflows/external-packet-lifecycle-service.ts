/** Production packet actions. Current SQL purposes bind the actual session;
 * typed application MACs bind the exact immutable source and provider bytes.
 * An ACK is accepted only after a verified release, never from generic audit. */
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {ApiError} from '@/lib/api/errors'
import {bindSessionActor,isUuid} from '@/lib/authority/store/executor'
import {drizzleExecutor,kernelDeps} from '@/lib/authority/store/route-adapter'
import {recordApprovalDecision} from '@/lib/authority/store/mutations'
import {withRLSContext,type RLSTx} from '@/lib/db/with-rls-context'
import type {RepresentationActor} from './service'
import {ExternalPacketConsentCommandSchema,ExternalPacketIssueCommandSchema,ExternalPacketEventSchema,ExternalPacketRecordedViewSchema,ExternalPacketPermissionSchema,
 ExternalPacketApprovalCommandSchema,ExternalPacketRevokeCommandSchema,ExternalPacketAcknowledgeCommandSchema,
 type ExternalPacketBinding,type ExternalPacketGrant,type ExternalPacketRelease} from './external-packet-contract'
import {externalPacketBindingHash,sealExternalPacketGrant,sealExternalPacketReceipt,
 verifiedExternalPacketGrant,verifiedExternalPacketRelease,verifiedExternalPacketReceipt} from './external-packet-seal'

const uuid=z.string().uuid(),instant=z.string().datetime({offset:true}),digest=z.string().regex(/^[a-f0-9]{64}$/)
const eventSchema=ExternalPacketEventSchema,viewSchema=ExternalPacketRecordedViewSchema,permissionSchema=ExternalPacketPermissionSchema
const acceptedSchema=z.object({eventId:uuid,recordedAt:instant,recordedNow:z.boolean()}).strict()
export type ExternalPacketEvent=z.infer<typeof eventSchema>
export type ExternalPacketView=z.infer<typeof viewSchema>
const unavailable=()=>ApiError.forbidden('This exact external packet action is unavailable. Reload its current receipt.')
const conflict=()=>ApiError.conflict('This operation has different immutable details. Recover its original packet receipt.')

export async function externalPacketActorIn(tx:RLSTx,actor:RepresentationActor){
 if(!isUuid(actor.organizationId))throw unavailable()
 const exec=drizzleExecutor(tx);await bindSessionActor(exec,actor.userId)
 if((await exec.query<{org:string|null}>("SELECT nullif(current_setting('app.current_org_id',true),'') org")).rows[0]?.org!==actor.organizationId)
  throw unavailable()
 return exec
}
export async function externalPacketNowIn(tx:RLSTx){
 const value=(await drizzleExecutor(tx).query<{at:string}>("SELECT date_trunc('milliseconds',clock_timestamp())::text at")).rows[0]?.at
 if(!value||!Number.isFinite(Date.parse(value)))throw Error('External packet server clock is unavailable')
 return new Date(value).toISOString()
}
function bindView(v:ExternalPacketView,actor:RepresentationActor,requestId:string){
 const b=v.binding
 if(v.requestId!==requestId||b.requestId!==requestId||v.organizationId!==b.organizationId||v.caseId!==b.caseId
  ||externalPacketBindingHash(b)!==v.bindingSha256)throw Error('External packet source response mismatch')
 const expected=v.party==='issuer'?b.issuerUserId:v.party==='member'?b.representedMemberUserId:v.party==='recipient'?b.representativeUserId:null
 if((expected!==null&&expected!==actor.userId)||(v.party==='approver'&&!b.approverUserIds.includes(actor.userId))
  ||actor.organizationId!==(v.party==='recipient'?b.representativeOrganizationId:b.organizationId))throw Error('External packet party response mismatch')
 for(const e of v.events)if(e.payload!==null){
  if(e.payload.bindingSha256!==v.bindingSha256)throw Error('External packet event binding mismatch')
  if(e.kind==='grant_issued'){
   const grant=verifiedExternalPacketGrant(e.payload.grant,b)
   if(e.recordedBy!==b.issuerUserId||e.operationId!==grant.operationId||Date.parse(e.recordedAt)!==Date.parse(grant.issuedAt))throw Error('External packet grant receipt mismatch')
  }
 }
 return v
}
export async function readExternalPacketIn(tx:RLSTx,actor:RepresentationActor,requestId:string){
 if(!isUuid(requestId))throw unavailable();requestId=requestId.toLowerCase()
 const exec=await externalPacketActorIn(tx,actor)
 const raw=(await exec.query<{value:unknown}>('SELECT public.ue_external_packet_read_v1($1::uuid) value',[requestId])).rows[0]?.value
 if(!raw)throw unavailable()
 const v=bindView(viewSchema.parse(raw),actor,requestId)
 const rawPermission=(await exec.query<{value:unknown}>('SELECT public.ue_external_packet_permissions_v1($1::uuid) value',[requestId])).rows[0]?.value
 if(!rawPermission)throw unavailable()
 const permissions=permissionSchema.parse(rawPermission)
 if(permissions.requestId!==requestId||permissions.party!==v.party)throw Error('External packet permissions response mismatch')
 // A raw SQL row with a plausible hex string is not a server-signed release.
 // All available exact grant/release/receipt payloads are independently MAC
 // checked before the UI can advertise download or acknowledged status.
 const grant=v.events.find(e=>e.kind==='grant_issued'&&e.payload?.grant)
 if(grant){
  for(const release of v.events.filter(e=>e.kind==='archive_released'&&e.payload?.release)){
   const value=verifiedExternalPacketRelease(release.payload!.release,v.binding,grant.id,grant.payload!.grant)
   if(value.releaseId!==release.id||value.operationId!==release.operationId||value.releasedBy!==release.recordedBy
    ||Date.parse(value.releasedAt)!==Date.parse(release.recordedAt))throw Error('External packet release receipt mismatch')
  }
  for(const receipt of v.events.filter(e=>e.kind==='recipient_acknowledged'&&e.payload?.receipt)){
   const release=v.events.find(e=>e.kind==='archive_released'&&e.id===(receipt.payload!.receipt as {releaseId?:unknown}).releaseId)
   if(!release?.payload?.release)throw Error('External packet receipt has no verified release')
   const value=verifiedExternalPacketReceipt(receipt.payload!.receipt,v.binding,grant.id,grant.payload!.grant,release.payload.release)
   if(value.receiptId!==receipt.id||value.operationId!==receipt.operationId||value.acknowledgedBy!==receipt.recordedBy
    ||Date.parse(value.acknowledgedAt)!==Date.parse(receipt.recordedAt))throw Error('External packet recipient receipt mismatch')
  }
 }else if(permissions.canDownload||permissions.canAcknowledge)throw Error('External packet release has no verified grant')
 return{...v,permissions,delivery:'not_asserted' as const}
}
export async function listExternalPacketsIn(tx:RLSTx,actor:RepresentationActor,after:{createdAt:string;requestId:string}|null=null){
 const exec=await externalPacketActorIn(tx,actor)
 if(after){instant.parse(after.createdAt);uuid.parse(after.requestId)}
 const raw=(await exec.query<{value:unknown}>('SELECT public.ue_external_packet_list_v1($1::timestamptz,$2::uuid) value',
 [after?.createdAt??null,after?.requestId??null])).rows[0]?.value
 if(!raw)throw unavailable()
 return z.object({requests:z.array(z.object({requestId:uuid,createdAt:instant}).strict()).max(50),hasNext:z.boolean(),
  cursor:z.object({createdAt:instant,requestId:uuid}).strict().nullable()}).strict().parse(raw)
}
export async function appendExternalPacketEventIn(tx:RLSTx,actor:RepresentationActor,view:ExternalPacketView,
 input:{eventId:string;kind:ExternalPacketEvent['kind'];operationId:string;at:string;payload:Record<string,unknown>}){
 if(input.payload.bindingSha256!==view.bindingSha256)throw Error('External packet append binding mismatch')
 const exec=await externalPacketActorIn(tx,actor)
 const raw=(await exec.query<{value:unknown}>(`SELECT public.ue_external_packet_append_v1($1::uuid,$2::text,$3::uuid,$4::uuid,$5::timestamptz,$6::jsonb) value`,
 [view.requestId,input.kind,input.eventId,input.operationId,input.at,JSON.stringify(input.payload)])).rows[0]?.value
 if(!raw)throw unavailable()
 const saved=acceptedSchema.parse(raw)
 if(saved.recordedNow&&(saved.eventId!==input.eventId||Date.parse(saved.recordedAt)!==Date.parse(input.at)))throw Error('External packet append receipt mismatch')
 // The fixed SQL constructor writes its exact source-organization audit and
 // deferred current-authority check atomically. A foreign recipient never
 // receives general cross-tenant audit INSERT or an impersonated session.
 return{accepted:true as const,requestId:view.requestId,eventId:saved.eventId,operationId:input.operationId,replay:!saved.recordedNow}
}
function replay(view:ExternalPacketView,actor:RepresentationActor,operationId:string,kind:ExternalPacketEvent['kind'],matches:(e:ExternalPacketEvent)=>boolean){
 const prior=view.events.find(e=>e.operationId===operationId&&e.recordedBy===actor.userId)
 if(!prior)return null
 if(prior.kind!==kind||!matches(prior))throw conflict()
 return{accepted:true as const,requestId:view.requestId,eventId:prior.id,operationId,replay:true}
}
function boundCommand(view:ExternalPacketView,hash:string){if(view.bindingSha256!==hash)throw conflict()}
export async function consentExternalPacketIn(tx:RLSTx,actor:RepresentationActor,requestId:string,input:unknown){
 const command=ExternalPacketConsentCommandSchema.parse(input),view=await readExternalPacketIn(tx,actor,requestId);boundCommand(view,command.bindingSha256)
 const prior=replay(view,actor,command.operationId,'member_consented',e=>!!e.payload&&e.payload.agreeExactPurpose===true
  &&e.payload.acknowledgePrivilegedContent===command.acknowledgePrivilegedContent
  &&e.payload.acknowledgeMedicalOrThirdPartyContent===command.acknowledgeMedicalOrThirdPartyContent)
 if(prior)return prior
 if(!view.permissions.canConsent||view.party!=='member')throw unavailable()
 const {operationId,...payload}=command
 return appendExternalPacketEventIn(tx,actor,view,{kind:'member_consented',eventId:randomUUID(),operationId,at:await externalPacketNowIn(tx),payload})
}
export async function revokeExternalPacketIn(tx:RLSTx,actor:RepresentationActor,requestId:string,input:unknown,scope:'member'|'issuer'){
 const command=ExternalPacketRevokeCommandSchema.parse(input),view=await readExternalPacketIn(tx,actor,requestId);boundCommand(view,command.bindingSha256)
 const kind=scope==='member'?'member_withdrew':'grant_revoked'
 const prior=replay(view,actor,command.operationId,kind,e=>e.payload?.reason===command.reason);if(prior)return prior
 if(view.party!==scope||!(scope==='member'?view.permissions.canWithdraw:view.permissions.canRevoke))throw unavailable()
 const {operationId,...payload}=command
 return appendExternalPacketEventIn(tx,actor,view,{kind,eventId:randomUUID(),operationId,at:await externalPacketNowIn(tx),payload})
}
export async function approveExternalPacketIn(tx:RLSTx,actor:RepresentationActor,requestId:string,input:unknown){
 const command=ExternalPacketApprovalCommandSchema.parse(input),view=await readExternalPacketIn(tx,actor,requestId);boundCommand(view,command.bindingSha256)
 const prior=replay(view,actor,command.operationId,'approval_cast',e=>e.payload?.decision===command.decision&&e.payload?.rationale===command.rationale)
 if(prior)return prior
 if(!view.permissions.canApprove||view.party!=='approver')throw unavailable()
 const decision=await recordApprovalDecision(drizzleExecutor(tx),kernelDeps,{organizationId:actor.organizationId,
  approvalRequestId:view.binding.approvalRequestId,approverUserId:actor.userId,decision:command.decision,rationale:command.rationale,delegationId:null})
 return appendExternalPacketEventIn(tx,actor,view,{kind:'approval_cast',eventId:randomUUID(),operationId:command.operationId,
  at:await externalPacketNowIn(tx),payload:{bindingSha256:view.bindingSha256,decisionId:decision.decisionId,decision:command.decision,rationale:command.rationale}})
}
function tuple(b:ExternalPacketBinding,hash:string){return{requestId:b.requestId,organizationId:b.organizationId,caseId:b.caseId,
 packetId:b.packetId,packetSha256:b.packetSha256,bindingSha256:hash,representativeUserId:b.representativeUserId,
 representativeOrganizationId:b.representativeOrganizationId,attestationRecordId:b.attestationRecordId,attestationSeal:b.attestationSeal}}
export async function issueExternalPacketIn(tx:RLSTx,actor:RepresentationActor,requestId:string,input:unknown){
 const command=ExternalPacketIssueCommandSchema.parse(input),view=await readExternalPacketIn(tx,actor,requestId);boundCommand(view,command.bindingSha256)
 const prior=replay(view,actor,command.operationId,'grant_issued',e=>(e.payload?.grant as Partial<ExternalPacketGrant>|undefined)?.signatureId===command.signatureId)
 if(prior)return prior
 if(!view.permissions.canIssue||view.party!=='issuer')throw unavailable()
 const consent=view.events.find(e=>e.kind==='member_consented'&&e.recordedBy===view.binding.representedMemberUserId)
 if(!consent)throw unavailable()
 const profile=(await drizzleExecutor(tx).query<{image_hash:string;display_name:string;display_title:string|null}>(`SELECT image_hash,display_name,display_title
  FROM public.user_signatures WHERE organization_id=$1::uuid AND user_id=$2 AND id=$3::uuid AND is_active=true FOR SHARE`,
 [actor.organizationId,actor.userId,command.signatureId])).rows[0]
 if(!profile)throw ApiError.forbidden('Choose your own current saved signature.')
 const at=await externalPacketNowIn(tx),grant=sealExternalPacketGrant({purpose:'ue-external-packet-grant/1',...tuple(view.binding,view.bindingSha256),
  operationId:command.operationId,consentRecordId:consent.id,approvalRequestId:view.binding.approvalRequestId,issuedBy:actor.userId,
  issuedAt:at,expiresAt:view.binding.expiresAt,signatureId:command.signatureId,imageHash:profile.image_hash,displayName:profile.display_name,
  displayTitle:profile.display_title},view.binding)
 return appendExternalPacketEventIn(tx,actor,view,{kind:'grant_issued',eventId:randomUUID(),operationId:command.operationId,at,
  payload:{bindingSha256:view.bindingSha256,grant}})
}
export async function acknowledgeExternalPacketIn(tx:RLSTx,actor:RepresentationActor,requestId:string,input:unknown){
 const command=ExternalPacketAcknowledgeCommandSchema.parse(input),view=await readExternalPacketIn(tx,actor,requestId);boundCommand(view,command.bindingSha256)
 const prior=replay(view,actor,command.operationId,'recipient_acknowledged',e=>{
  const v=e.payload?.receipt as Partial<ReturnType<typeof sealExternalPacketReceipt>>|undefined
  return v?.releaseId===command.releaseId&&v.archiveSha256===command.archiveSha256&&v.releaseSeal===command.releaseSeal
 });if(prior)return prior
 if(!view.permissions.canAcknowledge||view.party!=='recipient')throw unavailable()
 const grant=view.events.find(e=>e.kind==='grant_issued'),release=view.events.find(e=>e.kind==='archive_released'&&e.id===command.releaseId)
 if(!grant?.payload?.grant||!release?.payload?.release)throw unavailable()
 const released=verifiedExternalPacketRelease(release.payload.release,view.binding,grant.id,grant.payload.grant)
 if(released.archiveSha256!==command.archiveSha256||released.seal!==command.releaseSeal)throw conflict()
 const eventId=randomUUID(),at=await externalPacketNowIn(tx),receipt=sealExternalPacketReceipt({purpose:'ue-external-packet-receipt/1',
  ...tuple(view.binding,view.bindingSha256),operationId:command.operationId,receiptId:eventId,grantRecordId:grant.id,
  grantSeal:verifiedExternalPacketGrant(grant.payload.grant,view.binding).seal,releaseId:release.id,releaseSeal:released.seal,
  archiveSha256:released.archiveSha256,acknowledgedBy:actor.userId,acknowledgedAt:at},view.binding,grant.id,grant.payload.grant,released)
 return appendExternalPacketEventIn(tx,actor,view,{kind:'recipient_acknowledged',eventId,operationId:command.operationId,at,
  payload:{bindingSha256:view.bindingSha256,receipt}})
}
export const readExternalPacket=(actor:RepresentationActor,id:string)=>withRLSContext({organizationId:actor.organizationId},tx=>readExternalPacketIn(tx,actor,id))
export const listExternalPackets=(actor:RepresentationActor,after:Parameters<typeof listExternalPacketsIn>[2]=null)=>withRLSContext({organizationId:actor.organizationId},tx=>listExternalPacketsIn(tx,actor,after))
export const consentExternalPacket=(actor:RepresentationActor,id:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},tx=>consentExternalPacketIn(tx,actor,id,input))
export const revokeExternalPacket=(actor:RepresentationActor,id:string,input:unknown,scope:'member'|'issuer')=>withRLSContext({organizationId:actor.organizationId},tx=>revokeExternalPacketIn(tx,actor,id,input,scope))
export const approveExternalPacket=(actor:RepresentationActor,id:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},tx=>approveExternalPacketIn(tx,actor,id,input))
export const issueExternalPacket=(actor:RepresentationActor,id:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},tx=>issueExternalPacketIn(tx,actor,id,input))
export const acknowledgeExternalPacket=(actor:RepresentationActor,id:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},tx=>acknowledgeExternalPacketIn(tx,actor,id,input))
export type VerifiedExternalPacketGrant=ExternalPacketGrant
export type VerifiedExternalPacketRelease=ExternalPacketRelease
