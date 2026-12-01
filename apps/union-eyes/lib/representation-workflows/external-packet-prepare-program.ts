/** Source-bound preparation of an external-purpose lineage. The original
 * internally signed packet and its named internal recipient are immutable. */
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
import {DEFAULT_DOCUMENT_CLASS_POLICY} from '@/lib/authority/document-class'
const sensitiveLabels="ARRAY["+DEFAULT_DOCUMENT_CLASS_POLICY.thirdPartyLabels.map(v=>"'"+v.replaceAll("'","''")+"'").join(',')+"]::text[]"
const save=`prior_request text:=current_setting('ue.external_packet_request',true);
 prior_org text:=current_setting('ue.external_packet_org',true);prior_case text:=current_setting('ue.external_packet_case',true);`
const restore=`PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);`

export const EXTERNAL_PACKET_PREPARE_CONTEXT_BODY=`
DECLARE source_org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
 actor text:=NULLIF(current_setting('app.current_user_id',true),'');authority record;packet record;attestation record;
 person jsonb;resources uuid[];delegators text[];result jsonb;${save}
BEGIN
 IF source_org IS NULL OR actor IS NULL OR requested_case_id IS NULL OR requested_packet_id IS NULL
  OR requested_authority_id IS NULL OR requested_request_id IS NULL OR jsonb_typeof(approvers)<>'array' OR jsonb_array_length(approvers)>100
  OR octet_length(approvers::text)>26000 OR EXISTS(SELECT FROM jsonb_array_elements(approvers) value WHERE jsonb_typeof(value)<>'string'
    OR length(value#>>'{}') NOT BETWEEN 1 AND 255 OR (value#>>'{}') IS DISTINCT FROM btrim(value#>>'{}') OR (value#>>'{}') ~ '[[:cntrl:]]')
  OR public.ue_external_packet_current_actor_v1() IS NOT TRUE THEN RETURN NULL;END IF;
 -- This read is non-authorizing and never returned before current export is
 -- independently proved. Complete principal/resource locks precede its check.
 PERFORM set_config('ue.external_packet_org',source_org::text,true);PERFORM set_config('ue.external_packet_case',requested_case_id::text,true);
 SELECT * INTO authority FROM public.representation_authorities WHERE organization_id=source_org AND id=requested_authority_id
  AND matter_type::text='grievance' AND matter_id=requested_case_id;
 SELECT * INTO packet FROM public.grievance_handoff_packets WHERE organization_id=source_org AND id=requested_packet_id
  AND grievance_id=requested_case_id AND case_kind='grievance';
 IF authority.id IS NULL OR packet.id IS NULL OR authority.status::text<>'pending'
  OR authority.created_by IS DISTINCT FROM actor OR authority.revoked_at IS NOT NULL OR authority.superseded_by_authority_id IS NOT NULL
  OR authority.scope IS DISTINCT FROM ARRAY['national_lro_handoff']::text[]
  OR (authority.metadata->'externalPacketRecipientClaim'->>'representationAuthorityId') IS DISTINCT FROM authority.id::text
  OR authority.representative_organization_id=source_org OR authority.representative_user_id=actor
  OR (authority.metadata->'externalPacketRecipientClaim'->>'recipientUserId') IS DISTINCT FROM authority.representative_user_id
  OR (authority.metadata->'externalPacketRecipientClaim'->>'codeOrganizationId') IS DISTINCT FROM authority.representative_organization_id::text
  OR (authority.metadata->'externalPacketRecipientClaim'->>'representedDirectoryId') IS DISTINCT FROM authority.represented_person_id::text
  THEN ${restore}RETURN NULL;END IF;
 SELECT coalesce(array_agg(DISTINCT document_id),'{}'::uuid[]) INTO resources FROM public.document_links
  WHERE organization_id=source_org AND linked_entity_id=requested_case_id AND linked_entity_type::text IN('case','grievance');
 SELECT coalesce(array_agg(DISTINCT delegator_user_id),'{}'::text[]) INTO delegators FROM public.ue_authority_delegations
  WHERE organization_id=source_org AND delegate_user_id=ANY(ARRAY[actor,packet.recipient_user_id]) AND status='active' AND revoked_at IS NULL;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0)) FROM(
  SELECT DISTINCT principal FROM unnest(ARRAY[actor,packet.recipient_user_id,authority.representative_user_id,
    authority.metadata->'externalPacketRecipientClaim'->>'representedMemberUserId']||delegators||ARRAY(SELECT jsonb_array_elements_text(approvers))) principal
  WHERE principal IS NOT NULL ORDER BY principal) people;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource::text,0)) FROM(
  SELECT DISTINCT resource FROM unnest(resources||ARRAY[requested_case_id,requested_packet_id,requested_authority_id,requested_request_id]) resource ORDER BY resource) ordered_resources;
 IF public.ue_external_packet_actual_export_v1(source_org,requested_case_id) IS NOT TRUE THEN ${restore}RETURN NULL;END IF;
 person:=public.ue_external_packet_prepare_identity_v1(source_org,requested_case_id);
 IF person IS NULL OR (person->>'canonicalUserId') IS DISTINCT FROM (authority.metadata->'externalPacketRecipientClaim'->>'representedMemberUserId')
  OR (person->>'identityLineageSha256') IS DISTINCT FROM (authority.metadata->'externalPacketRecipientClaim'->>'identityLineageSha256')
  OR (person->>'identityLineageSha256') IS DISTINCT FROM (packet.content->'caseRecord'->>'identityLineageSha256')
  OR EXISTS(SELECT FROM public.document_links WHERE organization_id=source_org AND linked_entity_id=requested_case_id
    AND linked_entity_type::text IN('case','grievance') AND NOT(document_id=ANY(resources)))
  OR EXISTS(SELECT FROM public.ue_authority_delegations WHERE organization_id=source_org
    AND delegate_user_id=ANY(ARRAY[actor,packet.recipient_user_id]) AND status='active' AND revoked_at IS NULL
    AND NOT(delegator_user_id=ANY(delegators)))
  THEN ${restore}RETURN NULL;END IF;
 -- The pending row is immutable, but packet/source rows are re-read after the
 -- full lock set. No caller supplied UUID is a substitute for this real join.
 SELECT * INTO packet FROM public.grievance_handoff_packets WHERE organization_id=source_org AND id=requested_packet_id
  AND grievance_id=requested_case_id AND case_kind='grievance';
 SELECT * INTO attestation FROM public.grievance_representation_records WHERE organization_id=source_org
  AND grievance_id=requested_case_id AND case_kind='grievance' AND id=requested_attestation_id AND record_kind='packet_executive_attestation';
 IF packet.id IS NULL OR attestation.id IS NULL OR attestation.parent_record_id IS DISTINCT FROM packet.handoff_record_id
  OR (attestation.payload->>'packetId') IS DISTINCT FROM packet.id::text
  OR (attestation.payload->>'packetSha256') IS DISTINCT FROM packet.packet_sha256
  OR (attestation.payload->>'recipientUserId') IS DISTINCT FROM packet.recipient_user_id
  OR authority.effective_at>clock_timestamp() OR authority.expires_at<=clock_timestamp()
  THEN ${restore}RETURN NULL;END IF;
 -- This public preview does not disclose stored internal case/document
 -- contents. The service obtains those only through its existing internal
 -- case + per-document gates; an export title alone is not a content grant.
 result:=jsonb_build_object('packet',jsonb_build_object('id',packet.id,'organization_id',packet.organization_id,
   'grievance_id',packet.grievance_id,'recipient_user_id',packet.recipient_user_id,'packet_sha256',packet.packet_sha256,
   'handoff_record_id',packet.handoff_record_id),'attestation',jsonb_build_object('id',attestation.id,'recorded_by',attestation.recorded_by,
    'parent_record_id',attestation.parent_record_id,'payload',attestation.payload),'authority',jsonb_build_object(
     'id',authority.id,'source',authority.source,'effective_at',authority.effective_at,'expires_at',authority.expires_at,
     'representative_user_id',authority.representative_user_id,'representative_organization_id',authority.representative_organization_id),
  'representedMemberUserId',person->>'canonicalUserId','identityLineageSha256',person->>'identityLineageSha256',
  'sourceFingerprintSha256',public.ue_external_packet_source_fingerprint_v1(source_org,requested_case_id),
  'createdAt',date_trunc('milliseconds',clock_timestamp()));
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_PREPARE_BODY=`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');source_org uuid;
 q record;context jsonb;packet record;classes jsonb;legal boolean;sensitive boolean;result jsonb;${save}
