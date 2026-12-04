/** Exact packet lifecycle over the declared request/event stores. These RPCs
 * never issue a portal membership, case relationship or legacy document grant.
 * Application seals and admitted byte readback are additionally mandatory in
 * the production service before any archive leaves the process. */
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
import {EXTERNAL_READ_AUDIT_BODY} from '@/lib/external-resource-read/source'

const save=`prior_request text:=current_setting('ue.external_packet_request',true);
 prior_org text:=current_setting('ue.external_packet_org',true);
 prior_case text:=current_setting('ue.external_packet_case',true);`
const restore=`PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);
 PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);`
const frame=`PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 IF NOT FOUND THEN ${restore}RETURN false;END IF;
 PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
 PERFORM set_config('ue.external_packet_case',q.grievance_id::text,true);`

/** Source/standing/institution eligibility is deliberately separate from the
 * presence of a signed grant. It is usable for issuance, and never by runtime
 * directly. The recipient scope already requires a recorded exact grant. */
export const EXTERNAL_PACKET_CURRENT_SOURCE_BODY=`
DECLARE q record;a record;member_consent record;source_packet record;signed record;valid boolean:=false;${save}
BEGIN
 IF public.ue_external_packet_scope_v1(requested_request_id) IS NULL THEN RETURN false;END IF;
 ${frame}
 <<eligibility>> BEGIN
  IF q.binding_sha256 IS DISTINCT FROM encode(sha256(convert_to(public.ue_external_packet_json_v1(q.binding),'UTF8')),'hex')
   OR q.expires_at<=clock_timestamp() OR q.created_at>clock_timestamp()
   OR public.ue_external_packet_issuer_eligible_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_issuer_internal_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_issuer_office_live_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_member_live_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_recipient_live_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_subject_current_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_original_internal_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_institution_valid_v1(q.id) IS NOT TRUE
   OR public.ue_external_packet_source_fingerprint_v1(q.organization_id,q.grievance_id)
      IS DISTINCT FROM (q.binding->>'liveSourceFingerprintSha256')
   OR (q.binding->'documentClasses') ? 'counsel_controlled'
   OR (((q.binding->'documentClasses') ? 'third_party_restricted')
       AND public.ue_external_packet_original_third_party_v1(q.id) IS NOT TRUE)
   OR (((q.binding->'containsMedicalOrThirdPartySensitive')='true'::jsonb OR (q.binding->'documentClasses') ? 'third_party_restricted')
       AND public.ue_external_packet_issuer_third_party_v1(q.id) IS NOT TRUE)
   OR (((q.binding->'containsLegalPrivilege')='true'::jsonb OR (q.binding->'documentClasses') ? 'privileged')
       AND (public.ue_external_packet_original_privileged_v1(q.id) IS NOT TRUE OR public.ue_external_packet_issuer_privileged_v1(q.id) IS NOT TRUE))
   THEN EXIT eligibility;END IF;
  SELECT * INTO source_packet FROM public.grievance_handoff_packets WHERE organization_id=q.organization_id
   AND grievance_id=q.grievance_id AND case_kind='grievance' AND id=q.packet_id;
  SELECT * INTO signed FROM public.grievance_representation_records WHERE organization_id=q.organization_id
   AND grievance_id=q.grievance_id AND case_kind='grievance' AND id=q.attestation_record_id
   AND record_kind='packet_executive_attestation';
  IF source_packet.id IS NULL OR signed.id IS NULL OR source_packet.packet_sha256 IS DISTINCT FROM (q.binding->>'packetSha256')
   OR source_packet.recipient_user_id IS DISTINCT FROM (q.binding->>'originalRecipientUserId')
   OR signed.parent_record_id IS DISTINCT FROM source_packet.handoff_record_id
   OR (signed.payload->>'packetId') IS DISTINCT FROM q.packet_id::text
   OR (signed.payload->>'packetSha256') IS DISTINCT FROM source_packet.packet_sha256
   OR (signed.payload->>'recipientUserId') IS DISTINCT FROM source_packet.recipient_user_id
   OR (signed.payload->>'sourceSha256') IS DISTINCT FROM (q.binding->>'sourceSha256')
   OR (signed.payload->>'seal') IS DISTINCT FROM (q.binding->>'attestationSeal')
   THEN EXIT eligibility;END IF;
  IF EXISTS(SELECT FROM public.document_access_grants restriction WHERE restriction.organization_id=q.organization_id
    AND restriction.document_id IN(SELECT (item->>'documentId')::uuid FROM jsonb_array_elements(source_packet.manifest->'documents'->'included') item)
    AND restriction.user_id=ANY(ARRAY[q.issuer_user_id,q.representative_user_id,q.binding->>'originalRecipientUserId'])
    AND restriction.status='active' AND restriction.can_view=true AND restriction.can_download=false AND restriction.revoked_at IS NULL
    AND (restriction.expires_at IS NULL OR restriction.expires_at>clock_timestamp()))
   OR EXISTS(SELECT FROM public.external_document_access_grants restriction WHERE restriction.organization_id=q.organization_id
    AND restriction.matter_type::text='grievance' AND restriction.matter_id=q.grievance_id AND restriction.user_id=q.representative_user_id
    AND restriction.document_id IN(SELECT (item->>'documentId')::uuid FROM jsonb_array_elements(source_packet.manifest->'documents'->'included') item)
    AND restriction.status::text='active' AND restriction.revoked_at IS NULL AND restriction.expires_at>clock_timestamp()
    AND (restriction.can_view IS NOT TRUE OR restriction.can_download IS NOT TRUE)) THEN EXIT eligibility;END IF;
  SELECT * INTO a FROM public.representation_authorities WHERE organization_id=q.organization_id
   AND id=(q.binding->>'representationAuthorityId')::uuid AND matter_type::text='grievance' AND matter_id=q.grievance_id;
  -- An immutable pending identity record is evidence, never an activated legacy
  -- grant. The distinct packet consent + approval + signed grant are its gates.
  IF a.id IS NULL OR a.status::text<>'pending' OR a.revoked_at IS NOT NULL OR a.superseded_by_authority_id IS NOT NULL
   OR a.representative_user_id IS DISTINCT FROM q.representative_user_id
   OR a.representative_organization_id IS DISTINCT FROM q.representative_organization_id
   OR a.scope IS DISTINCT FROM ARRAY['national_lro_handoff']::text[]
   OR a.source IS DISTINCT FROM (q.binding->>'authoritySource')
   OR a.effective_at IS DISTINCT FROM (q.binding->>'authorityEffectiveAt')::timestamptz
   OR a.expires_at IS DISTINCT FROM (q.binding->>'authorityExpiresAt')::timestamptz
   OR (a.metadata->'externalPacketRecipientClaim'->>'representedMemberUserId') IS DISTINCT FROM q.represented_member_user_id
   OR (a.metadata->'externalPacketRecipientClaim'->>'representedDirectoryId') IS DISTINCT FROM a.represented_person_id::text
   OR a.effective_at>clock_timestamp() OR a.expires_at<q.expires_at THEN EXIT eligibility;END IF;
  SELECT * INTO member_consent FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id
   AND event_kind='member_consented' AND recorded_by=q.represented_member_user_id;
  IF member_consent.id IS NULL OR (member_consent.payload->>'bindingSha256') IS DISTINCT FROM q.binding_sha256
   OR (member_consent.payload->'agreeExactPurpose') IS DISTINCT FROM 'true'::jsonb
   OR ((q.binding->'containsLegalPrivilege')='true'::jsonb
       AND (member_consent.payload->'acknowledgePrivilegedContent') IS DISTINCT FROM 'true'::jsonb)
   OR ((q.binding->'containsMedicalOrThirdPartySensitive')='true'::jsonb
       AND (member_consent.payload->'acknowledgeMedicalOrThirdPartyContent') IS DISTINCT FROM 'true'::jsonb)
   OR EXISTS(SELECT FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id
      AND event_kind IN('member_withdrew','grant_revoked')) THEN EXIT eligibility;END IF;
  valid:=true;
 END eligibility;
 ${restore}RETURN valid;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_RELEASE_ELIGIBLE_BODY=`
