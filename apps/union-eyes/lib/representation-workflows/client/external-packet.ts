/** One immutable command, independent current readback, no secret or pending
 * body in URLs/storage. A recorded release without bytes is not a download. */
import {z} from 'zod'
import {envelopeData,isRecord,envelopeRows} from '@/lib/client/api-envelope'
import {readHandoffArchive} from './handoff-archive'
import {ExternalPacketStateSchema,ExternalPacketActionCommandSchema,ExternalPacketPrepareCommandSchema,
 ExternalPacketDownloadCommandSchema,ExternalPacketGrantSchema,ExternalPacketReleaseSchema,ExternalPacketReceiptSchema,
 ExternalPacketChoiceSchema,ExternalPacketChoiceQuerySchema,
 type ExternalPacketState,type ExternalPacketActionCommand,type ExternalPacketPrepareCommand} from '../external-packet-contract'
type FetchLike=(url:string,init?:RequestInit)=>Promise<Response>
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),instant=z.string().datetime({offset:true})
const accepted=z.object({accepted:z.literal(true),requestId:uuid,eventId:uuid,operationId:uuid,replay:z.boolean()}).strict()
const prepared=z.object({accepted:z.literal(true),requestId:uuid,operationId:uuid,replay:z.boolean()}).strict()
const list=z.object({requests:z.array(z.object({requestId:uuid,createdAt:instant}).strict()).max(50),hasNext:z.boolean(),
 cursor:z.object({createdAt:instant,requestId:uuid}).strict().nullable()}).strict()
export class ExternalPacketClientError extends Error{constructor(readonly status:number,readonly code:'request'|'invalid'|'unconfirmed'){super(code)}}
export type ExternalPacketScope={organizationId:string;actorUserId:string;requestId:string}
export type PendingExternalPacketAction=Readonly<ExternalPacketScope&{command:ExternalPacketActionCommand;attempted:boolean;accepted:boolean;eventId?:string}>
export type PendingExternalPacketPrepare=Readonly<{organizationId:string;actorUserId:string;caseId:string;command:ExternalPacketPrepareCommand;attempted:boolean;accepted:boolean}>
export type PendingExternalPacketDownload=Readonly<ExternalPacketScope&{command:z.infer<typeof ExternalPacketDownloadCommandSchema>;
 attempted:boolean;bytes?:Uint8Array;releaseId?:string;archiveSha256?:string;releaseSeal?:string}>
const base='/api/representation/external-packets',url=(id:string)=>base+'/'+encodeURIComponent(uuid.parse(id))
async function request<T>(path:string,schema:z.ZodType<T>,options:RequestInit={},fetcher:FetchLike=fetch){
 const r=await fetcher(path,{...options,cache:'no-store',credentials:'same-origin',headers:{Accept:'application/json',
  ...(options.body?{'Content-Type':'application/json'}:{}),...options.headers}})
 if(!r.ok)throw new ExternalPacketClientError(r.status,'request')
 let body:unknown
 try{const text=await r.text();if(text.length>1048576)throw Error('bounded response');body=JSON.parse(text)}catch{throw new ExternalPacketClientError(r.status,'invalid')}
 if(!isRecord(body)||body.success!==true)throw new ExternalPacketClientError(r.status,'invalid')
 const parsed=schema.safeParse(envelopeData(body));if(!parsed.success)throw new ExternalPacketClientError(r.status,'invalid')
 return parsed.data
}
export async function loadExternalPacket(scope:ExternalPacketScope,fetcher:FetchLike=fetch,signal?:AbortSignal){
 const value=await request(url(scope.requestId),ExternalPacketStateSchema,{signal},fetcher),b=value.binding
 const person=value.party==='issuer'?b.issuerUserId:value.party==='member'?b.representedMemberUserId:value.party==='recipient'?b.representativeUserId:null
 if(value.requestId!==uuid.parse(scope.requestId)||b.requestId!==value.requestId||value.organizationId!==b.organizationId||value.caseId!==b.caseId
  ||value.permissions.requestId!==value.requestId||value.permissions.party!==value.party
  ||uuid.parse(scope.organizationId)!==(value.party==='recipient'?b.representativeOrganizationId:b.organizationId)
  ||(person!==null?person!==scope.actorUserId:!b.approverUserIds.includes(scope.actorUserId)))throw new ExternalPacketClientError(200,'invalid')
 return value
}
export const listExternalPacketReceipts=(after:z.infer<typeof list>['cursor']=null,fetcher:FetchLike=fetch,signal?:AbortSignal)=>
 request(base+(after?'?afterAt='+encodeURIComponent(after.createdAt)+'&afterId='+encodeURIComponent(after.requestId):''),list,{signal},fetcher)
