/** Shared admission/origin/classification checks over controlled genuine-shaped
 * source projections. These rows alone do not qualify SQL/session authority. */
import {randomUUID} from 'node:crypto'
import {it,expect} from 'vitest'
import {externalArchiveFixture,externalArchiveFixtureKey} from './external-packet-fixtures'
import {verifyExternalPacketSourceRows,type ExternalPacketDocumentRows} from '../external-packet-document-source'
function fixture(){
 const f=externalArchiveFixture(),b=f.binding,file=f.files[0]
 const row:ExternalPacketDocumentRows={document:{id:file.documentId,status:'active',deletedAt:null,importBatchId:null,label:null,
  containsLegalPrivilege:false,thirdPartySensitive:false},version:{id:file.versionId,versionNo:1,storageKey:f.storageKey,contentHash:file.contentSha256},
  links:[{linked_entity_type:'grievance',linked_entity_id:b.caseId,linked_by:b.issuerUserId,parentExists:true}],originRows:[],
  acceptedIntakes:[{id:randomUUID(),organizationId:b.organizationId,acceptedDocumentId:file.documentId,acceptedVersionId:file.versionId,
   status:'accepted',objectState:'attached',contentHash:file.contentSha256,storageKey:f.storageKey,matterType:null,
   operation:'create_document',targetDocumentId:null,sizeBytes:file.bytes.length,mimeType:file.mimeType}],importedVersionAdmitted:false}
 const source={requestId:b.requestId,packet:{id:b.packetId,organization_id:b.organizationId,grievance_id:b.caseId,
  recipient_user_id:b.originalRecipientUserId,assembled_by:'issuer',handoff_record_id:f.source.manifest.handoffRecordId,
  packet_sha256:b.packetSha256,manifest:f.source.manifest,content:f.source.content},attestation:{id:b.attestationRecordId,
   recordedBy:f.attestation.signedBy,parentRecordId:f.attestation.handoffRecordId,payload:f.attestation},documents:[row]}
 return{f,row,source}
}
it('consumes the actual accepted intake/version/key/size/MIME tuple through the shared admission decision',()=>{
 const {f,source}=fixture(),verified=verifyExternalPacketSourceRows(f.binding,source,externalArchiveFixtureKey)
 expect(verified.admitted).toEqual([{documentId:f.files[0].documentId,versionId:f.files[0].versionId,versionNo:1,
  contentSha256:f.files[0].contentSha256,storageKey:f.storageKey,sizeBytes:f.files[0].bytes.length,mimeType:'text/plain'}])
})
it('refuses substituted versions/keys, ambiguous or foreign typed parents and changed current classification',()=>{
 for(const change of[(r:ExternalPacketDocumentRows)=>{r.version.id=randomUUID()},(r:ExternalPacketDocumentRows)=>{r.version.storageKey+='-replaced'},
  (r:ExternalPacketDocumentRows)=>{r.links.push({...r.links[0]})},(r:ExternalPacketDocumentRows)=>{r.links[0].parentExists=false},
  (r:ExternalPacketDocumentRows)=>{r.links[0].linked_entity_id=randomUUID()},(r:ExternalPacketDocumentRows)=>{r.document.containsLegalPrivilege=true},
  (r:ExternalPacketDocumentRows)=>{r.document.status='archived'},(r:ExternalPacketDocumentRows)=>{r.acceptedIntakes[0].targetDocumentId=randomUUID()}]){
  const {f,row,source}=fixture();change(row);expect(()=>verifyExternalPacketSourceRows(f.binding,source,externalArchiveFixtureKey)).toThrow()
 }
})
it('refuses missing/duplicated intake source, unverified imports and reserved origin forgery without a flat-metadata fallback',()=>{
 for(const change of[(r:ExternalPacketDocumentRows)=>{r.acceptedIntakes=[]},(r:ExternalPacketDocumentRows)=>{r.acceptedIntakes.push({...r.acceptedIntakes[0]})},
  (r:ExternalPacketDocumentRows)=>{r.document.importBatchId=randomUUID()},(r:ExternalPacketDocumentRows)=>{r.acceptedIntakes[0].matterType='primary_case_member_submission_v1'},
  (r:ExternalPacketDocumentRows)=>{r.acceptedIntakes[0].contentHash='0'.repeat(64)}]){
  const {f,row,source}=fixture();change(row);expect(()=>verifyExternalPacketSourceRows(f.binding,source,externalArchiveFixtureKey)).toThrow()
 }
})
it('does not consume a different original packet, signature purpose, tenant, source digest or current class policy',()=>{
 for(const change of[(s:ReturnType<typeof fixture>)=>{s.source.packet.organization_id=randomUUID()},
  (s:ReturnType<typeof fixture>)=>{s.source.attestation.payload={...s.f.attestation,seal:'0'.repeat(64)}},
  (s:ReturnType<typeof fixture>)=>{s.f.binding.classPolicySha256='0'.repeat(64)},
  (s:ReturnType<typeof fixture>)=>{s.source.documents=[]}]){
  const value=fixture();change(value);expect(()=>verifyExternalPacketSourceRows(value.f.binding,value.source,externalArchiveFixtureKey)).toThrow()
 }
})
