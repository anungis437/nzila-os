/** A distinct external-purpose archive, preserving the original signed packet.
 * Its immutable storage intent is NOT a delivery or recipient receipt. Only the
 * live-authorized service may settle a release after actual storage readback.
 */
import {createHash,createHmac,timingSafeEqual} from 'node:crypto'
import {PassThrough} from 'node:stream'
import archiver from 'archiver'
import {z} from 'zod'
import {canonicalPythonJson} from '@/lib/audit/canonical-audit-chain'
import {verifyHandoffArchiveSource} from './handoff-archive-contract'
import {packetSourceFingerprint} from './packet-lifecycle-source'
import {sha256Of} from './packet-digest'
import {verifiedPacketAttestation,packetLifecycleKey} from './packet-lifecycle-seal'
import {externalPacketBindingHash,verifiedExternalPacketGrant} from './external-packet-seal'
import type {ExternalPacketBinding} from './external-packet-contract'
import {HANDOFF_MAX_DOCUMENTS,HANDOFF_MAX_FILE_BYTES,HANDOFF_MAX_TOTAL_BYTES,HANDOFF_MAX_ARCHIVE_BYTES,
 type HandoffArchiveFile} from './handoff-archive-format'

const uuid=z.string().uuid(),hash=z.string().regex(/^[a-f0-9]{64}$/)
export const ExternalPacketArchiveIntentSchema=z.object({purpose:z.literal('ue-external-packet-archive-intent/1'),format:z.literal('ue-external-packet-archive/1'),
 requestId:uuid,organizationId:uuid,caseId:uuid,packetId:uuid,packetSha256:hash,bindingSha256:hash,
 representativeUserId:z.string().min(1).max(255),representativeOrganizationId:uuid,operationId:uuid,
 grantRecordId:uuid,grantSeal:hash,preparedAt:z.string().datetime({offset:true}),
 envelopeSeal:hash,archiveSha256:hash,sizeBytes:z.number().int().positive().max(HANDOFF_MAX_ARCHIVE_BYTES),seal:hash}).strict()
export type ExternalPacketArchiveIntent=z.infer<typeof ExternalPacketArchiveIntentSchema>
type Source=ReturnType<typeof verifyHandoffArchiveSource>
export type ExternalPacketArchiveInput={binding:ExternalPacketBinding;grantRecordId:string;grant:unknown;attestation:unknown;
 source:Source;files:readonly HandoffArchiveFile[];operationId:string;preparedAt:string}
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex')
const sign=(value:{purpose:string},key:string)=>createHmac('sha256',key).update(value.purpose+'\n'+canonicalPythonJson(value)).digest('hex')