BEGIN
 IF jsonb_typeof(bound)<>'object' OR (bound->>'issuerUserId') IS DISTINCT FROM actor
  OR (bound->>'organizationId') IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
  OR (bound->>'purpose') IS DISTINCT FROM 'national_lro_handoff' OR (bound->>'version') IS DISTINCT FROM 'ue-external-packet-binding/1'
  OR (bound->>'caseKind') IS DISTINCT FROM 'grievance' OR requested_operation_id IS NULL
  OR coalesce((bound->>'riskClass') IN('low','medium','high','critical'),false) IS NOT TRUE
  OR coalesce((bound->>'requiredApprovals')::integer BETWEEN 1 AND 100,false) IS NOT TRUE
  OR ((bound->>'riskClass') IN('high','critical') AND (bound->>'requiredApprovals')::integer<2)
  OR jsonb_typeof(bound->'approverUserIds') IS DISTINCT FROM 'array'
  OR jsonb_array_length(bound->'approverUserIds')<(bound->>'requiredApprovals')::integer
  OR (bound->>'consentWordingSha256') IS DISTINCT FROM encode(sha256(convert_to(bound->>'consentWording','UTF8')),'hex')
  OR coalesce(length(btrim(bound->>'consentWording')) BETWEEN 1 AND 8000,false) IS NOT TRUE
  OR bound_sha256 IS DISTINCT FROM encode(sha256(convert_to(public.ue_external_packet_json_v1(bound),'UTF8')),'hex')
  THEN RETURN NULL;END IF;
 source_org:=(bound->>'organizationId')::uuid;
 context:=public.ue_external_packet_prepare_context_v1((bound->>'caseId')::uuid,(bound->>'packetId')::uuid,
  (bound->>'attestationRecordId')::uuid,(bound->>'representationAuthorityId')::uuid,(bound->>'requestId')::uuid,bound->'approverUserIds');
 IF context IS NULL OR (bound->>'representedMemberUserId') IS DISTINCT FROM (context->>'representedMemberUserId')
  OR (bound->>'representativeUserId') IS DISTINCT FROM (context->'authority'->>'representative_user_id')
  OR (bound->>'representativeOrganizationId') IS DISTINCT FROM (context->'authority'->>'representative_organization_id')
  OR (bound->>'authoritySource') IS DISTINCT FROM (context->'authority'->>'source')
  OR (bound->>'authorityEffectiveAt')::timestamptz IS DISTINCT FROM (context->'authority'->>'effective_at')::timestamptz
  OR (bound->>'authorityExpiresAt')::timestamptz IS DISTINCT FROM (context->'authority'->>'expires_at')::timestamptz
  OR (bound->>'packetSha256') IS DISTINCT FROM (context->'packet'->>'packet_sha256')
  OR (bound->>'originalRecipientUserId') IS DISTINCT FROM (context->'packet'->>'recipient_user_id')
  OR (bound->>'attestationSeal') IS DISTINCT FROM (context->'attestation'->'payload'->>'seal')
  OR (bound->>'sourceSha256') IS DISTINCT FROM (context->'attestation'->'payload'->>'sourceSha256')
  OR (bound->>'liveSourceFingerprintSha256') IS DISTINCT FROM (context->>'sourceFingerprintSha256')
  OR (bound->>'createdAt')::timestamptz>clock_timestamp() OR (bound->>'expiresAt')::timestamptz<=clock_timestamp()
  OR (bound->>'expiresAt')::timestamptz>(bound->>'authorityExpiresAt')::timestamptz
  THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_org',source_org::text,true);
 IF (SELECT count(*) FROM jsonb_array_elements_text(bound->'approverUserIds'))
   <> (SELECT count(DISTINCT candidate) FROM jsonb_array_elements_text(bound->'approverUserIds') candidate)
  OR EXISTS(SELECT FROM jsonb_array_elements_text(bound->'approverUserIds') candidate
    WHERE candidate=ANY(ARRAY[actor,bound->>'representedMemberUserId',bound->>'representativeUserId'])
      OR public.ue_external_packet_prepare_authorizer_v1((bound->>'caseId')::uuid,candidate) IS NOT TRUE
      OR public.ue_external_packet_office_valid_v1(source_org,(bound->>'caseId')::uuid,candidate,
       'external_packet.authorize:'||(bound->>'riskClass')||':'||(bound->>'requiredApprovals'),clock_timestamp(),(bound->>'expiresAt')::timestamptz) IS NOT TRUE)
  THEN ${restore}RETURN NULL;END IF;
 SELECT * INTO packet FROM public.grievance_handoff_packets WHERE organization_id=source_org
  AND grievance_id=(bound->>'caseId')::uuid AND id=(bound->>'packetId')::uuid AND case_kind='grievance';
 SELECT coalesce(jsonb_agg(class ORDER BY class),'[]'::jsonb) INTO classes
  FROM(SELECT DISTINCT item->>'class' class FROM jsonb_array_elements(packet.manifest->'documents'->'included') item) declared_classes;
 SELECT coalesce(g.has_legal_implications,false) OR classes ? 'privileged',
  classes ? 'third_party_restricted' OR EXISTS(SELECT FROM public.documents d
    WHERE d.organization_id=source_org AND d.id IN(SELECT (item->>'documentId')::uuid FROM jsonb_array_elements(packet.manifest->'documents'->'included') item)
    AND (coalesce(d.contains_medical_sensitive,false) OR coalesce(d.medical_sensitive,false)
      OR coalesce(d.disciplinary_sensitive,false) OR coalesce(d.member_pii,false) OR d.privacy_label::text=ANY(${sensitiveLabels})))
 INTO legal,sensitive FROM public.grievances g WHERE g.organization_id=source_org AND g.id=(bound->>'caseId')::uuid;
 IF packet.id IS NULL OR (bound->'documentClasses') IS DISTINCT FROM classes OR classes ? 'counsel_controlled'
  OR (bound->'containsLegalPrivilege') IS DISTINCT FROM to_jsonb(legal)
  OR (bound->'containsMedicalOrThirdPartySensitive') IS DISTINCT FROM to_jsonb(sensitive)
  OR (bound->>'documentCensusSha256') IS DISTINCT FROM encode(sha256(convert_to(public.ue_external_packet_compact_json_v1(packet.manifest->'documents'),'UTF8')),'hex')
  OR (bound->>'caseSnapshotSha256') IS DISTINCT FROM encode(sha256(convert_to(public.ue_external_packet_compact_json_v1(packet.content),'UTF8')),'hex')
  OR (bound->>'classPolicySha256') IS DISTINCT FROM encode(sha256(convert_to(public.ue_external_packet_compact_json_v1(packet.manifest->'documentClassPolicy'),'UTF8')),'hex')
  THEN ${restore}RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_request',bound->>'requestId',true);
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||(bound->>'requestId'),0));
 PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||source_org::text,0));
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE organization_id=source_org
  AND issuer_user_id=actor AND operation_id=requested_operation_id;
 IF FOUND THEN
  IF q.binding IS DISTINCT FROM bound OR q.binding_sha256 IS DISTINCT FROM bound_sha256
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_PREPARE_OPERATION_CONFLICT' USING ERRCODE='23514';END IF;
  result:=jsonb_build_object('requestId',q.id,'recordedNow',false);
 ELSE
  INSERT INTO public.ue_external_packet_requests(id,organization_id,grievance_id,packet_id,attestation_record_id,
   representative_organization_id,representative_user_id,represented_member_user_id,issuer_user_id,operation_id,
   binding,binding_sha256,created_at,expires_at)
  VALUES((bound->>'requestId')::uuid,source_org,(bound->>'caseId')::uuid,(bound->>'packetId')::uuid,(bound->>'attestationRecordId')::uuid,
   (bound->>'representativeOrganizationId')::uuid,bound->>'representativeUserId',bound->>'representedMemberUserId',actor,requested_operation_id,
   bound,bound_sha256,(bound->>'createdAt')::timestamptz,(bound->>'expiresAt')::timestamptz);
  PERFORM public.ue_external_packet_append_request_audit_v1(source_org,'external_packet.prepared',(bound->>'requestId')::uuid,
   jsonb_build_object('operationId',requested_operation_id,'bindingSha256',bound_sha256));
  result:=jsonb_build_object('requestId',bound->>'requestId','recordedNow',true);
 END IF;
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_REQUEST_GUARD_BODY=`
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'EXTERNAL_PACKET_REQUEST_IMMUTABLE' USING ERRCODE='42501';END IF;
 IF current_user<>'${EXTERNAL_PACKET_OWNER}' OR NEW.issuer_user_id IS DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'')
  OR NEW.organization_id::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
  OR NEW.id::text IS DISTINCT FROM NULLIF(current_setting('ue.external_packet_request',true),'')
  OR NEW.binding_sha256 IS DISTINCT FROM encode(sha256(convert_to(public.ue_external_packet_json_v1(NEW.binding),'UTF8')),'hex')
  THEN RAISE EXCEPTION 'EXTERNAL_PACKET_PREPARE_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 RETURN NEW;END;`