DECLARE q record;g record;profile record;valid boolean:=false;${save}
BEGIN
 IF public.ue_external_packet_current_source_v1(requested_request_id) IS NOT TRUE THEN RETURN false;END IF;
 ${frame}
 SELECT * INTO g FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id
  AND event_kind='grant_issued' AND recorded_by=q.issuer_user_id;
 IF FOUND AND (g.payload->'grant'->>'requestId')=q.id::text
  AND (g.payload->'grant'->>'bindingSha256')=q.binding_sha256
  AND (g.payload->'grant'->>'representativeUserId')=q.representative_user_id
  AND (g.payload->'grant'->>'representativeOrganizationId')=q.representative_organization_id::text
  AND (g.payload->'grant'->>'attestationRecordId')=q.attestation_record_id::text
  AND (g.payload->'grant'->>'attestationSeal')=(q.binding->>'attestationSeal')
  AND (g.payload->'grant'->>'expiresAt')::timestamptz=q.expires_at
  AND (g.payload->'grant'->>'issuedAt')::timestamptz=g.recorded_at
  AND (g.payload->'grant'->>'seal') ~ '^[a-f0-9]{64}$' THEN
  SELECT * INTO profile FROM public.user_signatures WHERE organization_id=q.organization_id AND user_id=q.issuer_user_id
   AND id=(g.payload->'grant'->>'signatureId')::uuid AND is_active=true;
  valid:=FOUND AND profile.image_hash=(g.payload->'grant'->>'imageHash')
   AND profile.display_name=(g.payload->'grant'->>'displayName')
   AND profile.display_title IS NOT DISTINCT FROM (g.payload->'grant'->>'displayTitle');
 END IF;
 ${restore}RETURN valid IS TRUE;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

