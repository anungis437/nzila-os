/** Real issuer preparation over the existing internal packet, signature,
 * canonical case/document decisions and approval-request mutation. */
import {createHash,randomUUID} from 'node:crypto'
import {z} from 'zod'
import {ApiError,ErrorCode} from '@/lib/api/errors'
import {decideCase,drizzleExecutor} from '@/lib/authority/store/route-adapter'
import {openApprovalRequest} from '@/lib/authority/store/mutations'
import {caseDocumentReadDecisionsIn} from '@/lib/documents/case-document-read'
import {DEFAULT_DOCUMENT_CLASS_POLICY} from '@/lib/authority/document-class'
import {withRLSContext,type RLSTx} from '@/lib/db/with-rls-context'
import type {RepresentationActor} from './service'
import {buildHandoffPacketIn} from './handoff-packet'
import {verifyHandoffArchiveSource} from './handoff-archive-contract'
import {sha256Of} from './packet-digest'
import {ExternalPacketPrepareCommandSchema,ExternalPacketBindingSchema,EXTERNAL_PACKET_AUTHORIZATION,
 ExternalPacketChoiceQuerySchema,ExternalPacketChoiceSchema,
 type ExternalPacketPrepareCommand,type ExternalPacketBinding} from './external-packet-contract'
import {requireExactExternalPacketSource,type ExternalPacketStoredSource} from './external-packet-source'
import {externalPacketBindingHash} from './external-packet-seal'
import {verifiedPacketAttestation,packetLifecycleKey} from './packet-lifecycle-seal'
import {externalPacketActorIn,readExternalPacketIn} from './external-packet-lifecycle-service'
const uuid=z.string().uuid(),at=z.string().datetime({offset:true}),principal=z.string().min(1),digest=z.string().regex(/^[a-f0-9]{64}$/)
const contextSchema=z.object({packet:z.object({id:uuid,organization_id:uuid,grievance_id:uuid,recipient_user_id:principal,
 packet_sha256:digest,handoff_record_id:uuid}),attestation:z.object({id:uuid,recorded_by:principal,parent_record_id:uuid,payload:z.unknown()}),
 authority:z.object({id:uuid,source:z.string().min(1),effective_at:at,expires_at:at,representative_user_id:principal,representative_organization_id:uuid}),
 representedMemberUserId:principal,identityLineageSha256:digest.nullable(),sourceFingerprintSha256:digest,createdAt:at}).strict()
