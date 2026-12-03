/** Exact external packet purpose. These contracts confer no membership, authority or legal consent by themselves. */
import { z } from 'zod'
import { isPrincipalId } from '@/lib/authority/store/executor'
const uuid=z.string().uuid().transform(v=>v.toLowerCase()),digest=z.string().regex(/^[0-9a-f]{64}$/),principal=z.string().refine(isPrincipalId)
const instant=z.string().datetime({offset:true}).refine(v=>Number.isFinite(Date.parse(v)))
const citation=z.string().trim().min(1).max(2000).refine(v=>!/[\u0000-\u001f\u007f]/.test(v))
export const EXTERNAL_PACKET_PURPOSE='national_lro_handoff' as const
export const EXTERNAL_PACKET_AUTHORIZATION='external_packet_authorization_v1' as const
export const EXTERNAL_PACKET_POWER='external_packet.authorize' as const
export const ExternalPacketDocumentClassSchema=z.enum(['member_submission','member_disclosable','union_working','union_restricted',
  'third_party_restricted','privileged','counsel_controlled'])
export const ExternalPacketPrepareCommandSchema=z.object({operationId:uuid,packetId:uuid,packetSha256:digest,attestationRecordId:uuid,
  representationAuthorityId:uuid,expiresAt:instant,sourceInstrument:z.object({reference:citation,sha256:digest}).strict(),
  purpose:z.literal(EXTERNAL_PACKET_PURPOSE),consentWording:z.string().trim().min(1).max(8000),
  riskClass:z.enum(['low','medium','high','critical']),requiredApprovals:z.number().int().min(1).max(2147483647),
  approverUserIds:z.array(principal).min(1).max(100)}).strict().superRefine((v,c)=>{
  if(new Set(v.approverUserIds).size!==v.approverUserIds.length)c.addIssue({code:'custom',message:'Duplicate named authority line'})
  if(['high','critical'].includes(v.riskClass)&&v.requiredApprovals<2)c.addIssue({code:'custom',message:'Risk floor requires two current authority lines'})
  if(v.requiredApprovals>v.approverUserIds.length)c.addIssue({code:'custom',message:'Insufficient named authority lines'})
})
export const ExternalPacketConsentCommandSchema=z.object({operationId:uuid,bindingSha256:digest,agreeExactPurpose:z.literal(true),
  acknowledgePrivilegedContent:z.boolean(),acknowledgeMedicalOrThirdPartyContent:z.boolean()}).strict()
export const ExternalPacketIssueCommandSchema=z.object({operationId:uuid,bindingSha256:digest,signatureId:uuid,approveExactExternalRelease:z.literal(true)}).strict()
export const ExternalPacketApprovalCommandSchema=z.object({operationId:uuid,bindingSha256:digest,
 decision:z.enum(['approved','rejected']),rationale:citation.nullable()}).strict()
export const ExternalPacketRevokeCommandSchema=z.object({operationId:uuid,bindingSha256:digest,reason:citation}).strict()
export const ExternalPacketDownloadCommandSchema=z.object({operationId:uuid,bindingSha256:digest}).strict()
export const ExternalPacketAcknowledgeCommandSchema=z.object({operationId:uuid,bindingSha256:digest,releaseId:uuid,
  archiveSha256:digest,releaseSeal:digest,acknowledgeExactPacket:z.literal(true)}).strict()