export const EXTERNAL_PACKET_REQUEST_AUDIT_BODY=`
DECLARE context jsonb;${save}
BEGIN
 context:=public.ue_external_packet_prepare_context_v1(NEW.grievance_id,NEW.packet_id,NEW.attestation_record_id,
  (NEW.binding->>'representationAuthorityId')::uuid,NEW.id,NEW.binding->'approverUserIds');
 PERFORM set_config('ue.external_packet_org',NEW.organization_id::text,true);
 IF context IS NULL OR (context->>'sourceFingerprintSha256') IS DISTINCT FROM (NEW.binding->>'liveSourceFingerprintSha256')
  OR public.ue_external_packet_current_party_v1(NEW.id) IS DISTINCT FROM 'issuer'
  OR public.ue_external_packet_subject_current_v1(NEW.id) IS NOT TRUE
  OR public.ue_external_packet_member_live_v1(NEW.id) IS NOT TRUE
  OR public.ue_external_packet_recipient_live_v1(NEW.id) IS NOT TRUE
  OR NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.user_id=NEW.issuer_user_id
    AND a.resource_type='external_packet_request' AND a.resource_id=NEW.id::text AND a.action='external_packet.prepared'
    AND (a.details->>'operationId')=NEW.operation_id::text AND (a.details->>'bindingSha256')=NEW.binding_sha256
    AND public.ue_external_packet_current_audit_row_v1(a.id,a.organization_id))
  THEN RAISE EXCEPTION 'EXTERNAL_PACKET_PREPARE_CURRENT_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 ${restore}RETURN NULL;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_PREPARE_FUNCTIONS=[
 {name:'ue_external_packet_prepare_context_v1',args:'requested_case_id uuid, requested_packet_id uuid, requested_attestation_id uuid, requested_authority_id uuid, requested_request_id uuid, approvers jsonb',returns:'jsonb',body:EXTERNAL_PACKET_PREPARE_CONTEXT_BODY,public:true},
 {name:'ue_external_packet_prepare_v1',args:'bound jsonb, bound_sha256 text, requested_operation_id uuid',returns:'jsonb',body:EXTERNAL_PACKET_PREPARE_BODY,public:true},
 {name:'ue_guard_external_packet_request_v1',args:'',returns:'trigger',body:EXTERNAL_PACKET_REQUEST_GUARD_BODY,invoker:true},
 {name:'ue_check_external_packet_request_audit_v1',args:'',returns:'trigger',body:EXTERNAL_PACKET_REQUEST_AUDIT_BODY},
].map(f=>({...f,schema:'public',owner:EXTERNAL_PACKET_OWNER,securityDefiner:!('invoker' in f&&f.invoker),volatility:'v',searchPath:['pg_catalog'],
 callers:'public' in f&&f.public?['union_eyes_runtime']:[]}))
export function compileExternalPacketPrepareSql(){
 const signature=(f:typeof EXTERNAL_PACKET_PREPARE_FUNCTIONS[number])=>`public.${f.name}(${f.args.split(',').filter(Boolean).map(a=>a.trim().split(/\s+/).slice(1).join(' ')).join(',')})`
 return EXTERNAL_PACKET_PREPARE_FUNCTIONS.map(f=>`CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns}
 LANGUAGE plpgsql VOLATILE SECURITY ${f.securityDefiner?'DEFINER':'INVOKER'} SET search_path=pg_catalog
 AS $external_packet_prepare$${f.body}$external_packet_prepare$;`).join('\n')+`
 CREATE TRIGGER ue_external_packet_request_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_external_packet_requests
  FOR EACH ROW EXECUTE FUNCTION public.ue_guard_external_packet_request_v1();
 CREATE CONSTRAINT TRIGGER ue_external_packet_request_audit AFTER INSERT ON public.ue_external_packet_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_check_external_packet_request_audit_v1();
 `+EXTERNAL_PACKET_PREPARE_FUNCTIONS.map(f=>`ALTER FUNCTION ${signature(f)} OWNER TO ${EXTERNAL_PACKET_OWNER};
 REVOKE ALL ON FUNCTION ${signature(f)} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 ${f.callers.length?`GRANT EXECUTE ON FUNCTION ${signature(f)} TO ${f.callers.join(',')};`:''}`).join('\n')
}