/** A single bounded validator is used before INSERT and again at deferred
 * mandatory-audit settlement. Expiry and revocation are not cached decisions. */
export const EXTERNAL_PACKET_EVENT_ALLOWED_BODY=`
DECLARE q record;party text;grant_row record;release_row record;consent_row record;decision_row record;profile record;
 value jsonb;valid boolean:=false;actual_actor text:=nullif(current_setting('app.current_user_id',true),'');${save}
BEGIN
 party:=public.ue_external_packet_current_party_v1(requested_request_id);
 IF party IS NULL OR requested_kind NOT IN('member_consented','member_withdrew','grant_issued','grant_revoked',
   'approval_cast','archive_released','recipient_acknowledged') OR jsonb_typeof(payload)<>'object'
   OR (payload->>'bindingSha256') IS NULL THEN RETURN false;END IF;
 ${frame}
 IF (payload->>'bindingSha256') IS DISTINCT FROM q.binding_sha256
  OR NOT isfinite(event_at) OR event_at<q.created_at OR event_at>clock_timestamp() THEN ${restore}RETURN false;END IF;
 <<event_decision>> BEGIN
  IF requested_kind='member_withdrew' THEN
   valid:=party='member' AND length(btrim(payload->>'reason')) BETWEEN 1 AND 2000;EXIT event_decision;
  ELSIF requested_kind='grant_revoked' THEN
   valid:=party='issuer' AND public.ue_external_packet_issuer_office_live_v1(q.id) IS TRUE
    AND length(btrim(payload->>'reason')) BETWEEN 1 AND 2000;EXIT event_decision;
  END IF;
  IF EXISTS(SELECT FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id
   AND event_kind IN('member_withdrew','grant_revoked')) THEN EXIT event_decision;END IF;
  IF requested_kind='member_consented' THEN
   valid:=party='member' AND public.ue_external_packet_subject_current_v1(q.id) IS TRUE
    AND public.ue_external_packet_member_live_v1(q.id) IS TRUE
    AND (payload->'agreeExactPurpose')='true'::jsonb
    AND jsonb_typeof(payload->'acknowledgePrivilegedContent')='boolean'
    AND jsonb_typeof(payload->'acknowledgeMedicalOrThirdPartyContent')='boolean'
    AND ((q.binding->'containsLegalPrivilege')<>'true'::jsonb OR (payload->'acknowledgePrivilegedContent')='true'::jsonb)
    AND ((q.binding->'containsMedicalOrThirdPartySensitive')<>'true'::jsonb OR (payload->'acknowledgeMedicalOrThirdPartyContent')='true'::jsonb);
  ELSIF requested_kind='approval_cast' THEN
   SELECT * INTO decision_row FROM public.ue_authority_approval_decisions WHERE organization_id=q.organization_id
    AND approval_request_id=(q.binding->>'approvalRequestId')::uuid AND id=(payload->>'decisionId')::uuid
    AND approver_user_id=actual_actor AND authority_line_user_id=actual_actor AND delegation_id IS NULL;
   valid:=party='approver' AND public.ue_external_packet_current_authorizer_v1(q.id) IS TRUE AND FOUND
    AND decision_row.decision=(payload->>'decision') AND public.ue_external_packet_authority_event_v1(q.organization_id,
      'ue_authority_approval_decisions',decision_row.id,'INSERT',to_jsonb(decision_row),NULL) IS TRUE;
  ELSIF requested_kind='grant_issued' THEN
   value:=payload->'grant';
   SELECT * INTO consent_row FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id
    AND event_kind='member_consented';
   SELECT * INTO profile FROM public.user_signatures WHERE organization_id=q.organization_id AND user_id=actual_actor
    AND id=(value->>'signatureId')::uuid AND is_active=true;
   valid:=party='issuer' AND public.ue_external_packet_current_source_v1(q.id) IS TRUE
    AND consent_row.id IS NOT NULL AND profile.id IS NOT NULL AND jsonb_typeof(value)='object'
    AND (value->>'purpose')='ue-external-packet-grant/1' AND (value->>'operationId')=operation_id::text
    AND (value->>'requestId')=q.id::text AND (value->>'organizationId')=q.organization_id::text
    AND (value->>'caseId')=q.grievance_id::text AND (value->>'packetId')=q.packet_id::text
    AND (value->>'packetSha256')=(q.binding->>'packetSha256') AND (value->>'bindingSha256')=q.binding_sha256
    AND (value->>'attestationRecordId')=q.attestation_record_id::text AND (value->>'attestationSeal')=(q.binding->>'attestationSeal')
    AND (value->>'representativeUserId')=q.representative_user_id
    AND (value->>'representativeOrganizationId')=q.representative_organization_id::text
    AND (value->>'consentRecordId')=consent_row.id::text AND (value->>'approvalRequestId')=(q.binding->>'approvalRequestId')
    AND (value->>'issuedBy')=actual_actor AND (value->>'issuedAt')::timestamptz=event_at
    AND (value->>'expiresAt')::timestamptz=q.expires_at AND (value->>'seal') ~ '^[a-f0-9]{64}$'
    AND profile.image_hash=(value->>'imageHash') AND profile.display_name=(value->>'displayName')
    AND profile.display_title IS NOT DISTINCT FROM (value->>'displayTitle');
  ELSIF requested_kind IN('archive_released','recipient_acknowledged') THEN
   value:=CASE WHEN requested_kind='archive_released' THEN payload->'release' ELSE payload->'receipt' END;
   SELECT * INTO grant_row FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id AND event_kind='grant_issued';
   valid:=party='recipient' AND public.ue_external_packet_release_eligible_v1(q.id) IS TRUE AND grant_row.id IS NOT NULL
    AND jsonb_typeof(value)='object' AND (value->>'requestId')=q.id::text AND (value->>'organizationId')=q.organization_id::text
    AND (value->>'caseId')=q.grievance_id::text AND (value->>'packetId')=q.packet_id::text
    AND (value->>'packetSha256')=(q.binding->>'packetSha256') AND (value->>'bindingSha256')=q.binding_sha256
    AND (value->>'attestationRecordId')=q.attestation_record_id::text AND (value->>'attestationSeal')=(q.binding->>'attestationSeal')
    AND (value->>'representativeUserId')=q.representative_user_id AND (value->>'representativeOrganizationId')=q.representative_organization_id::text
    AND (value->>'grantRecordId')=grant_row.id::text AND (value->>'grantSeal')=(grant_row.payload->'grant'->>'seal')
    AND (value->>'operationId')=operation_id::text AND (value->>'archiveSha256') ~ '^[a-f0-9]{64}$'
    AND (value->>'seal') ~ '^[a-f0-9]{64}$';
   IF valid AND requested_kind='archive_released' THEN
    valid:=(value->>'purpose')='ue-external-packet-release/1' AND (value->>'releasedBy')=actual_actor
     AND (value->>'releasedAt')::timestamptz=event_at AND (value->>'releaseId')=event_id::text
     AND (value->>'sizeBytes')::bigint>0;
   ELSIF valid THEN
    SELECT * INTO release_row FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id
     AND id=(value->>'releaseId')::uuid AND event_kind='archive_released' AND recorded_by=actual_actor;
    valid:=FOUND AND (value->>'purpose')='ue-external-packet-receipt/1' AND (value->>'acknowledgedBy')=actual_actor
     AND (value->>'acknowledgedAt')::timestamptz=event_at AND (value->>'receiptId')=event_id::text
     AND (value->>'releaseSeal')=(release_row.payload->'release'->>'seal')
     AND (value->>'archiveSha256')=(release_row.payload->'release'->>'archiveSha256');
   END IF;
  END IF;
 END event_decision;
 ${restore}RETURN valid IS TRUE;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_APPEND_BODY=`
