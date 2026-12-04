-- Prospective, unregistered packet lifecycle on the existing append-only representation store.
-- The bounded receipt companion is installed separately by the source-attested canonical installer.
ALTER TABLE public.grievance_representation_records DROP CONSTRAINT grievance_representation_records_record_kind_check;
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT grievance_representation_records_record_kind_check CHECK(record_kind IN ('employer_initiated_filing','policy_filing','filing_approval','final_level_handoff','handoff_receipt','abandonment','beyond_control_exception','packet_executive_attestation','packet_recipient_receipt'));
ALTER TABLE public.grievance_representation_records DROP CONSTRAINT grievance_representation_records_parent_ck;
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT grievance_representation_records_parent_ck CHECK((record_kind IN ('filing_approval','handoff_receipt','packet_executive_attestation','packet_recipient_receipt'))=(parent_record_id IS NOT NULL));
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT ue_packet_lifecycle_payload_ck CHECK(record_kind NOT IN ('packet_executive_attestation','packet_recipient_receipt') OR coalesce((
 jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384
 AND payload->>'operationId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'packetId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'packetSha256' ~ '^[0-9a-f]{64}$' AND payload->>'seal' ~ '^[0-9a-f]{64}$'
 AND payload->>'caseKind'='grievance' AND case_kind='grievance' AND claim_id IS NULL
 AND payload->>'organizationId'=organization_id::text AND payload->>'caseId'=grievance_id::text
 AND ((record_kind='packet_executive_attestation' AND payload->>'purpose'='ue-packet-executive-attestation/1'
  AND payload->>'signedBy'=recorded_by AND payload->>'executiveOffice'=actor_office AND length(btrim(actor_office))>0
  AND payload->>'signatureId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND payload->>'imageHash' ~ '^[0-9a-f]{64}$' AND payload->>'sourceSha256' ~ '^[0-9a-f]{64}$')
 OR (record_kind='packet_recipient_receipt' AND payload->>'purpose'='ue-packet-recipient-receipt/1'
  AND payload->>'receivedBy'=recorded_by AND actor_office IS NULL
  AND payload->>'attestationSeal' ~ '^[0-9a-f]{64}$' AND payload->>'archiveSha256' ~ '^[0-9a-f]{64}$'
  AND jsonb_typeof(payload->'downloadEvidence')='object'
  AND payload->'downloadEvidence'->>'purpose'='ue-packet-download-evidence/1'
  AND payload->'downloadEvidence'->>'organizationId'=organization_id::text
  AND payload->'downloadEvidence'->>'caseKind'='grievance'
  AND payload->'downloadEvidence'->>'caseId'=grievance_id::text
  AND payload->'downloadEvidence'->>'packetId'=payload->>'packetId'
  AND payload->'downloadEvidence'->>'packetSha256'=payload->>'packetSha256'
  AND payload->'downloadEvidence'->>'recipientUserId'=recorded_by
  AND payload->'downloadEvidence'->>'downloadedBy'=recorded_by
  AND payload->'downloadEvidence'->>'handoffRecordId'=payload->>'handoffRecordId'
  AND payload->'downloadEvidence'->>'attestationRecordId'=parent_record_id::text
  AND payload->'downloadEvidence'->>'attestationSeal'=payload->>'attestationSeal'
  AND payload->'downloadEvidence'->>'downloadAuditId'=payload->>'downloadAuditId'
  AND payload->'downloadEvidence'->>'archiveSha256'=payload->>'archiveSha256'
  AND payload->'downloadEvidence'->>'sourceSha256' ~ '^[0-9a-f]{64}$'
  AND payload->'downloadEvidence'->>'downloadNonce' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  AND payload->'downloadEvidence'->>'seal' ~ '^[0-9a-f]{64}$'))),false));
CREATE UNIQUE INDEX ue_packet_lifecycle_operation ON public.grievance_representation_records(organization_id,recorded_by,(payload->>'operationId')) WHERE record_kind IN ('packet_executive_attestation','packet_recipient_receipt');
CREATE UNIQUE INDEX ue_packet_attestation_once ON public.grievance_representation_records(organization_id,(payload->>'packetId')) WHERE record_kind='packet_executive_attestation';
CREATE UNIQUE INDEX ue_packet_receipt_once ON public.grievance_representation_records(organization_id,parent_record_id) WHERE record_kind='packet_recipient_receipt';
--> statement-breakpoint
CREATE FUNCTION public.ue_packet_lifecycle_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $packet_guard$
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),''); packet record; parent record; profile record; event_time timestamptz; locked_documents uuid[]; locked_people text[]; lock_person text; lock_resource uuid;
BEGIN
 IF NEW.record_kind NOT IN ('packet_executive_attestation','packet_recipient_receipt') THEN RETURN NEW;END IF;
 IF TG_OP<>'INSERT' OR actor IS NULL OR NEW.recorded_by IS DISTINCT FROM actor
  OR NEW.organization_id::text IS DISTINCT FROM nullif(current_setting('app.current_org_id',true),'')
  OR NEW.case_kind<>'grievance' OR NEW.claim_id IS NOT NULL OR NEW.grievance_id IS NULL
  OR NOT isfinite(NEW.recorded_at) OR NEW.recorded_at<date_trunc('milliseconds',transaction_timestamp()) OR NEW.recorded_at>clock_timestamp()
  OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE
 THEN RAISE EXCEPTION 'PACKET_LIFECYCLE_REAL_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 SELECT p.* INTO packet FROM public.grievance_handoff_packets p WHERE p.organization_id=NEW.organization_id
  AND p.case_kind='grievance' AND p.claim_id IS NULL AND p.grievance_id=NEW.grievance_id AND p.id::text=NEW.payload->>'packetId';
 IF NOT FOUND OR packet.handoff_record_id IS NULL OR packet.packet_sha256 IS DISTINCT FROM NEW.payload->>'packetSha256'
  OR packet.recipient_user_id IS DISTINCT FROM NEW.payload->>'recipientUserId'
  OR packet.handoff_record_id::text IS DISTINCT FROM NEW.payload->>'handoffRecordId'
  OR packet.manifest->'contentPolicy'->>'mode' IS DISTINCT FROM 'internal'
  OR packet.manifest->'contentPolicy'->>'purpose' IS DISTINCT FROM 'final_level_handoff'
 THEN RAISE EXCEPTION 'PACKET_LIFECYCLE_EXACT_SOURCE_REQUIRED' USING ERRCODE='23514';END IF;
 -- A direct runtime INSERT must take the SAME complete ordered lock set as the app,
 -- before any case helper takes its narrower locks. Census is not authorization.
 SELECT coalesce(array_agg(DISTINCT scope_doc.document_id),'{}'::uuid[]) INTO locked_documents FROM (
  SELECT l.document_id FROM public.document_links l WHERE l.organization_id=NEW.organization_id
   AND l.linked_entity_id=NEW.grievance_id AND l.linked_entity_type::text IN('case','grievance')
  UNION SELECT (source_item.value->>'documentId')::uuid FROM jsonb_array_elements(coalesce(packet.manifest->'documents'->'included','[]'::jsonb)) AS source_item(value)
 ) scope_doc;
 SELECT coalesce(array_agg(DISTINCT scope_person.principal_id),'{}'::text[]) INTO locked_people FROM (
  SELECT actor AS principal_id UNION SELECT packet.recipient_user_id
  UNION SELECT d.delegator_user_id FROM public.ue_authority_delegations d WHERE d.organization_id=NEW.organization_id
   AND d.delegate_user_id=ANY(ARRAY[actor,packet.recipient_user_id]) AND d.status='active' AND d.revoked_at IS NULL
 ) scope_person;
 FOR lock_person IN SELECT person.principal_id FROM unnest(locked_people) AS person(principal_id) ORDER BY person.principal_id LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||lock_person,0));
 END LOOP;
 FOR lock_resource IN SELECT DISTINCT resource.resource_id FROM unnest(locked_documents||ARRAY[NEW.grievance_id,packet.id]) AS resource(resource_id) ORDER BY resource.resource_id LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||lock_resource::text,0));
 END LOOP;
 IF EXISTS(SELECT FROM public.document_links l WHERE l.organization_id=NEW.organization_id AND l.linked_entity_id=NEW.grievance_id
  AND l.linked_entity_type::text IN('case','grievance') AND NOT(l.document_id=ANY(locked_documents)))
  OR EXISTS(SELECT FROM public.ue_authority_delegations d WHERE d.organization_id=NEW.organization_id
   AND d.delegate_user_id=ANY(ARRAY[actor,packet.recipient_user_id]) AND d.status='active' AND d.revoked_at IS NULL
   AND NOT(d.delegator_user_id=ANY(locked_people)))
 THEN RAISE EXCEPTION 'PACKET_LIFECYCLE_COMPLETE_READ_SET_CHANGED' USING ERRCODE='40001';END IF;
 SELECT r.* INTO parent FROM public.grievance_representation_records r WHERE r.id=NEW.parent_record_id
  AND r.organization_id=NEW.organization_id AND r.case_kind='grievance' AND r.claim_id IS NULL AND r.grievance_id=NEW.grievance_id;
 IF NOT FOUND THEN RAISE EXCEPTION 'PACKET_LIFECYCLE_PARENT_REQUIRED' USING ERRCODE='23514';END IF;
 IF NEW.record_kind='packet_executive_attestation' THEN
  IF parent.record_kind<>'final_level_handoff' OR parent.id<>packet.handoff_record_id OR actor=packet.recipient_user_id
   OR public.ue_case_domain_authorized(NEW.organization_id,NEW.grievance_id,'case:transition') IS NOT TRUE
   -- Export is a primary-handler-only action. A transition-only collaborator/mandate cannot sign a packet.
   -- The bounded transition predicate independently proves current restrictions and real-session standing.
   OR NOT EXISTS(SELECT FROM public.ue_authority_resource_relationships r JOIN public.grievances g
    ON g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id
    WHERE r.organization_id=NEW.organization_id AND r.principal_user_id=actor AND r.resource_type='case'
      AND r.resource_id=NEW.grievance_id AND r.relation IN('owner','assignee') AND r.origin='explicit'
      AND r.granted_by IS NOT NULL AND r.granted_by<>actor AND r.status='active' AND r.revoked_at IS NULL
      AND isfinite(r.effective_at) AND r.effective_at<=clock_timestamp()
      AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>clock_timestamp() AND r.expires_at>r.effective_at))
      AND array_position(r.permissions,NULL) IS NULL
      AND NOT EXISTS(SELECT FROM unnest(r.permissions) permission WHERE permission='' OR permission<>btrim(permission))
      AND (NOT coalesce(g.has_legal_implications,false) OR r.privileged_access))
   OR NOT EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) m
    WHERE m.user_id=actor AND m.organization_id=NEW.organization_id AND m.member_active AND m.user_active AND m.lifecycle_state='active'
      AND lower(m.role)=NEW.actor_office AND lower(m.role)=ANY(ARRAY['president','vice_president','secretary_treasurer','national_officer']::text[]))
  THEN RAISE EXCEPTION 'PACKET_EXECUTIVE_HANDOFF_AUTHORITY_REQUIRED' USING ERRCODE='42501';END IF;
  SELECT image_hash,display_name,display_title INTO profile FROM public.user_signatures s
   WHERE s.organization_id=NEW.organization_id AND s.user_id=actor AND s.id::text=NEW.payload->>'signatureId' AND s.is_active FOR SHARE;
  IF NOT FOUND OR profile.image_hash IS DISTINCT FROM NEW.payload->>'imageHash'
   OR profile.display_name IS DISTINCT FROM NEW.payload->>'displayName' OR profile.display_title IS DISTINCT FROM NEW.payload->>'displayTitle'
  THEN RAISE EXCEPTION 'PACKET_OWN_ACTIVE_SIGNATURE_REQUIRED' USING ERRCODE='42501';END IF;
  event_time:=(NEW.payload->>'signedAt')::timestamptz;
 ELSE
  IF parent.record_kind<>'packet_executive_attestation' OR parent.payload->>'packetId' IS DISTINCT FROM packet.id::text
   OR parent.payload->>'packetSha256' IS DISTINCT FROM packet.packet_sha256 OR parent.payload->>'seal' IS DISTINCT FROM NEW.payload->>'attestationSeal'
   OR NEW.payload->>'attestationRecordId' IS DISTINCT FROM parent.id::text OR actor<>packet.recipient_user_id
   OR public.ue_packet_receipt_authorized(NEW.organization_id,NEW.grievance_id,packet.id,parent.id,packet.packet_sha256,(NEW.payload->>'downloadAuditId')::uuid) IS NOT TRUE
   OR NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.id::text=NEW.payload->>'downloadAuditId'
    AND a.organization_id=NEW.organization_id AND a.user_id=actor AND a.resource_id::text=packet.id::text
    AND a.resource_type='grievance_handoff_packets' AND a.action='grievance_handoff_packet.download'
    AND a.details->>'archiveSha256'=NEW.payload->>'archiveSha256' AND a.details->>'sourcePacketSha256'=packet.packet_sha256
    AND a.details->>'recipientUserId'=actor AND a.created_at>=parent.recorded_at AND coalesce(a.details->>'outcome','success')='success'
    AND a.details->>'attestationRecordId'=parent.id::text AND a.details->>'attestationSeal'=parent.payload->>'seal'
    AND a.details->>'sourceSha256'=parent.payload->>'sourceSha256'
    AND EXISTS(SELECT FROM public.audit_logs proof WHERE proof.organization_id=NEW.organization_id AND proof.user_id=actor
      AND proof.resource_type='grievance_handoff_packets' AND proof.resource_id::text=packet.id::text
      AND proof.action='grievance_handoff_packet.download_proof' AND coalesce(proof.details->>'outcome','success')='success'
      AND proof.details->>'downloadAuditId'=a.id::text AND proof.details->'evidence'=NEW.payload->'downloadEvidence'
      AND proof.details->'evidence'->>'sourceSha256'=parent.payload->>'sourceSha256'
      AND proof.details->'evidence'->>'downloadNonce'=a.details->>'downloadNonce'))
  THEN RAISE EXCEPTION 'PACKET_NAMED_RECIPIENT_DOWNLOAD_REQUIRED' USING ERRCODE='42501';END IF;
  event_time:=(NEW.payload->>'receivedAt')::timestamptz;
 END IF;
 IF event_time IS NULL OR NOT isfinite(event_time) OR event_time IS DISTINCT FROM NEW.recorded_at
 THEN RAISE EXCEPTION 'PACKET_LIFECYCLE_SERVER_TIME_REQUIRED' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $packet_guard$;