/** No arbitrary URL, path, filename or uploaded ZIP enters this constructor. */
function entries(input:ExternalPacketArchiveInput,key:string){
 const b=input.binding,grant=verifiedExternalPacketGrant(input.grant,b,key),signed=verifiedPacketAttestation(input.attestation,key)
 verifyHandoffArchiveSource({id:b.packetId,grievance_id:b.caseId,recipient_user_id:b.originalRecipientUserId,
  assembled_by:input.source.manifest.assembledBy,handoff_record_id:input.source.manifest.handoffRecordId,
  packet_sha256:b.packetSha256,manifest:input.source.manifest,content:input.source.content})
 const classes=[...new Set(input.source.manifest.documents.included.map(item=>item.class))].sort()
 if(input.source.manifest.packetId!==b.packetId||input.source.manifest.grievanceId!==b.caseId
  ||input.source.manifest.packetSha256!==b.packetSha256||input.source.manifest.recipientUserId!==b.originalRecipientUserId
  ||input.source.manifest.contentPolicy.mode!=='internal'||input.source.manifest.contentPolicy.purpose!=='final_level_handoff'
  ||input.source.manifest.documents.withheld.length||packetSourceFingerprint(input.source)!==b.sourceSha256
  ||signed.organizationId!==b.organizationId||signed.caseId!==b.caseId||signed.packetId!==b.packetId
  ||signed.packetSha256!==b.packetSha256||signed.recipientUserId!==b.originalRecipientUserId
  ||signed.seal!==b.attestationSeal||signed.sourceSha256!==b.sourceSha256
  ||signed.handoffRecordId!==input.source.manifest.handoffRecordId
  ||b.documentCensusSha256!==sha256Of(input.source.manifest.documents)||b.caseSnapshotSha256!==sha256Of(input.source.content)
  ||classes.join(',')!==[...b.documentClasses].sort().join(',')
  ||classes.includes('privileged')&&!b.containsLegalPrivilege||classes.includes('third_party_restricted')&&!b.containsMedicalOrThirdPartySensitive)
  throw Error('External archive requires the exact unchanged original signed packet')
 uuid.parse(input.operationId);uuid.parse(input.grantRecordId)
 const preparedAt=z.string().datetime({offset:true}).parse(input.preparedAt),at=Date.parse(preparedAt)
 if(!Number.isFinite(at)||at<Date.parse(grant.issuedAt)||at>=Date.parse(grant.expiresAt))
  throw Error('External archive preparation is outside its exact grant term')
 const sorted=input.files.map(file=>({...file,bytes:Buffer.from(file.bytes)})).sort((a,b)=>a.documentId<b.documentId?-1:a.documentId>b.documentId?1:0)
 if(sorted.length>HANDOFF_MAX_DOCUMENTS||sorted.length!==input.source.manifest.documents.included.length)
  throw Error('External archive document census differs')
 let total=0;const seen=new Set<string>(),out:{name:string;bytes:Buffer}[]=[]
 for(const file of sorted){
  uuid.parse(file.documentId);uuid.parse(file.versionId)
  const original=input.source.manifest.documents.included.find(item=>item.documentId===file.documentId)
  if(!original||seen.has(file.documentId)||original.class==='counsel_controlled'||original.versionId!==file.versionId
   ||original.versionNo!==file.versionNo||original.contentSha256!==file.contentSha256
   ||file.bytes.length<1||file.bytes.length>HANDOFF_MAX_FILE_BYTES||digest(file.bytes)!==file.contentSha256)
   throw Error('External archive file is not the exact admitted signed version')
  total+=file.bytes.length;if(total>HANDOFF_MAX_TOTAL_BYTES)throw Error('External archive byte limit exceeded')
  seen.add(file.documentId);out.push({name:`documents/${file.documentId}/${file.versionId}.bin`,bytes:file.bytes})
 }
 const sourceFiles=[['source/manifest.json',input.source.manifest],['source/case-record.json',input.source.content],
  ['source/executive-attestation.json',{recordId:b.attestationRecordId,value:signed}],['authorization/grant.json',{recordId:input.grantRecordId,value:grant}]] as const
 for(const [name,value] of sourceFiles){const bytes=Buffer.from(canonicalPythonJson(value),'utf8');if(bytes.length>2*1024*1024)throw Error('External archive snapshot limit exceeded');out.push({name,bytes})}
 out.sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0)
 const manifest={purpose:'ue-external-packet-archive/1',requestId:b.requestId,organizationId:b.organizationId,caseId:b.caseId,
  packetId:b.packetId,packetSha256:b.packetSha256,bindingSha256:externalPacketBindingHash(b),operationId:input.operationId,
  representativeUserId:b.representativeUserId,representativeOrganizationId:b.representativeOrganizationId,
  originalRecipientUserId:b.originalRecipientUserId,attestationRecordId:b.attestationRecordId,attestationSeal:b.attestationSeal,
  sourceSha256:b.sourceSha256,grantRecordId:input.grantRecordId,grantSeal:grant.seal,preparedAt,
  entries:out.map(item=>({name:item.name,sha256:digest(item.bytes),sizeBytes:item.bytes.length})),
  disclosure:{purpose:'national_lro_handoff',originalPacket:'preserved_without_retargeting',integrity:'server_hmac_sha256',
   executiveSignature:'authenticated_app_attestation_not_certificate_signature',recipientDelivery:'not_asserted'}}
 const seal=sign(manifest,key)
 out.push({name:'external-manifest.json',bytes:Buffer.from(canonicalPythonJson({...manifest,seal}),'utf8')})
 return{out,seal,grant}
}