DECLARE q record;prior record;result jsonb;party text;${save}
BEGIN
 party:=public.ue_external_packet_current_party_v1(requested_request_id);
 IF party IS NULL THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
 PERFORM set_config('ue.external_packet_case',q.grievance_id::text,true);
 PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||q.organization_id::text,0));
 -- current_party already owns the complete ordered request/source resource
 -- set; immutable requests require no extra UPDATE privilege or row lock.
 SELECT * INTO prior FROM public.ue_external_packet_events WHERE organization_id=q.organization_id
  AND recorded_by=NULLIF(current_setting('app.current_user_id',true),'') AND operation_id=requested_operation_id;
 IF FOUND THEN
  IF prior.request_id IS DISTINCT FROM q.id OR prior.event_kind IS DISTINCT FROM requested_kind
   OR prior.payload IS DISTINCT FROM requested_payload THEN RAISE EXCEPTION 'EXTERNAL_PACKET_OPERATION_CONFLICT' USING ERRCODE='23514';END IF;
  result:=jsonb_build_object('eventId',prior.id,'recordedAt',prior.recorded_at,'recordedNow',false);
 ELSE
  IF public.ue_external_packet_event_allowed_v1(q.id,requested_kind,requested_event_id,requested_operation_id,requested_at,requested_payload) IS NOT TRUE
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_EVENT_DENIED' USING ERRCODE='42501';END IF;
  INSERT INTO public.ue_external_packet_events(id,organization_id,request_id,event_kind,operation_id,recorded_by,recorded_at,payload)
   VALUES(requested_event_id,q.organization_id,q.id,requested_kind,requested_operation_id,
    NULLIF(current_setting('app.current_user_id',true),''),requested_at,requested_payload);
  PERFORM public.ue_external_packet_append_event_audit_v1(q.organization_id,'external_packet.'||requested_kind,requested_event_id,
   jsonb_build_object('requestId',q.id,'operationId',requested_operation_id,'bindingSha256',q.binding_sha256,
    'payloadSha256',encode(sha256(convert_to(requested_payload::text,'UTF8')),'hex')));
  result:=jsonb_build_object('eventId',requested_event_id,'recordedAt',requested_at,'recordedNow',true);
 END IF;
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_EVENT_GUARD_BODY=`
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'EXTERNAL_PACKET_APPEND_ONLY' USING ERRCODE='42501';END IF;
 IF current_user<>'${EXTERNAL_PACKET_OWNER}' OR NEW.recorded_by IS DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'')
  OR NEW.request_id::text IS DISTINCT FROM NULLIF(current_setting('ue.external_packet_request',true),'')
  OR NEW.organization_id::text IS DISTINCT FROM NULLIF(current_setting('ue.external_packet_org',true),'')
  OR public.ue_external_packet_event_allowed_v1(NEW.request_id,NEW.event_kind,NEW.id,NEW.operation_id,NEW.recorded_at,NEW.payload) IS NOT TRUE
  THEN RAISE EXCEPTION 'EXTERNAL_PACKET_EVENT_SOURCE_DENIED' USING ERRCODE='42501';END IF;
 RETURN NEW;END;`