REVOKE ALL ON FUNCTION public.ue_packet_lifecycle_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
CREATE TRIGGER ue_packet_lifecycle_source BEFORE INSERT ON public.grievance_representation_records FOR EACH ROW EXECUTE FUNCTION public.ue_packet_lifecycle_guard();
--> statement-breakpoint
CREATE FUNCTION public.ue_packet_lifecycle_audit_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $packet_audit$
BEGIN
 IF NEW.record_kind NOT IN ('packet_executive_attestation','packet_recipient_receipt') THEN RETURN NULL;END IF;
 IF NEW.record_kind='packet_recipient_receipt' AND public.ue_packet_receipt_authorized(NEW.organization_id,NEW.grievance_id,
  (NEW.payload->>'packetId')::uuid,NEW.parent_record_id,NEW.payload->>'packetSha256',(NEW.payload->>'downloadAuditId')::uuid) IS NOT TRUE
 THEN RAISE EXCEPTION 'PACKET_RECEIPT_AUTHORITY_EXPIRED_AT_COMMIT' USING ERRCODE='42501';END IF;
 IF NEW.record_kind='packet_executive_attestation' AND (
  public.ue_case_domain_authorized(NEW.organization_id,NEW.grievance_id,'case:transition') IS NOT TRUE
  OR NOT EXISTS(SELECT FROM public.ue_authority_resource_relationships r JOIN public.grievances g
    ON g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id
    WHERE r.organization_id=NEW.organization_id AND r.principal_user_id=NEW.recorded_by AND r.resource_type='case'
      AND r.resource_id=NEW.grievance_id AND r.relation IN('owner','assignee') AND r.origin='explicit'
      AND r.granted_by IS NOT NULL AND r.granted_by<>NEW.recorded_by AND r.status='active' AND r.revoked_at IS NULL
      AND isfinite(r.effective_at) AND r.effective_at<=clock_timestamp()
      AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>clock_timestamp() AND r.expires_at>r.effective_at))
      AND array_position(r.permissions,NULL) IS NULL
      AND NOT EXISTS(SELECT FROM unnest(r.permissions) permission WHERE permission='' OR permission<>btrim(permission))
      AND (NOT coalesce(g.has_legal_implications,false) OR r.privileged_access))
  OR NOT EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[NEW.recorded_by]) m
   WHERE m.user_id=NEW.recorded_by AND m.organization_id=NEW.organization_id AND m.member_active AND m.user_active AND m.lifecycle_state='active'
    AND lower(m.role)=NEW.actor_office AND lower(m.role)=ANY(ARRAY['president','vice_president','secretary_treasurer','national_officer']::text[])))
 THEN RAISE EXCEPTION 'PACKET_SIGNING_AUTHORITY_EXPIRED_AT_COMMIT' USING ERRCODE='42501';END IF;
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_id::text=NEW.id::text
  AND a.user_id=NEW.recorded_by AND a.action='grievance_handoff_packet.'||NEW.record_kind
  AND a.details->>'operationId'=NEW.payload->>'operationId' AND a.details->>'packetId'=NEW.payload->>'packetId'
  AND a.details->>'packetSha256'=NEW.payload->>'packetSha256' AND a.details->>'seal'=NEW.payload->>'seal'
  AND a.details->>'recipientUserId'=NEW.payload->>'recipientUserId'
  AND public.ue_case_domain_row_current(a.xmin))
 THEN RAISE EXCEPTION 'PACKET_LIFECYCLE_MANDATORY_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;

 RETURN NULL;
END $packet_audit$;
REVOKE ALL ON FUNCTION public.ue_packet_lifecycle_audit_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
CREATE CONSTRAINT TRIGGER ue_packet_lifecycle_audit AFTER INSERT ON public.grievance_representation_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_packet_lifecycle_audit_guard();
