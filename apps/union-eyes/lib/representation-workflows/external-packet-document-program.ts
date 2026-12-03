/** One fixed source projection for a currently admitted named recipient. No
 * arbitrary table/query/document ID, alternate principal or URL is accepted. */
import {PgDialect} from 'drizzle-orm/pg-core'
import {sourceAdmissionExists} from '@/lib/ingestion/document-admission-contract'
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
const importedSource=new PgDialect().sqlToQuery(sourceAdmissionExists)
if(importedSource.params.length)throw Error('Imported source admission must remain a closed source predicate')
export const EXTERNAL_PACKET_DOCUMENT_SOURCE_BODY=`
DECLARE q record;p record;signed record;documents jsonb;result jsonb;
 prior_request text:=current_setting('ue.external_packet_request',true);prior_org text:=current_setting('ue.external_packet_org',true);
 prior_case text:=current_setting('ue.external_packet_case',true);
BEGIN
 IF public.ue_external_packet_current_party_v1(requested_request_id) IS DISTINCT FROM 'recipient'
  OR public.ue_external_packet_release_eligible_v1(requested_request_id) IS NOT TRUE THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);PERFORM set_config('ue.external_packet_case',q.grievance_id::text,true);
 SELECT * INTO p FROM public.grievance_handoff_packets WHERE organization_id=q.organization_id AND grievance_id=q.grievance_id
  AND id=q.packet_id AND case_kind='grievance';
 SELECT * INTO signed FROM public.grievance_representation_records WHERE organization_id=q.organization_id AND grievance_id=q.grievance_id
  AND id=q.attestation_record_id AND case_kind='grievance' AND record_kind='packet_executive_attestation';
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'document',jsonb_build_object('id',d.id,'status',d.status,'deletedAt',d.deleted_at,'importBatchId',d.import_batch_id,
   'label',d.privacy_label,'containsLegalPrivilege',coalesce(d.contains_legal_privilege,false),
   'thirdPartySensitive',coalesce(d.contains_medical_sensitive,false) OR coalesce(d.medical_sensitive,false)
      OR coalesce(d.disciplinary_sensitive,false) OR coalesce(d.member_pii,false)),
  'version',jsonb_build_object('id',v.id,'versionNo',v.version_no,'storageKey',v.storage_key,'contentHash',v.content_hash),
  'links',(SELECT coalesce(jsonb_agg(jsonb_build_object('linked_entity_type',l.linked_entity_type,
    'linked_entity_id',l.linked_entity_id,'linked_by',l.linked_by,
    'parentExists',CASE WHEN l.linked_entity_type::text='case' THEN EXISTS(SELECT FROM public.claims c WHERE c.organization_id=l.organization_id AND c.claim_id=l.linked_entity_id)
     WHEN l.linked_entity_type::text='grievance' THEN EXISTS(SELECT FROM public.grievances g WHERE g.organization_id=l.organization_id AND g.id=l.linked_entity_id)
     ELSE false END)),'[]'::jsonb) FROM public.document_links l WHERE l.organization_id=q.organization_id AND l.document_id=d.id),
  'acceptedIntakes',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',i.id,'organizationId',i.organization_id,
    'acceptedDocumentId',i.accepted_document_id,'acceptedVersionId',i.accepted_version_id,'status',i.status,'objectState',i.object_state,
    'contentHash',i.content_hash,'storageKey',i.storage_key,'matterType',i.matter_type,'operation',i.operation,
    'targetDocumentId',i.target_document_id,'sizeBytes',i.size_bytes,'mimeType',i.mime_type)),'[]'::jsonb)
    FROM public.document_intakes i WHERE i.organization_id=q.organization_id AND i.accepted_document_id=d.id AND i.accepted_version_id=v.id),
  'originRows',(SELECT coalesce(jsonb_agg(jsonb_build_object('intake_id',i.id,'principal_user_id',i.principal_user_id,
    'matter_type',i.matter_type,'matter_id',i.matter_id,'storage_key',i.storage_key,'content_hash',i.content_hash,
    'size_bytes',i.size_bytes::text,'mime_type',i.mime_type,'original_filename',i.original_filename,
    'accepted_document_id',i.accepted_document_id,'accepted_version_id',i.accepted_version_id,
    'document_uploaded_by',d.uploaded_by,'version_uploaded_by',ov.uploaded_by,'version_no',ov.version_no,
    'version_key',ov.storage_key,'version_hash',ov.content_hash,'version_metadata',ov.metadata,'uploaded_at',ov.uploaded_at,
    'versions_count',(SELECT count(*)::int FROM public.document_versions all_v WHERE all_v.organization_id=q.organization_id AND all_v.document_id=d.id))),'[]'::jsonb)
    FROM public.document_intakes i JOIN public.document_versions ov ON ov.organization_id=i.organization_id AND ov.document_id=d.id AND ov.id=i.accepted_version_id
    WHERE i.organization_id=q.organization_id AND i.accepted_document_id=d.id AND i.status='accepted' AND i.object_state='attached'
      AND i.matter_type IN('primary_case_member_submission_v1','primary_case_staff_evidence_v1')),
  'importedVersionAdmitted',EXISTS(SELECT FROM public.ue_imported_document_evidence e WHERE e.organization_id=q.organization_id AND e.document_id=d.id
    AND e.verification_state='digest_verified' AND e.scan_state='clean' AND ${importedSource.sql}
    AND EXISTS(SELECT FROM public.document_intakes ai WHERE ai.organization_id=q.organization_id AND ai.accepted_document_id=d.id AND ai.accepted_version_id=v.id
      AND (v.metadata->'importAdmission'->>'evidenceId')=e.id::text AND (v.metadata->'importAdmission'->>'intakeId')=ai.id::text
      AND (v.metadata->'importAdmission'->>'scanStatus')='clean' AND (v.metadata->'importAdmission'->>'scanEngine')='clamav'
      AND ai.status='accepted' AND ai.operation='append_version' AND ai.target_document_id=d.id
      AND ai.content_hash=v.content_hash AND ai.storage_key=v.storage_key))
 ) ORDER BY d.id),'[]'::jsonb) INTO documents
 FROM jsonb_array_elements(p.manifest->'documents'->'included') reference
 JOIN public.documents d ON d.organization_id=q.organization_id AND d.id=(reference->>'documentId')::uuid
 JOIN public.document_versions v ON v.organization_id=d.organization_id AND v.document_id=d.id AND v.id=(reference->>'versionId')::uuid;
 result:=jsonb_build_object('requestId',q.id,'packet',jsonb_build_object('id',p.id,'organization_id',p.organization_id,
  'grievance_id',p.grievance_id,'recipient_user_id',p.recipient_user_id,'assembled_by',p.assembled_by,'handoff_record_id',p.handoff_record_id,
  'packet_sha256',p.packet_sha256,'manifest',p.manifest,'content',p.content),
  'attestation',jsonb_build_object('id',signed.id,'recordedBy',signed.recorded_by,'parentRecordId',signed.parent_record_id,'payload',signed.payload),
  'documents',documents);
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);
 RETURN result;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);RAISE;
END;`
export const EXTERNAL_PACKET_DOCUMENT_SOURCE_FUNCTION={schema:'public',name:'ue_external_packet_document_source_v1',
 args:'requested_request_id uuid',returns:'jsonb',body:EXTERNAL_PACKET_DOCUMENT_SOURCE_BODY,owner:EXTERNAL_PACKET_OWNER,
 securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['union_eyes_runtime']} as const
export function compileExternalPacketDocumentSql(){
 return `CREATE FUNCTION public.ue_external_packet_document_source_v1(requested_request_id uuid) RETURNS jsonb
 LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
 AS $packet_document_source$${EXTERNAL_PACKET_DOCUMENT_SOURCE_BODY}$packet_document_source$;
 ALTER FUNCTION public.ue_external_packet_document_source_v1(uuid) OWNER TO ${EXTERNAL_PACKET_OWNER};
 REVOKE ALL ON FUNCTION public.ue_external_packet_document_source_v1(uuid) FROM PUBLIC,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_external_packet_document_source_v1(uuid) TO union_eyes_runtime;`
}