export const EXTERNAL_PACKET_EVENT_AUDIT_BODY=`
DECLARE ${save}
BEGIN
 PERFORM set_config('ue.external_packet_request',NEW.request_id::text,true);
 PERFORM set_config('ue.external_packet_org',NEW.organization_id::text,true);
 IF NEW.recorded_by IS DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'')
  OR public.ue_external_packet_event_allowed_v1(NEW.request_id,NEW.event_kind,NEW.id,NEW.operation_id,NEW.recorded_at,NEW.payload) IS NOT TRUE
  OR NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.user_id=NEW.recorded_by
   AND a.resource_type='external_packet_event' AND a.resource_id=NEW.id::text
   AND a.action='external_packet.'||NEW.event_kind AND (a.details->>'requestId')=NEW.request_id::text
   AND (a.details->>'operationId')=NEW.operation_id::text AND (a.details->>'bindingSha256')=(NEW.payload->>'bindingSha256')
   AND (a.details->>'payloadSha256')=encode(sha256(convert_to(NEW.payload::text,'UTF8')),'hex')
   AND public.ue_external_packet_current_audit_row_v1(a.id,a.organization_id))
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_MANDATORY_CURRENT_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 ${restore}RETURN NULL;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_PERMISSIONS_BODY=`
DECLARE party text;q record;result jsonb;source_current boolean;release_current boolean;has_grant boolean;has_release boolean;has_receipt boolean;${save}
BEGIN
 party:=public.ue_external_packet_current_party_v1(requested_request_id);IF party IS NULL THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
 source_current:=public.ue_external_packet_current_source_v1(q.id);
 release_current:=source_current AND public.ue_external_packet_release_eligible_v1(q.id);
 SELECT coalesce(bool_or(event_kind='grant_issued'),false),coalesce(bool_or(event_kind='archive_released'),false),
  coalesce(bool_or(event_kind='recipient_acknowledged'),false) INTO has_grant,has_release,has_receipt
  FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id;
 result:=jsonb_build_object('requestId',q.id,'party',party,
  'canConsent',party='member' AND public.ue_external_packet_subject_current_v1(q.id) IS TRUE
    AND NOT EXISTS(SELECT FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id
      AND event_kind IN('member_consented','member_withdrew','grant_revoked')),
  'canWithdraw',party='member',
  'canApprove',party='approver' AND public.ue_external_packet_current_authorizer_v1(q.id) IS TRUE,
  'canIssue',party='issuer' AND source_current AND NOT has_grant,
  'canRevoke',party='issuer' AND has_grant AND public.ue_external_packet_issuer_office_live_v1(q.id) IS TRUE,
  'canDownload',party='recipient' AND release_current,
  'canAcknowledge',party='recipient' AND release_current AND has_release AND NOT has_receipt);
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`

export const EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS=[
 {name:'ue_external_packet_current_source_v1',args:'requested_request_id uuid',returns:'boolean',body:EXTERNAL_PACKET_CURRENT_SOURCE_BODY},
 {name:'ue_external_packet_release_eligible_v1',args:'requested_request_id uuid',returns:'boolean',body:EXTERNAL_PACKET_RELEASE_ELIGIBLE_BODY},
 {name:'ue_external_packet_event_allowed_v1',args:'requested_request_id uuid, requested_kind text, event_id uuid, operation_id uuid, event_at timestamptz, payload jsonb',returns:'boolean',body:EXTERNAL_PACKET_EVENT_ALLOWED_BODY},
 {name:'ue_external_packet_append_v1',args:'requested_request_id uuid, requested_kind text, requested_event_id uuid, requested_operation_id uuid, requested_at timestamptz, requested_payload jsonb',returns:'jsonb',body:EXTERNAL_PACKET_APPEND_BODY,public:true},
 {name:'ue_external_packet_permissions_v1',args:'requested_request_id uuid',returns:'jsonb',body:EXTERNAL_PACKET_PERMISSIONS_BODY,public:true},
 {name:'ue_external_packet_append_event_audit_v1',args:'row_org uuid, event_action text, resource_id uuid, event_details jsonb',returns:'void',
  body:EXTERNAL_READ_AUDIT_BODY.replaceAll('ue.external_read_org','ue.external_packet_org')
   .replaceAll('ue_external_read_json','ue_external_packet_json_v1').replaceAll('external_read_qualifications','external_packet_event')},
 {name:'ue_external_packet_append_request_audit_v1',args:'row_org uuid, event_action text, resource_id uuid, event_details jsonb',returns:'void',
  body:EXTERNAL_READ_AUDIT_BODY.replaceAll('ue.external_read_org','ue.external_packet_org')
   .replaceAll('ue_external_read_json','ue_external_packet_json_v1').replaceAll('external_read_qualifications','external_packet_request')},
 {name:'ue_guard_external_packet_event_v1',args:'',returns:'trigger',body:EXTERNAL_PACKET_EVENT_GUARD_BODY,invoker:true},
 {name:'ue_check_external_packet_event_audit_v1',args:'',returns:'trigger',body:EXTERNAL_PACKET_EVENT_AUDIT_BODY},
].map(f=>({...f,schema:'public',owner:EXTERNAL_PACKET_OWNER,securityDefiner:!('invoker' in f&&f.invoker),volatility:'v',
 searchPath:['pg_catalog'],callers:'public' in f&&f.public?['union_eyes_runtime']:[]}))

/** Source/table RLS and the full canonical companion preimages are external
 * constructor obligations. Create + attach while installer owns functions,
 * then transfer/revoke; never add installer EXECUTE to conceal order. */
export function compileExternalPacketLifecycleSql(){
 const signature=(f:typeof EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS[number])=>`public.${f.name}(${f.args.split(',').filter(Boolean).map(a=>a.trim().split(/\s+/).slice(1).join(' ')).join(',')})`
 return EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS.map(f=>`CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns}
  LANGUAGE plpgsql VOLATILE SECURITY ${f.securityDefiner?'DEFINER':'INVOKER'} SET search_path=pg_catalog
  AS $external_packet_lifecycle$${f.body}$external_packet_lifecycle$;`).join('\n')+`
 CREATE TRIGGER ue_external_packet_event_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_external_packet_events
  FOR EACH ROW EXECUTE FUNCTION public.ue_guard_external_packet_event_v1();
 CREATE CONSTRAINT TRIGGER ue_external_packet_event_audit AFTER INSERT ON public.ue_external_packet_events
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_check_external_packet_event_audit_v1();
 `+EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS.map(f=>`ALTER FUNCTION ${signature(f)} OWNER TO ${EXTERNAL_PACKET_OWNER};
 REVOKE ALL ON FUNCTION ${signature(f)} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 ${f.callers.length?`GRANT EXECUTE ON FUNCTION ${signature(f)} TO ${f.callers.join(',')};`:''}`).join('\n')
}