export const ExternalPacketBindingSchema=z.object({version:z.literal('ue-external-packet-binding/1'),purpose:z.literal(EXTERNAL_PACKET_PURPOSE),
  requestId:uuid,organizationId:uuid,caseKind:z.literal('grievance'),caseId:uuid,packetId:uuid,packetSha256:digest,
  originalRecipientUserId:principal,attestationRecordId:uuid,attestationSeal:digest,sourceSha256:digest,
  representativeUserId:principal,representativeOrganizationId:uuid,representedMemberUserId:principal,issuerUserId:principal,
  representationAuthorityId:uuid,authoritySource:citation,authorityEffectiveAt:instant,authorityExpiresAt:instant,
  sourceInstrument:z.object({reference:citation,sha256:digest}).strict(),consentWording:z.string().min(1).max(8000),consentWordingSha256:digest,
  createdAt:instant,expiresAt:instant,riskClass:z.enum(['low','medium','high','critical']),requiredApprovals:z.number().int().positive(),
  approverUserIds:z.array(principal).min(1).max(100),approvalRequestId:uuid,
  documentClasses:z.array(ExternalPacketDocumentClassSchema).max(7),containsLegalPrivilege:z.boolean(),containsMedicalOrThirdPartySensitive:z.boolean(),
  documentCensusSha256:digest,caseSnapshotSha256:digest,liveSourceFingerprintSha256:digest,classPolicySha256:digest}).strict().superRefine((v,c)=>{
  if(v.issuerUserId===v.representedMemberUserId||v.organizationId===v.representativeOrganizationId||[v.issuerUserId,v.representedMemberUserId,v.originalRecipientUserId].includes(v.representativeUserId))
    c.addIssue({code:'custom',message:'A distinct external recipient in their own organization is required'})
  if(Date.parse(v.createdAt)>=Date.parse(v.expiresAt)||Date.parse(v.expiresAt)>Date.parse(v.authorityExpiresAt)
    ||Date.parse(v.createdAt)<Date.parse(v.authorityEffectiveAt))c.addIssue({code:'custom',message:'Packet term exceeds current authority'})
  if(new Set(v.approverUserIds).size!==v.approverUserIds.length||new Set(v.documentClasses).size!==v.documentClasses.length
    ||v.approverUserIds.some(p=>[v.issuerUserId,v.representativeUserId,v.representedMemberUserId].includes(p)))
    c.addIssue({code:'custom',message:'Ambiguous or conflicted approval/class snapshot'})
  if(v.requiredApprovals>v.approverUserIds.length||(['high','critical'].includes(v.riskClass)&&v.requiredApprovals<2))
    c.addIssue({code:'custom',message:'The actual risk/quorum floor must be respected'})
})
export type ExternalPacketBinding=z.infer<typeof ExternalPacketBindingSchema>
export type ExternalPacketPrepareCommand=z.infer<typeof ExternalPacketPrepareCommandSchema>
export type ExternalPacketConsentCommand=z.infer<typeof ExternalPacketConsentCommandSchema>
export type ExternalPacketIssueCommand=z.infer<typeof ExternalPacketIssueCommandSchema>
export type ExternalPacketApprovalCommand=z.infer<typeof ExternalPacketApprovalCommandSchema>
export type ExternalPacketRevokeCommand=z.infer<typeof ExternalPacketRevokeCommandSchema>
export type ExternalPacketDownloadCommand=z.infer<typeof ExternalPacketDownloadCommandSchema>
export type ExternalPacketAcknowledgeCommand=z.infer<typeof ExternalPacketAcknowledgeCommandSchema>
const tuple={requestId:uuid,organizationId:uuid,caseId:uuid,packetId:uuid,packetSha256:digest,bindingSha256:digest,
  representativeUserId:principal,representativeOrganizationId:uuid,attestationRecordId:uuid,attestationSeal:digest}
export const ExternalPacketGrantSchema=z.object({purpose:z.literal('ue-external-packet-grant/1'),...tuple,operationId:uuid,
  consentRecordId:uuid,approvalRequestId:uuid,issuedBy:principal,issuedAt:instant,expiresAt:instant,signatureId:uuid,imageHash:digest,
  displayName:z.string().min(1).max(255),displayTitle:z.string().max(255).nullable(),seal:digest}).strict()
export const ExternalPacketReleaseSchema=z.object({purpose:z.literal('ue-external-packet-release/1'),...tuple,operationId:uuid,
  releaseId:uuid,grantRecordId:uuid,grantSeal:digest,releasedBy:principal,releasedAt:instant,archiveSha256:digest,sizeBytes:z.number().int().positive(),seal:digest}).strict()
export const ExternalPacketReceiptSchema=z.object({purpose:z.literal('ue-external-packet-receipt/1'),...tuple,operationId:uuid,
  receiptId:uuid,grantRecordId:uuid,grantSeal:digest,releaseId:uuid,releaseSeal:digest,archiveSha256:digest,
  acknowledgedBy:principal,acknowledgedAt:instant,seal:digest}).strict()
