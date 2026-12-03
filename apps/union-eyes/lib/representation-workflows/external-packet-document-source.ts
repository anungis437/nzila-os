/** Pure verification of genuinely projected source rows. This grants no
 * authority and never fabricates a database executor or metadata admission. */
import {createHash} from 'node:crypto'
import {classifyDocument,DEFAULT_DOCUMENT_CLASS_POLICY} from '@/lib/authority/document-class'
import {verifyCaseSubmissionSourceRows,type CaseSubmissionSourceRow,type CaseSubmissionSourceLink} from '@/lib/documents/case-submission-source'
import {selectPacketDocumentAdmission,type PacketAcceptedIntake,type PacketDocumentVersion} from './packet-document-admission'
import {packetSourceFingerprint} from './packet-lifecycle-source'
import {verifiedPacketAttestation} from './packet-lifecycle-seal'
import {verifyHandoffArchiveSource} from './handoff-archive-contract'
import {externalPacketBindingHash} from './external-packet-seal'
import {sha256Of} from './packet-digest'
import type {ExternalPacketBinding} from './external-packet-contract'
import type {ExternalPacketStoredSource} from './external-packet-source'
export interface ExternalPacketDocumentRows{
 document:{id:string;status:string;deletedAt:string|null;importBatchId:string|null;label:string|null;containsLegalPrivilege:boolean;thirdPartySensitive:boolean};
 version:PacketDocumentVersion;links:(CaseSubmissionSourceLink&{parentExists:boolean})[];
 acceptedIntakes:PacketAcceptedIntake[];originRows:CaseSubmissionSourceRow[];importedVersionAdmitted:boolean;
}
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
export function verifyExternalPacketSourceRows(binding:ExternalPacketBinding,input:{requestId:string;packet:ExternalPacketStoredSource;
 attestation:{id:string;recordedBy:string;parentRecordId:string;payload:unknown};documents:ExternalPacketDocumentRows[]},key?:string){
 externalPacketBindingHash(binding)
 const p=input.packet,b=binding,source=verifyHandoffArchiveSource(p),signed=verifiedPacketAttestation(input.attestation.payload,key)
 if(input.requestId!==b.requestId||p.organization_id!==b.organizationId||p.id!==b.packetId||p.grievance_id!==b.caseId
  ||p.recipient_user_id!==b.originalRecipientUserId||p.packet_sha256!==b.packetSha256||input.attestation.id!==b.attestationRecordId
  ||input.attestation.recordedBy!==signed.signedBy||input.attestation.parentRecordId!==p.handoff_record_id
  ||signed.organizationId!==b.organizationId||signed.caseKind!=='grievance'||signed.caseId!==b.caseId||signed.packetId!==b.packetId
  ||signed.packetSha256!==b.packetSha256||signed.recipientUserId!==b.originalRecipientUserId||signed.handoffRecordId!==p.handoff_record_id
  ||signed.seal!==b.attestationSeal||signed.sourceSha256!==b.sourceSha256||packetSourceFingerprint(source)!==b.sourceSha256
  ||source.manifest.contentPolicy.mode!=='internal'||source.manifest.contentPolicy.purpose!=='final_level_handoff'
  ||source.manifest.documents.withheld.length||source.manifest.documents.included.length!==input.documents.length
  ||sha256Of(source.manifest.documents)!==b.documentCensusSha256||sha256Of(source.content)!==b.caseSnapshotSha256
  ||sha256Of(source.manifest.documentClassPolicy)!==b.classPolicySha256
  ||sha256Of(source.manifest.documentClassPolicy)!==sha256Of({version:DEFAULT_DOCUMENT_CLASS_POLICY.version,approvedBy:DEFAULT_DOCUMENT_CLASS_POLICY.approvedBy}))
  throw Error('External packet original source or current class policy differs')
 const ids=new Set<string>(),admitted=input.documents.map(row=>{
  const d=row.document,reference=source.manifest.documents.included.find(x=>x.documentId===d.id)
  if(typeof d.containsLegalPrivilege!=='boolean'||typeof d.thirdPartySensitive!=='boolean'
   ||!(d.label===null||typeof d.label==='string')||typeof row.importedVersionAdmitted!=='boolean'
   ||ids.has(d.id)||!reference||d.status!=='active'||d.deletedAt!==null||row.links.length!==1||row.links[0].parentExists!==true
   ||!['case','grievance'].includes(row.links[0].linked_entity_type)||row.links[0].linked_entity_id!==b.caseId
   ||reference.versionId!==row.version.id||reference.versionNo!==row.version.versionNo
   ||reference.contentSha256!==row.version.contentHash||reference.storageKeySha256!==hash(row.version.storageKey))
   throw Error('External packet document/version/typed parent differs')
  ids.add(d.id)
  const kind=row.links[0].linked_entity_type==='case'?'claim':'grievance'
  const origin=kind==='claim'?verifyCaseSubmissionSourceRows(d.id,row.originRows,row.links):null
  // A reserved primary-origin tuple cannot be relabelled into a formal parent.
  if(kind==='grievance'&&row.originRows.length)throw Error('External packet document original namespace differs')
  const admitted=selectPacketDocumentAdmission({organizationId:b.organizationId,caseId:b.caseId,typedCaseKind:kind,documentId:d.id,
   version:row.version,importBatchId:d.importBatchId,originalSubmission:origin,acceptedIntakes:row.acceptedIntakes,
   importedVersionAdmitted:row.importedVersionAdmitted})
  const cls=classifyDocument({uploadedBy:admitted?.ownSubmissionPrincipal??null,label:d.label,
   containsLegalPrivilege:d.containsLegalPrivilege,thirdPartySensitive:d.thirdPartySensitive},b.originalRecipientUserId)
  if(!admitted||admitted.admission!==reference.admission||reference.basis!=='kernel'||cls!==reference.class||cls==='counsel_controlled'
   ||(cls==='privileged'&&!b.containsLegalPrivilege)
   ||((d.thirdPartySensitive||DEFAULT_DOCUMENT_CLASS_POLICY.thirdPartyLabels.includes(d.label??''))&&!b.containsMedicalOrThirdPartySensitive))
   throw Error('External packet exact admitted source or classification differs')
  return{documentId:d.id,versionId:row.version.id,versionNo:row.version.versionNo,contentSha256:row.version.contentHash,
   storageKey:row.version.storageKey,sizeBytes:admitted.intake.sizeBytes,mimeType:admitted.intake.mimeType}
 })
 if([...new Set(source.manifest.documents.included.map(x=>x.class))].sort().join(',')!==[...b.documentClasses].sort().join(','))
  throw Error('External packet class census differs')
 return{source,signed,admitted}
}