function matches(b:ExternalPacketBinding,c:ExternalPacketPrepareCommand,caseId:string){
 return b.requestId===c.operationId&&b.caseId===caseId&&b.packetId===c.packetId&&b.packetSha256===c.packetSha256
  &&b.attestationRecordId===c.attestationRecordId&&b.representationAuthorityId===c.representationAuthorityId
  &&Date.parse(b.expiresAt)===Date.parse(c.expiresAt)&&b.sourceInstrument.reference===c.sourceInstrument.reference
  &&b.sourceInstrument.sha256===c.sourceInstrument.sha256&&b.consentWording===c.consentWording
  &&b.riskClass===c.riskClass&&b.requiredApprovals===c.requiredApprovals
  &&JSON.stringify(b.approverUserIds)===JSON.stringify(c.approverUserIds)
}
export async function prepareExternalPacketIn(tx:RLSTx,actor:RepresentationActor,caseId:string,input:unknown){
 const command=ExternalPacketPrepareCommandSchema.parse(input),exec=await externalPacketActorIn(tx,actor)
 uuid.parse(caseId);caseId=caseId.toLowerCase()
 // The immutable request ID IS the operation UUID. A lost ACK can be read
 // independently before generating any new approval request or timestamp.
 try{
  const prior=await readExternalPacketIn(tx,actor,command.operationId)
  if(prior.party!=='issuer'||!matches(prior.binding,command,caseId))throw ApiError.conflict('This preparation operation has different immutable details.')
  return{accepted:true as const,requestId:prior.requestId,operationId:command.operationId,replay:true}
 }catch(error){if(!(error instanceof ApiError)||error.code!==ErrorCode.FORBIDDEN)throw error}
 const raw=(await exec.query<{value:unknown}>(`SELECT public.ue_external_packet_prepare_context_v1($1::uuid,$2::uuid,$3::uuid,$4::uuid,$5::uuid,$6::jsonb) value`,
  [caseId,command.packetId,command.attestationRecordId,command.representationAuthorityId,command.operationId,JSON.stringify(command.approverUserIds)])).rows[0]?.value
 if(!raw)throw ApiError.forbidden('Current exact packet, represented member and recipient source are required.')
 const context=contextSchema.parse(raw),p=context.packet
 if(p.id!==command.packetId||p.organization_id!==actor.organizationId||p.grievance_id!==caseId||p.packet_sha256!==command.packetSha256
  ||context.authority.id!==command.representationAuthorityId||context.attestation.id!==command.attestationRecordId)
  throw Error('External packet preparation source response mismatch')
 if((await decideCase(tx,{...actor,caseId,action:'case:read_internal'})).effect!=='allow'
  ||(await decideCase(tx,{...actor,caseId,action:'case:export_sealed_evidence'})).effect!=='allow')
  throw ApiError.forbidden('Current internal case and sealed-export authority are required.')
 const row=(await exec.query<ExternalPacketStoredSource>(`SELECT id::text,organization_id::text,grievance_id::text,recipient_user_id,
  assembled_by,handoff_record_id::text,packet_sha256,manifest,content FROM public.grievance_handoff_packets
  WHERE organization_id=$1::uuid AND grievance_id=$2::uuid AND case_kind='grievance' AND id=$3::uuid`,
 [actor.organizationId,caseId,command.packetId])).rows[0]
 if(!row)throw ApiError.notFound('Handoff packet')
 const current=await buildHandoffPacketIn(tx,actor,caseId,{recipientUserId:p.recipient_user_id,handoffRecordId:p.handoff_record_id},p.id)
 const decisions=await caseDocumentReadDecisionsIn(tx,actor,current.manifest.documents.included.map(x=>x.documentId))
 if(current.manifest.documents.included.some(x=>decisions.get(x.documentId)?.effect!=='allow'))
  throw ApiError.forbidden('Preparation cannot confer access to any included document.')
 const sensitivity=(await exec.query<{legal:boolean;sensitive:boolean}>(`SELECT coalesce(g.has_legal_implications,false) legal,
  EXISTS(SELECT FROM public.documents d WHERE d.organization_id=g.organization_id AND d.id=ANY($3::uuid[])
   AND (coalesce(d.contains_medical_sensitive,false) OR coalesce(d.medical_sensitive,false)
    OR coalesce(d.disciplinary_sensitive,false) OR coalesce(d.member_pii,false) OR d.privacy_label::text=ANY($4::text[]))) sensitive
  FROM public.grievances g WHERE g.organization_id=$1::uuid AND g.id=$2::uuid`,
 [actor.organizationId,caseId,current.manifest.documents.included.map(x=>x.documentId),[...DEFAULT_DOCUMENT_CLASS_POLICY.thirdPartyLabels]])).rows[0]
 if(!sensitivity)throw ApiError.notFound('Grievance')
 const currentPreview=verifyHandoffArchiveSource({...row,manifest:current.manifest,content:current.content,
  assembled_by:actor.userId,packet_sha256:current.manifest.packetSha256})
 const source=requireExactExternalPacketSource({organizationId:actor.organizationId,caseId,packetId:p.id,attestationRecordId:context.attestation.id,row,
  attestation:{id:context.attestation.id,recordedBy:context.attestation.recorded_by,parentRecordId:context.attestation.parent_record_id,
   payload:context.attestation.payload},currentPreview,
  containsLegalPrivilege:sensitivity.legal,containsMedicalOrThirdPartySensitive:sensitivity.sensitive})
 const a=context.authority,binding=ExternalPacketBindingSchema.parse({version:'ue-external-packet-binding/1',purpose:command.purpose,
  requestId:command.operationId,organizationId:actor.organizationId,caseKind:'grievance',caseId,packetId:p.id,packetSha256:p.packet_sha256,
  originalRecipientUserId:source.originalRecipientUserId,attestationRecordId:context.attestation.id,attestationSeal:source.signed.seal,
  sourceSha256:source.sourceSha256,representativeUserId:a.representative_user_id,representativeOrganizationId:a.representative_organization_id,
  representedMemberUserId:context.representedMemberUserId,issuerUserId:actor.userId,representationAuthorityId:a.id,
  authoritySource:a.source,authorityEffectiveAt:new Date(a.effective_at).toISOString(),authorityExpiresAt:new Date(a.expires_at).toISOString(),
  sourceInstrument:command.sourceInstrument,consentWording:command.consentWording,
  consentWordingSha256:createHash('sha256').update(command.consentWording,'utf8').digest('hex'),createdAt:new Date(context.createdAt).toISOString(),
  expiresAt:new Date(command.expiresAt).toISOString(),riskClass:command.riskClass,requiredApprovals:command.requiredApprovals,
  approverUserIds:command.approverUserIds,approvalRequestId:randomUUID(),documentClasses:source.documentClasses,
  containsLegalPrivilege:source.containsLegalPrivilege,containsMedicalOrThirdPartySensitive:source.containsMedicalOrThirdPartySensitive,
  documentCensusSha256:source.documentCensusSha256,caseSnapshotSha256:source.caseSnapshotSha256,
  liveSourceFingerprintSha256:context.sourceFingerprintSha256,classPolicySha256:sha256Of(source.source.manifest.documentClassPolicy)})
 const hash=externalPacketBindingHash(binding)
 await openApprovalRequest(exec,{id:binding.approvalRequestId,organizationId:actor.organizationId,
  subjectType:EXTERNAL_PACKET_AUTHORIZATION+':'+hash,subjectId:caseId,proposedBy:actor.userId,subjectAuthorId:binding.representedMemberUserId,
  requiredApprovals:binding.requiredApprovals,riskClass:binding.riskClass,namedApproverIds:binding.approverUserIds,
  eligibleCapacities:['executive'],adverseUserIds:[actor.userId,binding.representedMemberUserId,binding.representativeUserId]})
 const value=(await exec.query<{value:unknown}>('SELECT public.ue_external_packet_prepare_v1($1::jsonb,$2::text,$3::uuid) value',
  [JSON.stringify(binding),hash,command.operationId])).rows[0]?.value
 if(!value)throw ApiError.forbidden('The packet source changed before preparation settlement.')
 const saved=z.object({requestId:uuid,recordedNow:z.boolean()}).strict().parse(value)
 if(saved.requestId!==binding.requestId)throw Error('External packet preparation receipt mismatch')
 return{accepted:true as const,requestId:saved.requestId,operationId:command.operationId,replay:!saved.recordedNow}
}
export const prepareExternalPacket=(actor:RepresentationActor,caseId:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},
 tx=>prepareExternalPacketIn(tx,actor,caseId,input))
