/** Source identity/integrity only. Callers must independently prove current kernel/institution/consent authority. */
import type {PacketAttestation} from './packet-lifecycle-contract'
import {verifiedPacketAttestation} from './packet-lifecycle-seal'
import {verifyHandoffArchiveSource} from './handoff-archive-contract'
import {packetSourceFingerprint} from './packet-lifecycle-source'
import {sha256Of} from './packet-digest'
import {ExternalPacketDocumentClassSchema} from './external-packet-contract'
export type ExternalPacketStoredSource=Parameters<typeof verifyHandoffArchiveSource>[0]&{organization_id:string}
export function requireExactExternalPacketSource(input:{organizationId:string;caseId:string;packetId:string;attestationRecordId:string;
  row:ExternalPacketStoredSource;attestation:{id:string;recordedBy:string;parentRecordId:string;payload:unknown};
  currentPreview:ReturnType<typeof verifyHandoffArchiveSource>;containsLegalPrivilege:boolean;containsMedicalOrThirdPartySensitive:boolean},key?:string){
  const source=verifyHandoffArchiveSource(input.row),signed=verifiedPacketAttestation(input.attestation.payload,key)
  if(input.row.organization_id!==input.organizationId||input.row.grievance_id!==input.caseId||input.row.id!==input.packetId
    ||input.attestation.id!==input.attestationRecordId||input.attestation.recordedBy!==signed.signedBy
    ||input.attestation.parentRecordId!==input.row.handoff_record_id||source.manifest.contentPolicy.mode!=='internal'
    ||source.manifest.contentPolicy.purpose!=='final_level_handoff'||!input.row.handoff_record_id
    ||signed.organizationId!==input.organizationId||signed.caseKind!=='grievance'||signed.caseId!==input.caseId
    ||signed.packetId!==input.packetId||signed.packetSha256!==input.row.packet_sha256||signed.recipientUserId!==input.row.recipient_user_id
    ||signed.handoffRecordId!==input.row.handoff_record_id||signed.sourceSha256!==packetSourceFingerprint(source))
    throw new Error('External handoff exact original attestation/source is required')
  if(source.manifest.documents.withheld.length)throw new Error('External full handoff requires review of all withheld source documents')
  if(input.currentPreview.manifest.packetId!==input.packetId||input.currentPreview.manifest.grievanceId!==input.caseId
    ||input.currentPreview.manifest.recipientUserId!==signed.recipientUserId||input.currentPreview.manifest.handoffRecordId!==signed.handoffRecordId
    ||input.currentPreview.manifest.contentPolicy.mode!=='internal'||input.currentPreview.manifest.contentPolicy.purpose!=='final_level_handoff'
    ||packetSourceFingerprint(input.currentPreview)!==signed.sourceSha256)
    throw new Error('External handoff source changed since the exact internal packet was signed')
  const classes=[...new Set(source.manifest.documents.included.map(d=>ExternalPacketDocumentClassSchema.parse(d.class)))].sort()
  if(classes.includes('counsel_controlled'))throw new Error('Counsel-controlled content is outside this external packet purpose')
  return{source,signed,sourceSha256:signed.sourceSha256,documentClasses:classes,
    containsLegalPrivilege:input.containsLegalPrivilege||classes.includes('privileged'),
    containsMedicalOrThirdPartySensitive:input.containsMedicalOrThirdPartySensitive||classes.includes('third_party_restricted'),
    documentCensusSha256:sha256Of(source.manifest.documents),caseSnapshotSha256:sha256Of(source.content),
    originalRecipientUserId:signed.recipientUserId}
}
export function externalPacketOriginalAttestation(value:PacketAttestation){
  return{recordedForRecipient:value.recipientUserId,packetId:value.packetId,packetSha256:value.packetSha256,
    signedBy:value.signedBy,signedAt:value.signedAt,seal:value.seal,scope:'original_internal_handoff' as const}
}
