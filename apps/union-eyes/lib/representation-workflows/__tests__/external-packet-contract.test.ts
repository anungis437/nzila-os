/** Controlled contracts only, not database authority, disclosure or institutional qualification. */
import {randomUUID,createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {requireExactExternalPacketSource} from '../external-packet-source'
import {sealPacketAttestation} from '../packet-lifecycle-seal'
import {packetSourceFingerprint} from '../packet-lifecycle-source'
import {sha256Of,HANDOFF_PACKET_VERSION} from '../packet-digest'
import {ExternalPacketBindingSchema,ExternalPacketPrepareCommandSchema,ExternalPacketConsentCommandSchema} from '../external-packet-contract'
import {externalPacketBindingHash,sealExternalPacketGrant,sealExternalPacketRelease,sealExternalPacketReceipt,
  verifiedExternalPacketGrant,verifiedExternalPacketReceipt} from '../external-packet-seal'
const key='controlled-distinct-external-packet-contract-key-32'
function fixture(){
  const binding=ExternalPacketBindingSchema.parse({version:'ue-external-packet-binding/1',purpose:'national_lro_handoff',requestId:randomUUID(),
    organizationId:randomUUID(),caseKind:'grievance',caseId:randomUUID(),packetId:randomUUID(),packetSha256:'a'.repeat(64),
    originalRecipientUserId:'internal',attestationRecordId:randomUUID(),attestationSeal:'b'.repeat(64),sourceSha256:'c'.repeat(64),
    representativeUserId:'external',representativeOrganizationId:randomUUID(),representedMemberUserId:'member',issuerUserId:'issuer',
    representationAuthorityId:randomUUID(),authoritySource:'Declared source',authorityEffectiveAt:'2026-11-29T00:00:00.000Z',authorityExpiresAt:'2026-12-02T00:00:00.000Z',
    sourceInstrument:{reference:'Declared instrument',sha256:'d'.repeat(64)},consentWording:'Controlled fixture only',consentWordingSha256:createHash('sha256').update('Controlled fixture only').digest('hex'),
    createdAt:'2026-11-30T06:00:00.000Z',expiresAt:'2026-12-01T00:00:00.000Z',riskClass:'high',requiredApprovals:2,
    approverUserIds:['reviewer-a','reviewer-b'],approvalRequestId:randomUUID(),documentClasses:['union_working'],
    containsLegalPrivilege:false,containsMedicalOrThirdPartySensitive:false,documentCensusSha256:'e'.repeat(64),caseSnapshotSha256:'f'.repeat(64),liveSourceFingerprintSha256:'2'.repeat(64),classPolicySha256:'3'.repeat(64)})
  const tuple={requestId:binding.requestId,organizationId:binding.organizationId,caseId:binding.caseId,packetId:binding.packetId,
    packetSha256:binding.packetSha256,bindingSha256:externalPacketBindingHash(binding),representativeUserId:binding.representativeUserId,
    representativeOrganizationId:binding.representativeOrganizationId,attestationRecordId:binding.attestationRecordId,attestationSeal:binding.attestationSeal}
  const grantRecordId=randomUUID(),grant=sealExternalPacketGrant({purpose:'ue-external-packet-grant/1',...tuple,operationId:randomUUID(),
    consentRecordId:randomUUID(),approvalRequestId:binding.approvalRequestId,issuedBy:'issuer',issuedAt:'2026-11-30T06:10:00.000Z',expiresAt:binding.expiresAt,
    signatureId:randomUUID(),imageHash:'9'.repeat(64),displayName:'Synthetic issuer',displayTitle:null},binding,key)
  const release=sealExternalPacketRelease({purpose:'ue-external-packet-release/1',...tuple,operationId:randomUUID(),releaseId:randomUUID(),grantRecordId,
    grantSeal:grant.seal,releasedBy:'external',releasedAt:'2026-11-30T06:12:00.000Z',archiveSha256:'8'.repeat(64),sizeBytes:120},binding,grantRecordId,grant,key)
  const receipt=sealExternalPacketReceipt({purpose:'ue-external-packet-receipt/1',...tuple,operationId:randomUUID(),receiptId:randomUUID(),grantRecordId,
    grantSeal:grant.seal,releaseId:release.releaseId,releaseSeal:release.seal,archiveSha256:release.archiveSha256,acknowledgedBy:'external',
    acknowledgedAt:'2026-11-30T06:13:00.000Z'},binding,grantRecordId,grant,release,key)
  return {binding,grantRecordId,grant,release,receipt}
}
it('separates external purpose from original named recipient and binds exact packet, signature and actual release',()=>{
  const f=fixture();expect(verifiedExternalPacketGrant(f.grant,f.binding,key)).toEqual(f.grant)
  expect(verifiedExternalPacketReceipt(f.receipt,f.binding,f.grantRecordId,f.grant,f.release,key)).toEqual(f.receipt)
  expect(f.binding.originalRecipientUserId).not.toBe(f.binding.representativeUserId)
  for(const field of ['packetId','attestationRecordId','representativeOrganizationId','organizationId'] as const)
    expect(()=>verifiedExternalPacketGrant(f.grant,{...f.binding,[field]:randomUUID()},key)).toThrow(/binding/)
})
it('rejects counterfeit purpose, unrelated releases, old-recipient and expired acknowledgements',()=>{
  const f=fixture(),other=fixture(),{seal:_seal,...body}=f.receipt
  expect(()=>verifiedExternalPacketReceipt({...f.receipt,seal:'0'.repeat(64)},f.binding,f.grantRecordId,f.grant,f.release,key)).toThrow(/seal/)
  expect(()=>verifiedExternalPacketReceipt(f.grant,f.binding,f.grantRecordId,f.grant,f.release,key)).toThrow()
  expect(()=>verifiedExternalPacketReceipt(f.receipt,f.binding,f.grantRecordId,f.grant,other.release,key)).toThrow(/binding/)
  expect(()=>sealExternalPacketReceipt({...body,acknowledgedBy:'internal'},f.binding,f.grantRecordId,f.grant,f.release,key)).toThrow(/named receipt/)
  expect(()=>sealExternalPacketReceipt({...body,releaseSeal:'0'.repeat(64)},f.binding,f.grantRecordId,f.grant,f.release,key)).toThrow(/receipt/)
  expect(()=>sealExternalPacketReceipt({...body,acknowledgedAt:f.grant.expiresAt},f.binding,f.grantRecordId,f.grant,f.release,key)).toThrow(/term/)
})
it('requires finite source terms, distinct actors and unambiguous actual risk/quorum shape',()=>{
  const {binding}=fixture()
  for(const change of [{representativeOrganizationId:binding.organizationId},{representativeUserId:'internal'},{representativeUserId:'issuer'},
    {expiresAt:'2026-12-03T00:00:00.000Z'},{approverUserIds:['issuer','reviewer-b']},{requiredApprovals:1},{documentClasses:['union_working','union_working']}])
    expect(ExternalPacketBindingSchema.safeParse({...binding,...change}).success).toBe(false)
})
it('commands cannot invent consent or supply an actor, office, content or timestamp',()=>{
  const {binding}=fixture(),prepare={operationId:randomUUID(),packetId:binding.packetId,packetSha256:binding.packetSha256,attestationRecordId:binding.attestationRecordId,
    representationAuthorityId:binding.representationAuthorityId,expiresAt:binding.expiresAt,sourceInstrument:binding.sourceInstrument,purpose:binding.purpose,
    consentWording:binding.consentWording,riskClass:binding.riskClass,requiredApprovals:binding.requiredApprovals,approverUserIds:binding.approverUserIds}
  expect(ExternalPacketPrepareCommandSchema.safeParse(prepare).success).toBe(true)
  for(const extra of [{issuerUserId:'other'},{representativeUserId:'other'},{office:'president'},{content:{}},{issuedAt:binding.createdAt}])
    expect(ExternalPacketPrepareCommandSchema.safeParse({...prepare,...extra}).success).toBe(false)
  const consent={operationId:randomUUID(),bindingSha256:externalPacketBindingHash(binding),agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false}
  expect(ExternalPacketConsentCommandSchema.safeParse(consent).success).toBe(true)
  expect(ExternalPacketConsentCommandSchema.safeParse({...consent,consentedBy:'other'}).success).toBe(false)
  expect(ExternalPacketConsentCommandSchema.safeParse({...consent,agreeExactPurpose:false}).success).toBe(false)
})

it('requires the original verified full source and current matching preview, refusing partial or substituted handoffs',()=>{
  const org=randomUUID(),caseId=randomUUID(),packetId=randomUUID(),handoffRecordId=randomUUID(),attestationRecordId=randomUUID()
  const content={caseRecord:{id:caseId},timeline:[],deadlines:[],representationRecords:[],documents:[]}
  const body={version:HANDOFF_PACKET_VERSION as typeof HANDOFF_PACKET_VERSION,packetId,grievanceId:caseId,recipientUserId:'internal',assembledBy:'issuer',
    handoffRecordId,contentPolicy:{mode:'internal' as const,artifact:'admitted_document_reference_manifest' as const,recipientCanReadInternal:true,purpose:'final_level_handoff' as const},
    documents:{included:[],withheld:[]},sections:(Object.keys(content) as (keyof typeof content)[]).map(name=>({name,count:name==='caseRecord'?1:0,sha256:sha256Of(content[name])}))}
  const manifest={...body,packetSha256:sha256Of({manifest:body,content})},preview={manifest,content}
  const signed=sealPacketAttestation({purpose:'ue-packet-executive-attestation/1',organizationId:org,caseKind:'grievance',caseId,packetId,
    packetSha256:manifest.packetSha256,recipientUserId:'internal',handoffRecordId,operationId:randomUUID(),sourceSha256:packetSourceFingerprint(preview),
    signedBy:'issuer',executiveOffice:'president',signedAt:'2026-11-30T06:00:00.000Z',signatureId:randomUUID(),imageHash:'1'.repeat(64),displayName:'Synthetic issuer',displayTitle:null},key)
  const input={organizationId:org,caseId,packetId,attestationRecordId,row:{id:packetId,organization_id:org,grievance_id:caseId,recipient_user_id:'internal',
    assembled_by:'issuer',handoff_record_id:handoffRecordId,packet_sha256:manifest.packetSha256,manifest,content},
    attestation:{id:attestationRecordId,recordedBy:'issuer',parentRecordId:handoffRecordId,payload:signed},currentPreview:preview,
    containsLegalPrivilege:false,containsMedicalOrThirdPartySensitive:false}
  expect(requireExactExternalPacketSource(input,key)).toMatchObject({originalRecipientUserId:'internal',sourceSha256:signed.sourceSha256,documentClasses:[]})
  expect(()=>requireExactExternalPacketSource({...input,organizationId:randomUUID()},key)).toThrow(/original/)
  expect(()=>requireExactExternalPacketSource({...input,attestation:{...input.attestation,payload:{...signed,seal:'0'.repeat(64)}}},key)).toThrow(/seal/)
  expect(()=>requireExactExternalPacketSource({...input,currentPreview:{...preview,manifest:{...manifest,recipientUserId:'other'}}},key)).toThrow(/source changed/)
  expect(()=>requireExactExternalPacketSource({...input,currentPreview:{...preview,content:{...content,caseRecord:{id:caseId,unapproved:'change'}}}},key)).toThrow(/source changed/)
  const partialBody={...body,documents:{included:[],withheld:[{class:'privileged',reason:'no current class authority'}]}},
    partialManifest={...partialBody,packetSha256:sha256Of({manifest:partialBody,content})},partialSource={manifest:partialManifest,content}
  const {seal:_originalSeal,...unsigned}=signed
  const partialSigned=sealPacketAttestation({...unsigned,packetSha256:partialManifest.packetSha256,sourceSha256:packetSourceFingerprint(partialSource)},key)
  expect(()=>requireExactExternalPacketSource({...input,row:{...input.row,manifest:partialManifest,packet_sha256:partialManifest.packetSha256},
    attestation:{...input.attestation,payload:partialSigned},currentPreview:partialSource},key)).toThrow(/withheld/)

})