export type ExternalPacketGrant=z.infer<typeof ExternalPacketGrantSchema>
export type ExternalPacketRelease=z.infer<typeof ExternalPacketReleaseSchema>
export type ExternalPacketReceipt=z.infer<typeof ExternalPacketReceiptSchema>
/** Shared safe wire shapes; browser clients never import the server seal key,
 * SQL programme, storage adapter or alternative authority implementation. */
export const ExternalPacketEventKindSchema=z.enum(['member_consented','member_withdrew','grant_issued','grant_revoked','approval_cast','archive_released','recipient_acknowledged'])
export const ExternalPacketEventSchema=z.object({id:uuid,kind:ExternalPacketEventKindSchema,operationId:uuid,recordedBy:principal,
 recordedAt:instant,payload:z.record(z.string(),z.unknown()).nullable()}).strict()
export const ExternalPacketPartySchema=z.enum(['issuer','member','approver','recipient'])
export const ExternalPacketRecordedViewSchema=z.object({requestId:uuid,organizationId:uuid,caseId:uuid,party:ExternalPacketPartySchema,
 binding:ExternalPacketBindingSchema,bindingSha256:digest,events:z.array(ExternalPacketEventSchema).max(10000)}).strict()
export const ExternalPacketPermissionSchema=z.object({requestId:uuid,party:ExternalPacketPartySchema,
 canConsent:z.boolean(),canWithdraw:z.boolean(),canApprove:z.boolean(),canIssue:z.boolean(),canRevoke:z.boolean(),
 canDownload:z.boolean(),canAcknowledge:z.boolean()}).strict()
export const ExternalPacketStateSchema=ExternalPacketRecordedViewSchema.extend({permissions:ExternalPacketPermissionSchema,delivery:z.literal('not_asserted')}).strict()
export type ExternalPacketState=z.infer<typeof ExternalPacketStateSchema>
export const ExternalPacketActionCommandSchema=z.discriminatedUnion('action',[
 z.object({action:z.literal('consent'),input:ExternalPacketConsentCommandSchema}).strict(),
 z.object({action:z.literal('approve'),input:ExternalPacketApprovalCommandSchema}).strict(),
 z.object({action:z.literal('issue'),input:ExternalPacketIssueCommandSchema}).strict(),
 z.object({action:z.literal('withdraw'),input:ExternalPacketRevokeCommandSchema}).strict(),
 z.object({action:z.literal('revoke'),input:ExternalPacketRevokeCommandSchema}).strict(),
 z.object({action:z.literal('acknowledge'),input:ExternalPacketAcknowledgeCommandSchema}).strict(),
])
export type ExternalPacketActionCommand=z.infer<typeof ExternalPacketActionCommandSchema>
export const ExternalPacketChoiceQuerySchema=z.object({riskClass:z.enum(['low','medium','high','critical']),
 requiredApprovals:z.number().int().min(1).max(100),expiresAt:instant}).strict().superRefine((v,c)=>{
 if(['high','critical'].includes(v.riskClass)&&v.requiredApprovals<2)c.addIssue({code:'custom',message:'Actual risk floor requires two authority lines'})
})
export const ExternalPacketChoiceSchema=z.object({organizationId:uuid,caseId:uuid,riskClass:z.enum(['low','medium','high','critical']),requiredApprovals:z.number().int().positive(),expiresAt:instant,
 packets:z.array(z.object({packetId:uuid,packetSha256:digest,recipientUserId:principal,assembledAt:instant,handoffRecordId:uuid,
  attestationRecordId:uuid,hasVerifiedSignature:z.boolean(),signedAt:instant.nullable()}).strict()).max(1000),
 recipients:z.array(z.object({authorityId:uuid,recipientUserId:principal,recipientOrganizationId:uuid,source:citation,effectiveAt:instant,expiresAt:instant}).strict()).max(1000),
 authorizers:z.array(z.object({userId:principal,name:z.string().min(1).max(2000)}).strict()).max(100)}).strict()
export type ExternalPacketChoices=z.infer<typeof ExternalPacketChoiceSchema>