export async function buildExternalPacketArchive(input:ExternalPacketArchiveInput,key=packetLifecycleKey()){
 const {out,seal,grant}=entries(input,key),archive=archiver('zip',{zlib:{level:6}}),stream=new PassThrough(),chunks:Buffer[]=[]
 let length=0
 const settled=new Promise<Buffer>((resolve,reject)=>{
  stream.on('data',(chunk:Buffer)=>{length+=chunk.length;if(length>HANDOFF_MAX_ARCHIVE_BYTES){const error=Error('External archive output limit exceeded');archive.abort();stream.destroy(error)}else chunks.push(Buffer.from(chunk))})
  stream.once('end',()=>resolve(Buffer.concat(chunks)));stream.once('error',reject);archive.once('error',reject)
  stream.once('close',()=>{if(!stream.readableEnded)reject(Error('External archive stream closed before completion'))})
 })
 void settled.catch(()=>undefined);archive.pipe(stream)
 try{
  for(const item of out)archive.append(item.bytes,{name:item.name,date:new Date(input.preparedAt),mode:0o600})
  const [,bytes]=await Promise.all([archive.finalize(),settled]),b=input.binding
  const body={purpose:'ue-external-packet-archive-intent/1' as const,format:'ue-external-packet-archive/1' as const,
   requestId:b.requestId,organizationId:b.organizationId,caseId:b.caseId,packetId:b.packetId,packetSha256:b.packetSha256,
   bindingSha256:externalPacketBindingHash(b),representativeUserId:b.representativeUserId,representativeOrganizationId:b.representativeOrganizationId,
   operationId:input.operationId,grantRecordId:input.grantRecordId,grantSeal:grant.seal,preparedAt:input.preparedAt,
   envelopeSeal:seal,archiveSha256:digest(bytes),sizeBytes:bytes.length}
  const intent=ExternalPacketArchiveIntentSchema.parse({...body,seal:sign(body,key)})
  return{bytes,intent}
 }catch(error){archive.abort();stream.destroy();await settled.catch(()=>undefined);throw error}
}
export function verifiedExternalPacketArchiveIntent(value:unknown,binding:ExternalPacketBinding,grantRecordId:string,grantValue:unknown,operationId:string,key=packetLifecycleKey()){
 const parsed=ExternalPacketArchiveIntentSchema.parse(value),{seal,...body}=parsed,grant=verifiedExternalPacketGrant(grantValue,binding,key)
 if(!timingSafeEqual(Buffer.from(seal,'hex'),Buffer.from(sign(body,key),'hex'))
  ||parsed.requestId!==binding.requestId||parsed.organizationId!==binding.organizationId||parsed.caseId!==binding.caseId
  ||parsed.packetId!==binding.packetId||parsed.packetSha256!==binding.packetSha256||parsed.bindingSha256!==externalPacketBindingHash(binding)
  ||parsed.representativeUserId!==binding.representativeUserId||parsed.representativeOrganizationId!==binding.representativeOrganizationId
  ||parsed.grantRecordId!==grantRecordId||parsed.grantSeal!==grant.seal||parsed.operationId!==operationId
  ||!Number.isFinite(Date.parse(parsed.preparedAt))||Date.parse(parsed.preparedAt)<Date.parse(grant.issuedAt)||Date.parse(parsed.preparedAt)>=Date.parse(grant.expiresAt))
  throw Error('External archive intent seal, source, recipient or term differs')
 return parsed
}
/** Verify an actual readback against the immutable server-owned intent. This
 * confirms byte identity only; it never asserts delivery or current authority. */
export function verifyExternalPacketArchiveReadback(bytes:Buffer,intent:ExternalPacketArchiveIntent){
 if(bytes.length!==intent.sizeBytes||bytes.length>HANDOFF_MAX_ARCHIVE_BYTES||digest(bytes)!==intent.archiveSha256)
  throw Error('External archive readback differs from its immutable intent')
}