export async function loadExternalPacketChoices(organizationId:string,caseId:string,input:z.infer<typeof ExternalPacketChoiceQuerySchema>,fetcher:FetchLike=fetch,signal?:AbortSignal){
 const query=ExternalPacketChoiceQuerySchema.parse(input),result=await request('/api/grievances/'+encodeURIComponent(uuid.parse(caseId))+'/external-packets?'+new URLSearchParams({
  riskClass:query.riskClass,requiredApprovals:String(query.requiredApprovals),expiresAt:query.expiresAt}),ExternalPacketChoiceSchema,{signal},fetcher)
 if(result.organizationId!==uuid.parse(organizationId)||result.caseId!==uuid.parse(caseId)||result.riskClass!==query.riskClass
  ||result.requiredApprovals!==query.requiredApprovals||Date.parse(result.expiresAt)!==Date.parse(query.expiresAt))throw new ExternalPacketClientError(200,'invalid')
 return result
}
const stop=(e:unknown)=>e instanceof ExternalPacketClientError&&[401,429].includes(e.status)
function actionMatches(view:ExternalPacketState,intent:PendingExternalPacketAction){
 const e=view.events.find(e=>e.operationId===intent.command.input.operationId&&e.recordedBy===intent.actorUserId)
 if(!e||!e.payload||e.payload.bindingSha256!==intent.command.input.bindingSha256||(intent.eventId&&e.id!==intent.eventId))return false
 const c=intent.command,p=e.payload
 if(c.action==='consent')return e.kind==='member_consented'&&p.agreeExactPurpose===true&&p.acknowledgePrivilegedContent===c.input.acknowledgePrivilegedContent
  &&p.acknowledgeMedicalOrThirdPartyContent===c.input.acknowledgeMedicalOrThirdPartyContent
 if(c.action==='approve')return e.kind==='approval_cast'&&p.decision===c.input.decision&&p.rationale===c.input.rationale
 if(c.action==='withdraw'||c.action==='revoke')return e.kind===(c.action==='withdraw'?'member_withdrew':'grant_revoked')&&p.reason===c.input.reason
 if(c.action==='issue'){
  const g=ExternalPacketGrantSchema.safeParse(p.grant)
  return e.kind==='grant_issued'&&g.success&&g.data.signatureId===c.input.signatureId&&g.data.issuedBy===intent.actorUserId
   &&g.data.requestId===view.requestId&&g.data.operationId===c.input.operationId&&g.data.bindingSha256===view.bindingSha256
 }
 const receipt=ExternalPacketReceiptSchema.safeParse(p.receipt)
 return e.kind==='recipient_acknowledged'&&receipt.success&&receipt.data.acknowledgedBy===intent.actorUserId
  &&receipt.data.releaseId===c.input.releaseId&&receipt.data.releaseSeal===c.input.releaseSeal&&receipt.data.archiveSha256===c.input.archiveSha256
  &&receipt.data.operationId===c.input.operationId&&receipt.data.requestId===view.requestId&&receipt.data.bindingSha256===view.bindingSha256
}
export async function retryExternalPacketAction(intent:PendingExternalPacketAction,fetcher:FetchLike=fetch,signal?:AbortSignal){
 let pending={...intent,command:ExternalPacketActionCommandSchema.parse(intent.command)},view:ExternalPacketState|null=null
 const read=async()=>{const v=await loadExternalPacket(pending,fetcher,signal)
  if(v.bindingSha256!==pending.command.input.bindingSha256)throw new ExternalPacketClientError(200,'invalid')
  return v}
 if(pending.attempted){try{view=await read();if(actionMatches(view,pending))return{verified:true as const,pending,view}
  if(pending.accepted)return{verified:false as const,pending,view}
 }catch(e){if(signal?.aborted||pending.accepted||stop(e))return{verified:false as const,pending,view:null}}}
 pending={...pending,attempted:true}
 try{const result=await request(url(pending.requestId)+'/actions',accepted,{method:'POST',signal,body:JSON.stringify(pending.command)},fetcher)
  if(result.requestId!==uuid.parse(pending.requestId)||result.operationId!==pending.command.input.operationId)throw new ExternalPacketClientError(200,'invalid')
  pending={...pending,accepted:true,eventId:result.eventId}
 }catch(e){if(signal?.aborted||stop(e))return{verified:false as const,pending,view:null}}
 try{view=await read();return{verified:actionMatches(view,pending),pending,view}}catch{return{verified:false as const,pending,view:null}}
}
function prepareMatches(view:ExternalPacketState,pending:PendingExternalPacketPrepare){
 const c=pending.command,b=view.binding
 return view.party==='issuer'&&b.issuerUserId===pending.actorUserId&&view.caseId===uuid.parse(pending.caseId)&&b.requestId===c.operationId
  &&b.packetId===c.packetId&&b.packetSha256===c.packetSha256&&b.attestationRecordId===c.attestationRecordId&&b.representationAuthorityId===c.representationAuthorityId
  &&Date.parse(b.expiresAt)===Date.parse(c.expiresAt)&&b.sourceInstrument.reference===c.sourceInstrument.reference&&b.sourceInstrument.sha256===c.sourceInstrument.sha256
  &&b.consentWording===c.consentWording&&b.riskClass===c.riskClass&&b.requiredApprovals===c.requiredApprovals&&JSON.stringify(b.approverUserIds)===JSON.stringify(c.approverUserIds)
}
export async function retryExternalPacketPrepare(intent:PendingExternalPacketPrepare,fetcher:FetchLike=fetch,signal?:AbortSignal){
 let pending={...intent,command:ExternalPacketPrepareCommandSchema.parse(intent.command)}
 const read=async()=>{const v=await loadExternalPacket({...pending,requestId:pending.command.operationId},fetcher,signal)
  if(!prepareMatches(v,pending))throw new ExternalPacketClientError(200,'invalid');return v}
 if(pending.attempted){try{return{verified:true as const,pending,view:await read()}}catch(e){
  if(signal?.aborted||pending.accepted||stop(e))return{verified:false as const,pending,view:null}}}
 pending={...pending,attempted:true}
 try{const result=await request('/api/grievances/'+encodeURIComponent(uuid.parse(pending.caseId))+'/external-packets',prepared,
  {method:'POST',signal,body:JSON.stringify(pending.command)},fetcher)
  if(result.requestId!==pending.command.operationId||result.operationId!==pending.command.operationId)throw new ExternalPacketClientError(200,'invalid')
  pending={...pending,accepted:true}
 }catch(e){if(signal?.aborted||stop(e))return{verified:false as const,pending,view:null}}
 try{return{verified:true as const,pending,view:await read()}}catch{return{verified:false as const,pending,view:null}}
}
export async function retryExternalPacketDownload(intent:PendingExternalPacketDownload,fetcher:FetchLike=fetch,signal=new AbortController().signal){
 let pending={...intent,command:ExternalPacketDownloadCommandSchema.parse(intent.command)}
 const unconfirmed=()=>({verified:false as const,pending:{...pending,bytes:undefined},view:null})
 // An accepted row cannot substitute for received bytes. Cached private bytes
 // are released to the UI only after a CURRENT exact receipt readback.
 const verify=async()=>{
  const view=await loadExternalPacket(pending,fetcher,signal)
  if(view.party!=='recipient'||!view.permissions.canDownload||view.bindingSha256!==pending.command.bindingSha256)throw new ExternalPacketClientError(200,'unconfirmed')
  const record=view.events.find(e=>e.kind==='archive_released'&&e.operationId===pending.command.operationId&&e.recordedBy===pending.actorUserId)
  const parsed=ExternalPacketReleaseSchema.safeParse(record?.payload?.release)
  if(!parsed.success||!pending.bytes||parsed.data.releaseId!==pending.releaseId||parsed.data.seal!==pending.releaseSeal
   ||parsed.data.archiveSha256!==pending.archiveSha256||parsed.data.requestId!==view.requestId
   ||parsed.data.representativeUserId!==pending.actorUserId||parsed.data.representativeOrganizationId!==uuid.parse(pending.organizationId)
   ||parsed.data.sizeBytes!==pending.bytes.length)throw new ExternalPacketClientError(200,'unconfirmed')
  // Verify the actual retained bytes against the authoritative current release,
  // not only the transport's separate (self-consistent) digest header. A typed
  // array can also change after an earlier attempt without changing its length.
  const bytes=new Uint8Array(pending.bytes)
  const actualHash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('')
  if(signal.aborted||actualHash!==parsed.data.archiveSha256)throw new ExternalPacketClientError(200,'unconfirmed')
  return{view,release:parsed.data,bytes}
 }
 if(pending.bytes){try{return{verified:true as const,pending,...await verify()}}catch{return unconfirmed()}}
 try{
  const before=await loadExternalPacket(pending,fetcher,signal)
  if(before.party!=='recipient'||!before.permissions.canDownload||before.bindingSha256!==pending.command.bindingSha256)throw new ExternalPacketClientError(200,'unconfirmed')
  pending={...pending,attempted:true}
  const response=await fetcher(url(pending.requestId)+'/download',{method:'POST',signal,cache:'no-store',credentials:'same-origin',
   headers:{'Content-Type':'application/json',Accept:'application/zip'},body:JSON.stringify(pending.command)})
  if(!response.ok)throw new ExternalPacketClientError(response.status,'request')
  if(response.headers.get('X-UE-Packet-Request-Id')!==uuid.parse(pending.requestId)||response.headers.get('X-UE-Packet-Purpose')!=='national_lro_handoff'
   ||response.headers.get('X-UE-Packet-Binding-Sha256')!==pending.command.bindingSha256
   ||response.headers.get('X-UE-Packet-Source-Organization')!==before.binding.organizationId)throw new ExternalPacketClientError(200,'invalid')
  const bytes=await readHandoffArchive(response,{organizationId:uuid.parse(pending.organizationId),grievanceId:before.caseId,
   packetId:before.binding.packetId,sourcePacketSha256:before.binding.packetSha256,actorId:pending.actorUserId},signal)
  pending={...pending,bytes,releaseId:uuid.parse(response.headers.get('X-UE-Packet-Release-Id')),
   archiveSha256:z.string().regex(/^[a-f0-9]{64}$/).parse(response.headers.get('X-UE-Packet-Archive-Sha256')),
   releaseSeal:z.string().regex(/^[a-f0-9]{64}$/).parse(response.headers.get('X-UE-Packet-Release-Seal'))}
  return{verified:true as const,pending,...await verify()}
 }catch{return unconfirmed()}
}
const profiles=z.array(z.object({id:uuid,displayName:z.string(),displayTitle:z.string().nullable().optional(),imageHash:z.string().regex(/^[a-f0-9]{64}$/),isActive:z.boolean()}).passthrough())
export async function loadExternalPacketSignatureProfiles(fetcher:FetchLike=fetch,signal?:AbortSignal){
 const r=await fetcher('/api/correspondence/signatures',{signal,cache:'no-store',credentials:'same-origin'})
 if(!r.ok)throw new ExternalPacketClientError(r.status,'request')
 return profiles.parse(envelopeRows(await r.json())).filter(p=>p.isActive)
}
