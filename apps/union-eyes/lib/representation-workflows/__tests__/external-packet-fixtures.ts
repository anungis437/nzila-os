/** Controlled signed source/byte fixtures; no canonical authority or provider claims. */
import {createHash,randomUUID} from 'node:crypto'
import {HANDOFF_PACKET_VERSION,sha256Of} from '../packet-digest'
import {verifyHandoffArchiveSource} from '../handoff-archive-contract'
import {packetSourceFingerprint} from '../packet-lifecycle-source'
import {sealPacketAttestation} from '../packet-lifecycle-seal'
import {ExternalPacketBindingSchema} from '../external-packet-contract'
import {externalPacketBindingHash,sealExternalPacketGrant} from '../external-packet-seal'
export const externalArchiveFixtureKey='controlled-external-archive-contract-key-32'
const key=externalArchiveFixtureKey
const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex')
export function externalArchiveFixture(cls:'union_working'|'counsel_controlled'='union_working'){
 const organizationId=randomUUID(),caseId=randomUUID(),packetId=randomUUID(),handoffRecordId=randomUUID(),attestationRecordId=randomUUID()
 const bytes=Buffer.from('Synthetic exact admitted bytes; no institutional document'),file={documentId:randomUUID(),versionId:randomUUID(),versionNo:1,contentSha256:hash(bytes),mimeType:'text/plain',bytes}
 const storageKey=`documents/${organizationId}/intake/${randomUUID()}`
 const doc={documentId:file.documentId,versionId:file.versionId,versionNo:1,contentSha256:file.contentSha256,
  storageKeySha256:hash(storageKey),admission:'accepted_intake' as const,class:cls,basis:'kernel' as const}
 const {documentId,...reference}=doc,content={caseRecord:{id:caseId},timeline:[],deadlines:[],representationRecords:[],documents:[{id:documentId,...reference}]}
 const body={version:HANDOFF_PACKET_VERSION,packetId,grievanceId:caseId,recipientUserId:'original-internal',assembledBy:'issuer',handoffRecordId,
  contentPolicy:{mode:'internal' as const,artifact:'admitted_document_reference_manifest' as const,recipientCanReadInternal:true,purpose:'final_level_handoff' as const},
  documentClassPolicy:{version:'ue-document-class/provisional-1',approvedBy:null},
  documents:{included:[doc],withheld:[]},sections:(Object.keys(content) as (keyof typeof content)[]).map(name=>({name,count:name==='caseRecord'?1:content[name].length,sha256:sha256Of(content[name])}))}
 const manifest={...body,packetSha256:sha256Of({manifest:body,content})}
 const source=verifyHandoffArchiveSource({id:packetId,grievance_id:caseId,recipient_user_id:'original-internal',assembled_by:'issuer',handoff_record_id:handoffRecordId,packet_sha256:manifest.packetSha256,manifest,content})
 const attestation=sealPacketAttestation({purpose:'ue-packet-executive-attestation/1',organizationId,caseKind:'grievance',caseId,packetId,packetSha256:manifest.packetSha256,
  recipientUserId:'original-internal',handoffRecordId,operationId:randomUUID(),sourceSha256:packetSourceFingerprint(source),signedBy:'issuer',executiveOffice:'president',
  signedAt:'2026-11-30T06:00:00.000Z',signatureId:randomUUID(),imageHash:'a'.repeat(64),displayName:'Controlled issuer',displayTitle:null},key)
 const wording='Controlled exact-purpose wording only'
 const binding=ExternalPacketBindingSchema.parse({version:'ue-external-packet-binding/1',purpose:'national_lro_handoff',requestId:randomUUID(),organizationId,caseKind:'grievance',caseId,packetId,packetSha256:manifest.packetSha256,
  originalRecipientUserId:'original-internal',attestationRecordId,attestationSeal:attestation.seal,sourceSha256:attestation.sourceSha256,
  representativeUserId:'external-text-principal',representativeOrganizationId:randomUUID(),representedMemberUserId:'actual-member',issuerUserId:'issuer',representationAuthorityId:randomUUID(),
  authoritySource:'Controlled recorded source',authorityEffectiveAt:'2026-11-29T00:00:00Z',authorityExpiresAt:'2026-12-02T00:00:00Z',sourceInstrument:{reference:'Controlled fixture, not adopted policy',sha256:'a'.repeat(64)},
  consentWording:wording,consentWordingSha256:hash(wording),createdAt:'2026-11-30T06:00:00Z',expiresAt:'2026-12-01T00:00:00Z',riskClass:'low',requiredApprovals:1,approverUserIds:['controlled-authorizer'],approvalRequestId:randomUUID(),
  documentClasses:[cls],containsLegalPrivilege:false,containsMedicalOrThirdPartySensitive:false,documentCensusSha256:sha256Of(source.manifest.documents),caseSnapshotSha256:sha256Of(source.content),liveSourceFingerprintSha256:'b'.repeat(64),classPolicySha256:sha256Of(body.documentClassPolicy)})
 const grant=sealExternalPacketGrant({purpose:'ue-external-packet-grant/1',requestId:binding.requestId,organizationId,caseId,packetId,packetSha256:binding.packetSha256,bindingSha256:externalPacketBindingHash(binding),
  representativeUserId:binding.representativeUserId,representativeOrganizationId:binding.representativeOrganizationId,attestationRecordId,attestationSeal:attestation.seal,
  operationId:randomUUID(),consentRecordId:randomUUID(),approvalRequestId:binding.approvalRequestId,issuedBy:'issuer',issuedAt:'2026-11-30T06:05:00Z',expiresAt:binding.expiresAt,
  signatureId:randomUUID(),imageHash:'d'.repeat(64),displayName:'Controlled issuer',displayTitle:null},binding,key)
 return{binding,grantRecordId:randomUUID(),grant,attestation,source,files:[file],storageKey,operationId:randomUUID(),preparedAt:'2026-11-30T06:10:00.000Z'}
}
