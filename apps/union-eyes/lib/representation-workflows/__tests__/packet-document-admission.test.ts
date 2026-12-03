/** Immutable source admission only; these inputs do not establish caller or institutional authority. */
import {randomUUID,createHash} from 'node:crypto'
import {expect,it} from 'vitest'
import {selectPacketDocumentAdmission,type PacketAcceptedIntake} from '../packet-document-admission'
import {verifyCaseSubmissionSourceRows,type CaseSubmissionSourceRow} from '@/lib/documents/case-submission-source'
import {CASE_SUBMISSION_PURPOSE,MEMBER_SUBMISSION_MATTER,STAFF_EVIDENCE_MATTER} from '@/lib/documents/case-submission-contract'
const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
function fixture(mode:'member_submission'|'staff_evidence'='staff_evidence',versions=1){
  const organizationId=randomUUID(),caseId=randomUUID(),documentId=randomUUID(),versionId=randomUUID(),intakeId=randomUUID(),principal='synthetic-origin',storageKey=`documents/${organizationId}/intake/${intakeId}/owned`,contentHash=hash('owned bytes')
  const matterType=mode==='member_submission'?MEMBER_SUBMISSION_MATTER:STAFF_EVIDENCE_MATTER
  const proof={purpose:CASE_SUBMISSION_PURPOSE,version:1,mode,intakeId,caseKind:'claim',caseId,documentId,versionId,principalUserId:principal,contentHash,storageKeyDigest:hash(storageKey),sizeBytes:11,mimeType:'text/plain',scan:{status:'clean',engine:'clamav',scannedAt:'2026-11-30T12:00:00.000Z'}}
  const row:CaseSubmissionSourceRow={intake_id:intakeId,principal_user_id:principal,matter_type:matterType,matter_id:caseId,storage_key:storageKey,content_hash:contentHash,size_bytes:'11',mime_type:'text/plain',original_filename:'evidence.txt',accepted_document_id:documentId,accepted_version_id:versionId,document_uploaded_by:principal,version_uploaded_by:principal,version_no:1,version_key:storageKey,version_hash:contentHash,version_metadata:{caseSubmission:proof},uploaded_at:'2026-11-30T12:00:00.000Z',versions_count:versions}
  const links=[{linked_entity_type:'case',linked_entity_id:caseId,linked_by:principal}]
  const originalSubmission=verifyCaseSubmissionSourceRows(documentId,[row],links)
  const intake:PacketAcceptedIntake={id:intakeId,organizationId,acceptedDocumentId:documentId,acceptedVersionId:versionId,status:'accepted',objectState:'attached',contentHash,storageKey,matterType,operation:'create_document',targetDocumentId:null,sizeBytes:11,mimeType:'text/plain'}
  const input={organizationId,caseId,typedCaseKind:'claim' as const,documentId,version:{id:versionId,versionNo:1,storageKey,contentHash},importBatchId:null as string|null,originalSubmission,acceptedIntakes:[intake],importedVersionAdmitted:false}
  return {input,row,links,intake,proof}
}
it.each(['member_submission','staff_evidence'] as const)('admits a verified original %s using its own accepted create tuple',mode=>{
  const f=fixture(mode);expect(selectPacketDocumentAdmission(f.input)).toMatchObject({admission:mode,ownSubmissionPrincipal:mode==='member_submission'?'synthetic-origin':null,intake:f.intake})
})
it('admits an accepted staff append using only its own version tuple, retaining the original proof',()=>{
  const f=fixture('staff_evidence',2),id=randomUUID(),key=`documents/${f.input.organizationId}/intake/${randomUUID()}/append`,digest=hash('revised')
  const version={id,versionNo:2,storageKey:key,contentHash:digest},intake={...f.intake,id:randomUUID(),acceptedVersionId:id,storageKey:key,contentHash:digest,matterType:null,operation:'append_version',targetDocumentId:f.input.documentId}
  expect(selectPacketDocumentAdmission({...f.input,version,acceptedIntakes:[intake]})).toMatchObject({admission:'accepted_intake',ownSubmissionPrincipal:null,intake})
  for(const altered of [{operation:'create_document',targetDocumentId:null},{targetDocumentId:randomUUID()},{matterType:MEMBER_SUBMISSION_MATTER},{matterType:STAFF_EVIDENCE_MATTER}])
    expect(selectPacketDocumentAdmission({...f.input,version,acceptedIntakes:[{...intake,...altered}]})).toBeNull()
})
it('refuses a member append before generic intake fallback and rejects altered or ambiguous original source rows',()=>{
  const f=fixture('member_submission'),version={...f.input.version,id:randomUUID(),versionNo:2}
  expect(selectPacketDocumentAdmission({...f.input,version,acceptedIntakes:[{...f.intake,id:randomUUID(),acceptedVersionId:version.id,matterType:null,operation:'append_version',targetDocumentId:f.input.documentId}]})).toBeNull()
  for(const altered of [{versions_count:2},{document_uploaded_by:'other'},{version_hash:'a'.repeat(64)},{matter_type:'unknown-reserved-source'}])
    expect(()=>verifyCaseSubmissionSourceRows(f.input.documentId,[{...f.row,...altered}],f.links)).toThrow()
  expect(()=>verifyCaseSubmissionSourceRows(f.input.documentId,[f.row,f.row],f.links)).toThrow()
  expect(()=>verifyCaseSubmissionSourceRows(f.input.documentId,[f.row],[...f.links,{...f.links[0],linked_by:'other'}])).toThrow()
})
it('refuses contradictory selected admission tuples instead of selecting a convenient matching row',()=>{
  const f=fixture()
  for(const changed of [{organizationId:randomUUID()},{acceptedDocumentId:randomUUID()},{acceptedVersionId:randomUUID()},{status:'open'},{objectState:'owned'},{contentHash:'a'.repeat(64)},{storageKey:'foreign-key'},{sizeBytes:0},{sizeBytes:1.5},{mimeType:''},{operation:'append_version',targetDocumentId:randomUUID()}])
    expect(selectPacketDocumentAdmission({...f.input,acceptedIntakes:[{...f.intake,...changed}]})).toBeNull()
  for(const acceptedIntakes of [[],[f.intake,f.intake]])expect(selectPacketDocumentAdmission({...f.input,acceptedIntakes})).toBeNull()
  for(const version of [{...f.input.version,versionNo:0},{...f.input.version,versionNo:1.5},{...f.input.version,storageKey:`documents/${randomUUID()}/intake/foreign`},{...f.input.version,contentHash:'not-a-hash'}])
    expect(selectPacketDocumentAdmission({...f.input,version})).toBeNull()
})
it('keeps imported first admitted append at version one, with actual imported source proof required',()=>{
  const f=fixture(),intake={...f.intake,matterType:null,operation:'append_version',targetDocumentId:f.input.documentId},input={...f.input,originalSubmission:null,importBatchId:randomUUID(),acceptedIntakes:[intake],importedVersionAdmitted:true}
  expect(selectPacketDocumentAdmission(input)?.admission).toBe('imported')
  expect(selectPacketDocumentAdmission({...input,importedVersionAdmitted:false})).toBeNull()
  expect(selectPacketDocumentAdmission({...input,originalSubmission:f.input.originalSubmission})).toBeNull()
})
it('does not reclassify a reserved member or staff origin as ordinary accepted intake when its source proof is missing',()=>{
  const f=fixture()
  for(const matterType of [MEMBER_SUBMISSION_MATTER,STAFF_EVIDENCE_MATTER])expect(selectPacketDocumentAdmission({...f.input,originalSubmission:null,acceptedIntakes:[{...f.intake,matterType}]})).toBeNull()
  expect(selectPacketDocumentAdmission({...f.input,originalSubmission:null,acceptedIntakes:[{...f.intake,matterType:null}]})).toMatchObject({admission:'accepted_intake'})
  expect(selectPacketDocumentAdmission({...f.input,typedCaseKind:'grievance'})).toBeNull()
  expect(selectPacketDocumentAdmission({...f.input,caseId:randomUUID()})).toBeNull()
})