export async function externalPacketChoicesIn(tx:RLSTx,actor:RepresentationActor,caseId:string,input:unknown){
 const query=ExternalPacketChoiceQuerySchema.parse(input),exec=await externalPacketActorIn(tx,actor);caseId=uuid.parse(caseId).toLowerCase()
 const raw=(await exec.query<{value:unknown}>('SELECT public.ue_external_packet_prepare_choices_v1($1::uuid,$2::text,$3::integer,$4::timestamptz) value',
  [caseId,query.riskClass,query.requiredApprovals,query.expiresAt])).rows[0]?.value
 if(!raw)throw ApiError.forbidden('Current packet preparation choices are unavailable.')
 const rawSchema=ExternalPacketChoiceSchema.omit({packets:true}).extend({packets:z.array(z.object({packetId:uuid,packetSha256:digest,
  recipientUserId:principal,assembledAt:at,handoffRecordId:uuid,attestationRecordId:uuid,recordedBy:principal,attestation:z.unknown()}).strict()).max(1000)}).strict()
 const parsed=rawSchema.parse(raw)
 if(parsed.organizationId!==actor.organizationId||parsed.caseId!==caseId||parsed.riskClass!==query.riskClass||parsed.requiredApprovals!==query.requiredApprovals
  ||Date.parse(parsed.expiresAt)!==Date.parse(query.expiresAt))throw Error('Packet preparation choice context mismatch')
 const sealKey=packetLifecycleKey() // Missing server configuration remains an infrastructure failure.
 return ExternalPacketChoiceSchema.parse({...parsed,packets:parsed.packets.map(p=>{
  let hasVerifiedSignature=false,signedAt:string|null=null
  try{const signed=verifiedPacketAttestation(p.attestation,sealKey)
   hasVerifiedSignature=signed.organizationId===actor.organizationId&&signed.caseKind==='grievance'&&signed.caseId===caseId
    &&signed.packetId===p.packetId&&signed.packetSha256===p.packetSha256&&signed.recipientUserId===p.recipientUserId
    &&signed.handoffRecordId===p.handoffRecordId&&signed.signedBy===p.recordedBy
   if(hasVerifiedSignature)signedAt=signed.signedAt
  }catch{ /* A corrupt/unverifiable old record remains a visible review state, never a silently verified signature. */ }
  return{packetId:p.packetId,packetSha256:p.packetSha256,recipientUserId:p.recipientUserId,assembledAt:p.assembledAt,
   handoffRecordId:p.handoffRecordId,attestationRecordId:p.attestationRecordId,hasVerifiedSignature,signedAt}
 })})
}
export const externalPacketChoices=(actor:RepresentationActor,caseId:string,input:unknown)=>withRLSContext({organizationId:actor.organizationId},
 tx=>externalPacketChoicesIn(tx,actor,caseId,input))
