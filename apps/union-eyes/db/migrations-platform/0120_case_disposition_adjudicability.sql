-- Prospective source-bound documentary case decisions. No historical row, owner or business grant is changed.
-- Every existing packet kind and parent rule is retained. Legacy unbound documentary rows remain historical only.
ALTER TABLE public.grievance_representation_records ADD COLUMN decision_sequence bigint;
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT ue_case_decision_sequence_ck CHECK((record_kind NOT IN ('abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation') OR decision_sequence IS NOT NULL) AND (decision_sequence IS NULL OR (decision_sequence > 0 AND record_kind IN ('abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation'))));
CREATE UNIQUE INDEX ue_case_decision_sequence_once ON public.grievance_representation_records(organization_id,grievance_id,decision_sequence) WHERE decision_sequence IS NOT NULL;
ALTER TABLE public.grievance_representation_records DROP CONSTRAINT grievance_representation_records_record_kind_check;
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT grievance_representation_records_record_kind_check CHECK(record_kind IN ('employer_initiated_filing','policy_filing','filing_approval','final_level_handoff','handoff_receipt','abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation','packet_executive_attestation','packet_recipient_receipt'));
ALTER TABLE public.grievance_representation_records DROP CONSTRAINT grievance_representation_records_parent_ck;
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT grievance_representation_records_parent_ck CHECK((record_kind IN ('filing_approval','handoff_receipt','abandonment_review','adjudication_approval','adjudication_representation','packet_executive_attestation','packet_recipient_receipt'))=(parent_record_id IS NOT NULL));
ALTER TABLE public.grievance_representation_records ADD CONSTRAINT ue_case_decision_payload_ck CHECK(((record_kind IN ('abandonment','beyond_control_exception') AND decision_sequence IS NULL) OR record_kind NOT IN ('abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation')) OR coalesce((
 case_kind='grievance' AND claim_id IS NULL AND grievance_id IS NOT NULL AND actor_office IS NULL
 AND jsonb_typeof(payload)='object' AND octet_length(payload::text)<=16384
 AND jsonb_typeof(payload->'evidenceRef')='string' AND length(btrim(payload->>'evidenceRef')) BETWEEN 1 AND 200
 AND payload->>'procedureBindingId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'ruleSetId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND payload->>'ruleSourceId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
 AND jsonb_typeof(payload->'ruleSetVersion')='number' AND payload->>'ruleSetVersion' ~ '^[1-9][0-9]*$'
 AND jsonb_typeof(payload->'sourceClause')='string' AND length(btrim(payload->>'sourceClause')) BETWEEN 1 AND 200
 AND (CASE record_kind
  WHEN 'abandonment' THEN payload->>'basis' IN('written_abandonment','missed_escalation_finding')
   AND jsonb_typeof(payload->'note')='string' AND length(btrim(payload->>'note')) BETWEEN 5 AND 2000
   AND ((payload->>'basis'='written_abandonment' AND payload->'missedDeadlineId'='null'::jsonb)
     OR (payload->>'basis'='missed_escalation_finding' AND payload->>'missedDeadlineId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
  WHEN 'beyond_control_exception' THEN jsonb_typeof(payload->'reason')='string' AND length(btrim(payload->>'reason')) BETWEEN 5 AND 2000
   AND (payload->'affectedDeadlineId'='null'::jsonb OR payload->>'affectedDeadlineId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
  ELSE payload->>'mandateId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
   AND jsonb_typeof(payload->'note')='string' AND length(btrim(payload->>'note')) BETWEEN 5 AND 2000
   AND (record_kind<>'abandonment_review' OR (payload->>'outcome' IN('confirm_abandonment','resume_escalation','reopen')
    AND (payload->'beyondControlRecordId'='null'::jsonb OR payload->>'beyondControlRecordId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
   AND (record_kind<>'adjudicability_finding' OR payload->>'decision' IN('eligible','not_adjudicable'))
   AND (record_kind<>'adjudication_approval' OR (jsonb_typeof(payload->'parentPartyRef')='string' AND length(btrim(payload->>'parentPartyRef')) BETWEEN 1 AND 200 AND payload->>'parentRecordingMode'='approved_delegated_signatory'))
 END)),false));
--> statement-breakpoint
CREATE FUNCTION public.ue_case_decision_json_key_v1(value text) RETURNS bytea LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $case_decision$
DECLARE result text:='';point integer;high integer;low integer;
BEGIN
 FOR position IN 1..char_length(value) LOOP
  point:=ascii(substr(value,position,1));
  IF point<=65535 THEN result:=result||lpad(to_hex(point),4,'0');
  ELSE high:=55296+(point-65536)/1024;low:=56320+mod(point-65536,1024);
   result:=result||lpad(to_hex(high),4,'0')||lpad(to_hex(low),4,'0');END IF;
 END LOOP;
 RETURN decode(result,'hex');
END;
$case_decision$;
REVOKE ALL ON FUNCTION public.ue_case_decision_json_key_v1(value text) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
GRANT EXECUTE ON FUNCTION public.ue_case_decision_json_key_v1(value text) TO union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE FUNCTION public.ue_case_decision_compact_json_v1(value jsonb) RETURNS text LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog AS $case_decision$
DECLARE kind text:=jsonb_typeof(value);result text;item record;first_item boolean:=true;number_value numeric;
BEGIN
 IF value IS NULL OR kind='null' THEN RETURN 'null';END IF;
 IF kind IN('string','boolean') THEN RETURN value::text;END IF;
 IF kind='number' THEN
  number_value:=(value::text)::numeric;
  IF number_value<>trunc(number_value) OR abs(number_value)>9007199254740991
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_SAFE_INTEGER_SOURCE_REQUIRED' USING ERRCODE='22023';END IF;
  RETURN trunc(number_value)::text;
 END IF;
 IF kind='array' THEN
  result:='[';
  FOR item IN SELECT element FROM jsonb_array_elements(value) WITH ORDINALITY AS a(element,ordinal) ORDER BY ordinal LOOP
   IF NOT first_item THEN result:=result||',';END IF;first_item:=false;
   result:=result||public.ue_case_decision_compact_json_v1(item.element);
  END LOOP;RETURN result||']';
 END IF;
 IF kind='object' THEN
  result:='{';
  FOR item IN SELECT key,entry FROM jsonb_each(value) AS o(key,entry) ORDER BY public.ue_case_decision_json_key_v1(key) LOOP
   IF NOT first_item THEN result:=result||',';END IF;first_item:=false;
   result:=result||to_jsonb(item.key)::text||':'||public.ue_case_decision_compact_json_v1(item.entry);
  END LOOP;RETURN result||'}';
 END IF;
 RAISE EXCEPTION 'EXTERNAL_PACKET_SOURCE_JSON_INVALID' USING ERRCODE='22023';
END;
$case_decision$;
REVOKE ALL ON FUNCTION public.ue_case_decision_compact_json_v1(value jsonb) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
GRANT EXECUTE ON FUNCTION public.ue_case_decision_compact_json_v1(value jsonb) TO union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE FUNCTION public.ue_case_decision_source_guard_v1() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $case_decision$#variable_conflict use_variable
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),'');
 binding record; rules record; policy jsonb; requirement jsonb; parent record; beyond record; mandate record;
 edition jsonb; admission jsonb; actual_snapshot jsonb; agreement record; grievance record; organization record;
 zone text; candidate_zone text; province_key text; source_kind text;
 person text; candidate_count integer; candidate_id text; matched integer;
BEGIN
 IF NEW.record_kind NOT IN ('abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation') THEN RETURN NEW;END IF;
 IF NEW.decision_sequence IS NOT NULL THEN RAISE EXCEPTION 'CASE_DECISION_SEQUENCE_SERVER_OWNED' USING ERRCODE='23514';END IF;
 IF TG_OP<>'INSERT' OR actor IS NULL OR NEW.recorded_by IS DISTINCT FROM actor OR NEW.case_kind<>'grievance'
  OR NEW.claim_id IS NOT NULL OR NEW.grievance_id IS NULL OR NEW.actor_office IS NOT NULL
  OR NEW.organization_id::text IS DISTINCT FROM nullif(current_setting('app.current_org_id',true),'')
  OR NOT isfinite(NEW.recorded_at) OR NEW.recorded_at<date_trunc('milliseconds',transaction_timestamp()) OR NEW.recorded_at>clock_timestamp()
  OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE
 THEN RAISE EXCEPTION 'CASE_DECISION_REAL_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 -- All immutable signatories and the current actor share the canonical ordered principal/resource locks.
 FOR person IN SELECT DISTINCT p.person FROM (
   SELECT actor person UNION SELECT recorded_by FROM public.grievance_representation_records
    WHERE organization_id=NEW.organization_id AND grievance_id=NEW.grievance_id
 ) p ORDER BY p.person LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0));
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||NEW.grievance_id::text,0));
 SELECT coalesce(max(decision_sequence),0)+1 INTO NEW.decision_sequence FROM public.grievance_representation_records WHERE organization_id=NEW.organization_id AND grievance_id=NEW.grievance_id;
 IF public.ue_case_domain_authorized(NEW.organization_id,NEW.grievance_id,'case:transition') IS NOT TRUE
 THEN RAISE EXCEPTION 'CASE_DECISION_CASE_AUTHORITY_REQUIRED' USING ERRCODE='42501';END IF;
 SELECT * INTO binding FROM public.grievance_procedure_bindings b WHERE b.organization_id=NEW.organization_id
  AND b.case_kind='grievance' AND b.grievance_id=NEW.grievance_id AND b.claim_id IS NULL AND b.superseded_at IS NULL;
 IF NOT FOUND OR binding.id::text IS DISTINCT FROM NEW.payload->>'procedureBindingId' OR binding.reference_day IS NULL
 THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_BINDING_REQUIRED' USING ERRCODE='23514';END IF;
 -- selectRuleSet refuses a missing dimension on ANY otherwise-applicable effective draft/reviewed/adopted candidate,
 -- including when another wildcard candidate matches. A known mismatch in a different dimension excludes that candidate.
 IF EXISTS(SELECT FROM public.procedural_rule_sets r JOIN public.procedural_rule_sources source
   ON source.organization_id=r.organization_id AND source.id=r.source_id
  WHERE r.organization_id=NEW.organization_id AND r.status IN('draft','reviewed','adopted')
   AND r.regime=binding.regime AND r.procedure_route=binding.procedure_route
   AND r.applicability->>'regime'=binding.regime AND r.applicability->>'procedureRoute'=binding.procedure_route
   AND r.effective_from<=binding.reference_day AND (r.effective_to IS NULL OR r.effective_to>binding.reference_day)
   AND (r.applicability->'employerIds'='"*"'::jsonb OR nullif(binding.employer_ref,'') IS NULL OR (r.applicability->'employerIds') ? binding.employer_ref)
   AND (r.applicability->'bargainingGroups'='"*"'::jsonb OR nullif(binding.bargaining_group,'') IS NULL OR (r.applicability->'bargainingGroups') ? binding.bargaining_group)
   AND (r.applicability->'classifications'='"*"'::jsonb OR nullif(binding.classification,'') IS NULL OR (r.applicability->'classifications') ? binding.classification)
   AND ((r.applicability->'employerIds'<>'"*"'::jsonb AND nullif(binding.employer_ref,'') IS NULL)
    OR (r.applicability->'bargainingGroups'<>'"*"'::jsonb AND nullif(binding.bargaining_group,'') IS NULL)
    OR (r.applicability->'classifications'<>'"*"'::jsonb AND nullif(binding.classification,'') IS NULL)))
 THEN RAISE EXCEPTION 'CASE_DECISION_SELECTION_MISSING_MATTER_FACT' USING ERRCODE='23514';END IF;
 SELECT count(*),min(r.id::text) INTO candidate_count,candidate_id FROM public.procedural_rule_sets r JOIN public.procedural_rule_sources s
  ON s.organization_id=r.organization_id AND s.id=r.source_id
 WHERE r.organization_id=NEW.organization_id AND r.status='adopted' AND r.regime=binding.regime AND r.procedure_route=binding.procedure_route
  AND r.applicability->>'regime'=binding.regime AND r.applicability->>'procedureRoute'=binding.procedure_route
  AND r.effective_from<=binding.reference_day AND (r.effective_to IS NULL OR r.effective_to>binding.reference_day)
  AND s.effective_from<=binding.reference_day AND (s.effective_to IS NULL OR s.effective_to>binding.reference_day)
  AND (r.applicability->'employerIds'='"*"'::jsonb OR (r.applicability->'employerIds') ? binding.employer_ref)
  AND (r.applicability->'bargainingGroups'='"*"'::jsonb OR (r.applicability->'bargainingGroups') ? binding.bargaining_group)
  AND (r.applicability->'classifications'='"*"'::jsonb OR (r.applicability->'classifications') ? binding.classification)
;
 SELECT * INTO rules FROM public.procedural_rule_sets WHERE organization_id=NEW.organization_id
  AND id::text=NEW.payload->>'ruleSetId' AND status='adopted' AND version::text=NEW.payload->>'ruleSetVersion'
  AND source_id::text=NEW.payload->>'ruleSourceId' AND regime=binding.regime AND procedure_route=binding.procedure_route;
 IF candidate_count<>1 OR NOT FOUND OR rules.id::text IS DISTINCT FROM candidate_id
  OR rules.effective_from>binding.reference_day OR (rules.effective_to IS NOT NULL AND rules.effective_to<=binding.reference_day)
  OR NOT(rules.applicability->'employerIds'='"*"'::jsonb OR (rules.applicability->'employerIds') ? binding.employer_ref)
  OR NOT(rules.applicability->'bargainingGroups'='"*"'::jsonb OR (rules.applicability->'bargainingGroups') ? binding.bargaining_group)
  OR NOT(rules.applicability->'classifications'='"*"'::jsonb OR (rules.applicability->'classifications') ? binding.classification)
 THEN RAISE EXCEPTION 'CASE_DECISION_EXACT_ADOPTED_SOURCE_REQUIRED' USING ERRCODE='23514';END IF;
  -- Same formal parent, agreement snapshot, source admission and reference-day checks as assertCaseAgreementEditionIn.
 SELECT * INTO grievance FROM public.grievances WHERE id=NEW.grievance_id AND organization_id=NEW.organization_id;
 SELECT source.source_kind INTO source_kind FROM public.procedural_rule_sources source WHERE id=rules.source_id AND organization_id=NEW.organization_id;
 edition:=rules.definition->'agreementEdition';
 IF source_kind='collective_agreement' AND (jsonb_typeof(edition) IS DISTINCT FROM 'object' OR jsonb_typeof(edition->'admission') IS DISTINCT FROM 'object')
 THEN RAISE EXCEPTION 'CASE_DECISION_ADMITTED_AGREEMENT_EDITION_REQUIRED' USING ERRCODE='23514';END IF;
 IF edition IS NOT NULL AND edition<>'null'::jsonb THEN
  IF grievance.id IS NULL OR grievance.cba_id::text IS DISTINCT FROM edition->>'agreementId'
   OR (grievance.employer_id IS NOT NULL AND grievance.employer_id::text IS DISTINCT FROM binding.employer_ref)
   OR (grievance.employer_id IS NULL AND edition->>'employerRef' IS NOT NULL AND edition->>'employerRef' IS DISTINCT FROM binding.employer_ref)
   OR binding.reference_day IS NULL OR binding.reference_day::text<edition->>'effectiveFromDay' OR binding.reference_day::text>edition->>'expiryDay'
  THEN RAISE EXCEPTION 'CASE_DECISION_ACTUAL_CASE_AGREEMENT_APPLICABILITY_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT * INTO agreement FROM public.collective_agreements WHERE id::text=edition->>'agreementId' AND organization_id=NEW.organization_id;
  IF NOT FOUND OR (jsonb_typeof(edition->'version') IS DISTINCT FROM 'number' OR agreement.version IS DISTINCT FROM (edition->>'version')::numeric) OR agreement.document_hash IS DISTINCT FROM edition->>'documentHash'
   OR agreement.document_hash !~ '^[a-f0-9]{64}$' OR isfinite(agreement.effective_date) IS NOT TRUE OR isfinite(agreement.expiry_date) IS NOT TRUE
   OR agreement.expiry_date<=agreement.effective_date
  THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_AGREEMENT_EDITION_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT settings,province_territory,address INTO organization FROM public.organizations WHERE id=NEW.organization_id;
  zone:=NULL;candidate_zone:=organization.settings->>'timezone';
  IF jsonb_typeof(organization.settings->'timezone')='string' AND EXISTS(SELECT FROM pg_timezone_names WHERE lower(name)=lower(candidate_zone)) THEN zone:=btrim(candidate_zone);END IF;
  IF zone IS NULL THEN
   province_key:=btrim(regexp_replace(upper(regexp_replace(normalize(coalesce(organization.province_territory,''),NFD),'[̀-ͯ]','','g')),'[^A-Z]+',' ','g'));
   zone:=coalesce('{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>province_key,'{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>('{"ONTARIO":"ON","QUEBEC":"QC","BRITISH COLUMBIA":"BC","COLOMBIE BRITANNIQUE":"BC","ALBERTA":"AB","MANITOBA":"MB","SASKATCHEWAN":"SK","NOVA SCOTIA":"NS","NOUVELLE ECOSSE":"NS","NEW BRUNSWICK":"NB","NOUVEAU BRUNSWICK":"NB","PRINCE EDWARD ISLAND":"PE","PEI":"PE","ILE DU PRINCE EDOUARD":"PE","NEWFOUNDLAND AND LABRADOR":"NL","NEWFOUNDLAND":"NL","TERRE NEUVE ET LABRADOR":"NL","YUKON":"YT","NORTHWEST TERRITORIES":"NT","TERRITOIRES DU NORD OUEST":"NT","NUNAVUT":"NU"}'::jsonb->>province_key));
  END IF;
  IF zone IS NULL THEN
   province_key:=btrim(regexp_replace(upper(regexp_replace(normalize(coalesce(organization.address->>'province',''),NFD),'[̀-ͯ]','','g')),'[^A-Z]+',' ','g'));
   zone:=coalesce('{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>province_key,'{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>('{"ONTARIO":"ON","QUEBEC":"QC","BRITISH COLUMBIA":"BC","COLOMBIE BRITANNIQUE":"BC","ALBERTA":"AB","MANITOBA":"MB","SASKATCHEWAN":"SK","NOVA SCOTIA":"NS","NOUVELLE ECOSSE":"NS","NEW BRUNSWICK":"NB","NOUVEAU BRUNSWICK":"NB","PRINCE EDWARD ISLAND":"PE","PEI":"PE","ILE DU PRINCE EDOUARD":"PE","NEWFOUNDLAND AND LABRADOR":"NL","NEWFOUNDLAND":"NL","TERRE NEUVE ET LABRADOR":"NL","YUKON":"YT","NORTHWEST TERRITORIES":"NT","TERRITOIRES DU NORD OUEST":"NT","NUNAVUT":"NU"}'::jsonb->>province_key));
  END IF;
  zone:=coalesce(zone,'America/Toronto');
  actual_snapshot:=jsonb_build_object('agreementId',agreement.id::text,'version',agreement.version,'documentHash',agreement.document_hash,
   'number',agreement.cba_number,'title',agreement.title,'jurisdiction',agreement.jurisdiction,'language',agreement.language,
   'employerRef',agreement.employer_id,'effectiveAt',to_char(agreement.effective_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'expiryAt',to_char(agreement.expiry_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'effectiveFromDay',to_char(agreement.effective_date AT TIME ZONE zone,'YYYY-MM-DD'),
   'expiryDay',to_char(agreement.expiry_date AT TIME ZONE zone,'YYYY-MM-DD'),'timeZone',zone,
   'rawTextDigest',CASE WHEN agreement.raw_text IS NULL THEN NULL ELSE encode(sha256(convert_to(agreement.raw_text,'UTF8')),'hex') END);
  admission:=agreement.structured_data->'proceduralSource';
  IF admission IS NOT NULL AND admission<>'null'::jsonb THEN
   IF jsonb_typeof(admission) IS DISTINCT FROM 'object'
    OR admission-ARRAY['documentId','versionId','versionNo','intakeId','contentHash','storageKeyDigest','sizeBytes','mimeType','scan','attachedBy','attachedAt']<>'{}'::jsonb
    OR (admission->>'documentId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR (admission->>'versionId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR (admission->>'intakeId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR jsonb_typeof(admission->'versionNo') IS DISTINCT FROM 'number' OR ((admission->>'versionNo')::numeric>0 AND (admission->>'versionNo')::numeric=trunc((admission->>'versionNo')::numeric)) IS NOT TRUE
    OR jsonb_typeof(admission->'sizeBytes') IS DISTINCT FROM 'number' OR ((admission->>'sizeBytes')::numeric>0 AND (admission->>'sizeBytes')::numeric=trunc((admission->>'sizeBytes')::numeric)) IS NOT TRUE
    OR admission->>'contentHash' IS DISTINCT FROM agreement.document_hash OR (admission->>'storageKeyDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE
    OR jsonb_typeof(admission->'mimeType') IS DISTINCT FROM 'string' OR length(admission->>'mimeType')<1
    OR jsonb_typeof(admission->'attachedBy') IS DISTINCT FROM 'string' OR length(admission->>'attachedBy')<1
    OR jsonb_typeof(admission->'attachedAt') IS DISTINCT FROM 'string'
    OR (admission->>'attachedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$') IS NOT TRUE
    OR jsonb_typeof(admission->'scan') IS DISTINCT FROM 'object'
    OR (admission->'scan')-ARRAY['status','engine','scannedAt']<>'{}'::jsonb
    OR admission->'scan'->>'status' IS DISTINCT FROM 'clean' OR admission->'scan'->>'engine' IS DISTINCT FROM 'clamav'
    OR (admission->'scan'->>'scannedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$') IS NOT TRUE
   THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_ADMISSION_SHAPE_REQUIRED' USING ERRCODE='23514';END IF;
   IF isfinite((admission->>'attachedAt')::timestamptz) IS NOT TRUE OR isfinite((admission->'scan'->>'scannedAt')::timestamptz) IS NOT TRUE
   THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_ADMISSION_TIME_REQUIRED' USING ERRCODE='23514';END IF;
   SELECT count(*) INTO matched FROM public.documents d
    JOIN public.document_versions v ON v.document_id=d.id AND v.organization_id=d.organization_id
    JOIN public.document_intakes i ON i.accepted_document_id=d.id AND i.accepted_version_id=v.id AND i.organization_id=d.organization_id
    JOIN public.document_links l ON l.document_id=d.id AND l.organization_id=d.organization_id AND l.linked_entity_type='collective_agreement' AND l.linked_entity_id=agreement.id
   WHERE d.id=(admission->>'documentId')::uuid AND v.id=(admission->>'versionId')::uuid AND i.id=(admission->>'intakeId')::uuid AND d.organization_id=NEW.organization_id
    AND d.status='active' AND d.privacy_label='public_internal' AND d.deleted_at IS NULL
    AND v.version_no=(admission->>'versionNo')::numeric AND v.content_hash=admission->>'contentHash' AND i.content_hash=v.content_hash AND i.storage_key=v.storage_key
    AND i.status='accepted' AND i.object_state='attached' AND i.size_bytes=(admission->>'sizeBytes')::numeric AND i.mime_type=admission->>'mimeType'
    AND (i.matter_type IS NULL OR (i.matter_type='collective_agreement' AND i.matter_id=agreement.id))
    AND (i.operation='create_document' OR (i.operation='append_version' AND i.target_document_id=d.id))
    AND encode(sha256(convert_to(v.storage_key,'UTF8')),'hex')=admission->>'storageKeyDigest'
    AND NOT EXISTS(SELECT FROM public.document_links other WHERE other.document_id=d.id
      AND (other.organization_id<>d.organization_id OR other.linked_entity_type<>'collective_agreement' OR other.linked_entity_id<>agreement.id));
   IF matched<>1 THEN RAISE EXCEPTION 'CASE_DECISION_DURABLE_AGREEMENT_ADMISSION_REQUIRED' USING ERRCODE='23514';END IF;
   actual_snapshot:=actual_snapshot||jsonb_build_object('admission',admission);
  END IF;
  IF encode(sha256(convert_to(public.ue_case_decision_compact_json_v1(actual_snapshot),'UTF8')),'hex') IS DISTINCT FROM edition->>'snapshotDigest'
  THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_SNAPSHOT_CHANGED' USING ERRCODE='23514';END IF;
 END IF;

 policy:=rules.definition->'workflow'->(CASE WHEN NEW.record_kind IN('abandonment','beyond_control_exception','abandonment_review') THEN 'disposition' ELSE 'adjudication' END);
 IF jsonb_typeof(policy) IS DISTINCT FROM 'object' OR NEW.payload->>'sourceClause' IS DISTINCT FROM policy->>(CASE
  WHEN NEW.record_kind='beyond_control_exception' THEN 'beyondControlClause'
  WHEN NEW.record_kind IN('abandonment','abandonment_review') THEN 'abandonmentClause' ELSE 'sourceClause' END)
 THEN RAISE EXCEPTION 'CASE_DECISION_EXACT_POLICY_REQUIRED' USING ERRCODE='23514';END IF;
 IF NEW.record_kind IN('abandonment','beyond_control_exception','abandonment_review') THEN
  IF jsonb_typeof(policy->'reviewIndependent') IS DISTINCT FROM 'boolean' OR jsonb_typeof(policy->'reviewAuthority') IS DISTINCT FROM 'object'
   OR jsonb_typeof(policy->'escalationClockKeys') IS DISTINCT FROM 'array'
   THEN RAISE EXCEPTION 'CASE_DECISION_EXPLICIT_REVIEW_POLICY_REQUIRED' USING ERRCODE='23514';END IF;
 ELSE
  IF jsonb_typeof(policy->'determinationAuthority') IS DISTINCT FROM 'object' OR jsonb_typeof(policy->'eligibleCategories') IS DISTINCT FROM 'array'
   OR (jsonb_typeof(policy->'parentApproval') IN('object','null')) IS NOT TRUE
   OR (jsonb_typeof(policy->'representationAuthority') IN('object','null')) IS NOT TRUE
   OR jsonb_typeof(policy->'referralClockKey') IS DISTINCT FROM 'string'
   THEN RAISE EXCEPTION 'CASE_DECISION_EXPLICIT_ADJUDICATION_POLICY_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.parent_record_id IS NOT NULL THEN
  SELECT * INTO parent FROM public.grievance_representation_records WHERE id=NEW.parent_record_id
   AND organization_id=NEW.organization_id AND grievance_id=NEW.grievance_id AND case_kind='grievance' AND claim_id IS NULL;
  IF NOT FOUND OR parent.decision_sequence IS NULL OR parent.decision_sequence<1 OR ((NEW.record_kind='adjudication_approval' OR (NEW.record_kind='abandonment_review' AND policy->'reviewIndependent'='true'::jsonb)) AND parent.recorded_by=actor) OR parent.payload->'procedureBindingId' IS DISTINCT FROM NEW.payload->'procedureBindingId'
   OR parent.payload->'ruleSetId' IS DISTINCT FROM NEW.payload->'ruleSetId' OR parent.payload->'ruleSetVersion' IS DISTINCT FROM NEW.payload->'ruleSetVersion'
   OR parent.payload->'ruleSourceId' IS DISTINCT FROM NEW.payload->'ruleSourceId'
   OR (NEW.record_kind='abandonment_review' AND parent.record_kind<>'abandonment')
   OR (NEW.record_kind IN('adjudication_approval','adjudication_representation') AND (parent.record_kind<>'adjudicability_finding' OR parent.payload->>'decision'<>'eligible'))
  THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_INDEPENDENT_PARENT_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.record_kind='abandonment' AND NEW.payload->>'basis'='missed_escalation_finding' THEN
  IF NOT EXISTS(SELECT FROM public.grievance_deadlines d JOIN public.grievances deadline_parent ON deadline_parent.id=d.grievance_id WHERE d.id::text=NEW.payload->>'missedDeadlineId'
   AND deadline_parent.organization_id=NEW.organization_id AND d.grievance_id=NEW.grievance_id AND d.superseded_at IS NULL
   AND d.status NOT IN('completed','met','waived','cancelled','superseded') AND d.due_date<clock_timestamp()
   AND d.calculation_provenance->'caseSource'->'bindingId'=NEW.payload->'procedureBindingId'
   AND d.calculation_provenance->'ruleSet'->'id'=NEW.payload->'ruleSetId'
   AND d.calculation_provenance->'ruleSet'->'version'=NEW.payload->'ruleSetVersion'
   AND EXISTS(SELECT FROM jsonb_array_elements_text(policy->'escalationClockKeys') key WHERE d.deadline_type='procedural:'||key))
  THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_MISSED_ESCALATION_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.record_kind='beyond_control_exception' AND NEW.payload->>'affectedDeadlineId' IS NOT NULL AND NOT EXISTS(
  SELECT FROM public.grievance_deadlines d JOIN public.grievances deadline_parent ON deadline_parent.id=d.grievance_id WHERE d.id::text=NEW.payload->>'affectedDeadlineId'
   AND deadline_parent.organization_id=NEW.organization_id AND d.grievance_id=NEW.grievance_id AND d.superseded_at IS NULL
   AND d.calculation_provenance->'caseSource'->'bindingId'=NEW.payload->'procedureBindingId'
   AND d.calculation_provenance->'ruleSet'->'id'=NEW.payload->'ruleSetId'
   AND d.calculation_provenance->'ruleSet'->'version'=NEW.payload->'ruleSetVersion')
 THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_AFFECTED_DEADLINE_REQUIRED' USING ERRCODE='23514';END IF;
 IF NEW.record_kind='abandonment_review' THEN
  IF NEW.payload->>'beyondControlRecordId' IS NOT NULL THEN
   SELECT * INTO beyond FROM public.grievance_representation_records b WHERE b.organization_id=NEW.organization_id
    AND b.grievance_id=NEW.grievance_id AND b.id::text=NEW.payload->>'beyondControlRecordId' AND b.record_kind='beyond_control_exception'
    AND b.payload->'procedureBindingId'=NEW.payload->'procedureBindingId' AND b.payload->'ruleSetId'=NEW.payload->'ruleSetId'
    AND b.payload->'ruleSetVersion'=NEW.payload->'ruleSetVersion' AND b.payload->'ruleSourceId'=NEW.payload->'ruleSourceId' AND b.decision_sequence>0;
   IF NOT FOUND OR (beyond.payload->>'affectedDeadlineId' IS NOT NULL AND beyond.payload->'affectedDeadlineId' IS DISTINCT FROM parent.payload->'missedDeadlineId')
   THEN RAISE EXCEPTION 'CASE_DECISION_EXACT_BEYOND_CONTROL_FINDING_REQUIRED' USING ERRCODE='23514';END IF;
  ELSIF NEW.payload->>'outcome'<>'confirm_abandonment' THEN
   RAISE EXCEPTION 'CASE_DECISION_BEYOND_CONTROL_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;
 END IF;
 IF NEW.record_kind='adjudicability_finding' AND (NEW.payload->'matterCategory' IS DISTINCT FROM to_jsonb(binding.matter_category)
   OR (NEW.payload->>'decision'='eligible' AND NOT((policy->'eligibleCategories') ? binding.matter_category)))
 THEN RAISE EXCEPTION 'CASE_DECISION_ADJUDICABLE_CATEGORY_REQUIRED' USING ERRCODE='23514';END IF;
 requirement:=CASE NEW.record_kind WHEN 'abandonment_review' THEN policy->'reviewAuthority'
  WHEN 'adjudicability_finding' THEN policy->'determinationAuthority' WHEN 'adjudication_approval' THEN policy->'parentApproval'
  WHEN 'adjudication_representation' THEN policy->'representationAuthority' ELSE NULL END;
 IF NEW.record_kind IN('abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation') THEN
  IF jsonb_typeof(requirement) IS DISTINCT FROM 'object' OR (NEW.record_kind='adjudication_approval'
   AND (NEW.payload->>'parentPartyRef' IS DISTINCT FROM requirement->>'partyRef' OR requirement->>'recordingMode' IS DISTINCT FROM 'approved_delegated_signatory' OR NEW.payload->>'parentRecordingMode' IS DISTINCT FROM requirement->>'recordingMode'))
  THEN RAISE EXCEPTION 'CASE_DECISION_ADOPTED_INSTITUTIONAL_REQUIREMENT_REQUIRED' USING ERRCODE='42501';END IF;
  SELECT m.* INTO mandate FROM public.ue_authority_mandates m JOIN public.ue_authority_issuance_rules r
   ON r.organization_id=m.organization_id AND r.id=m.issuance_rule_id
  WHERE m.organization_id=NEW.organization_id AND m.id::text=NEW.payload->>'mandateId' AND m.principal_user_id=actor
   AND m.kind='executive_office' AND m.status='active' AND m.revoked_at IS NULL AND m.revoked_by IS NULL
   AND m.source_instrument=requirement->>'sourceInstrument' AND (requirement->>'power')=ANY(m.powers)
   AND r.source_instrument<>'' AND r.source_instrument<>'PENDING_INSTITUTIONAL_SOURCE'
   AND isfinite(r.created_at) AND isfinite(r.activated_at) AND r.activated_at<=NEW.recorded_at
   AND isfinite(m.created_at) AND m.created_at<=NEW.recorded_at
   AND (r.max_term_days IS NULL OR (r.max_term_days>0 AND m.expires_at-m.effective_at<=make_interval(days=>r.max_term_days)))
   AND m.scope=jsonb_build_object('resourceIds',jsonb_build_array(NEW.grievance_id::text))
   AND m.granted_by<>actor AND m.requires_acceptance AND isfinite(m.effective_at) AND isfinite(m.expires_at)
   AND m.effective_at<=clock_timestamp() AND m.expires_at>clock_timestamp() AND m.expires_at>m.effective_at
   AND r.domain='executive_office' AND r.operation='issue' AND r.status='active' AND r.requires_acceptance
   AND m.powers<@r.allowed_powers AND (requirement->>'power')=ANY(r.allowed_powers)
   AND cardinality(r.approved_by)>=2 AND cardinality(r.approved_by)=(SELECT count(DISTINCT approver) FROM unnest(r.approved_by) approver)
   AND NOT(r.drafted_by=ANY(r.approved_by))
   AND EXISTS(SELECT FROM public.ue_authority_approval_requests request WHERE request.organization_id=r.organization_id
    AND request.subject_type='rule_adoption' AND request.subject_id=r.id AND request.status='satisfied'
    AND request.required_approvals>=2 AND request.decided_at<=r.activated_at
    AND (SELECT array_agg(DISTINCT d.authority_line_user_id::text ORDER BY d.authority_line_user_id::text) FROM public.ue_authority_approval_decisions d
      WHERE d.organization_id=request.organization_id AND d.approval_request_id=request.id AND d.decision='approved'
       AND d.approver_user_id=d.authority_line_user_id AND d.delegation_id IS NULL AND d.approver_user_id<>r.drafted_by)
      IS NOT DISTINCT FROM (SELECT array_agg(approved::text ORDER BY approved::text) FROM unnest(r.approved_by) approved))
   AND (r.required_independent_approvals=0 OR EXISTS(SELECT FROM public.ue_authority_approval_requests request
    WHERE request.organization_id=m.organization_id AND request.id=m.approval_request_id AND request.subject_type='issuance:executive_office'
    AND request.subject_id=m.id AND request.proposed_by=m.granted_by AND request.subject_author_id=m.principal_user_id
    AND request.status='satisfied' AND request.required_approvals>=r.required_independent_approvals
    AND (SELECT count(DISTINCT d.authority_line_user_id) FROM public.ue_authority_approval_decisions d
     WHERE d.organization_id=request.organization_id AND d.approval_request_id=request.id AND d.decision='approved'
      AND d.approver_user_id=d.authority_line_user_id AND d.delegation_id IS NULL AND d.approver_user_id<>m.principal_user_id AND d.approver_user_id<>m.granted_by)>=request.required_approvals))
   AND EXISTS(SELECT FROM public.ue_authority_acceptances a WHERE a.organization_id=m.organization_id
    AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=actor
    AND isfinite(a.accepted_at) AND a.accepted_at<=clock_timestamp());
  SELECT count(*) INTO matched FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) member
   WHERE member.user_id=actor AND member.organization_id=NEW.organization_id AND member.member_active AND member.user_active AND member.lifecycle_state='active';
  IF mandate.id IS NULL OR matched<>1 OR EXISTS(SELECT FROM public.ue_authority_recusals
    WHERE organization_id=NEW.organization_id AND principal_user_id=actor AND resource_type='case' AND resource_id=NEW.grievance_id AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= clock_timestamp()
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE))
   OR EXISTS(SELECT FROM public.case_respondents respondent JOIN public.case_authority_scopes scoped
    ON scoped.organization_id=respondent.organization_id AND scoped.id=respondent.scope_id
    WHERE scoped.organization_id=NEW.organization_id AND scoped.case_id=NEW.grievance_id AND respondent.respondent_user_id=actor AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= clock_timestamp() AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE))
  THEN RAISE EXCEPTION 'CASE_DECISION_ACCEPTED_SCOPED_MANDATE_REQUIRED' USING ERRCODE='42501';END IF;
 END IF;
 
 RETURN NEW;
END;
$case_decision$;
REVOKE ALL ON FUNCTION public.ue_case_decision_source_guard_v1() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE FUNCTION public.ue_case_decision_audit_guard_v1() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $case_decision$#variable_conflict use_variable
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),'');
 binding record; rules record; policy jsonb; requirement jsonb; parent record; beyond record; mandate record;
 edition jsonb; admission jsonb; actual_snapshot jsonb; agreement record; grievance record; organization record;
 zone text; candidate_zone text; province_key text; source_kind text;
 person text; candidate_count integer; candidate_id text; matched integer;
BEGIN
 IF NEW.record_kind NOT IN ('abandonment','beyond_control_exception','abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation') THEN RETURN NEW;END IF;
 
 IF TG_OP<>'INSERT' OR actor IS NULL OR NEW.recorded_by IS DISTINCT FROM actor OR NEW.case_kind<>'grievance'
  OR NEW.claim_id IS NOT NULL OR NEW.grievance_id IS NULL OR NEW.actor_office IS NOT NULL
  OR NEW.organization_id::text IS DISTINCT FROM nullif(current_setting('app.current_org_id',true),'')
  OR NOT isfinite(NEW.recorded_at) OR NEW.recorded_at<date_trunc('milliseconds',transaction_timestamp()) OR NEW.recorded_at>clock_timestamp()
  OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE
 THEN RAISE EXCEPTION 'CASE_DECISION_REAL_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 -- All immutable signatories and the current actor share the canonical ordered principal/resource locks.
 FOR person IN SELECT DISTINCT p.person FROM (
   SELECT actor person UNION SELECT recorded_by FROM public.grievance_representation_records
    WHERE organization_id=NEW.organization_id AND grievance_id=NEW.grievance_id
 ) p ORDER BY p.person LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0));
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||NEW.grievance_id::text,0));
 IF NEW.decision_sequence IS NULL OR NEW.decision_sequence<1 THEN RAISE EXCEPTION 'CASE_DECISION_ORDERED_SOURCE_REQUIRED' USING ERRCODE='23514';END IF;
 IF public.ue_case_domain_authorized(NEW.organization_id,NEW.grievance_id,'case:transition') IS NOT TRUE
 THEN RAISE EXCEPTION 'CASE_DECISION_CASE_AUTHORITY_REQUIRED' USING ERRCODE='42501';END IF;
 SELECT * INTO binding FROM public.grievance_procedure_bindings b WHERE b.organization_id=NEW.organization_id
  AND b.case_kind='grievance' AND b.grievance_id=NEW.grievance_id AND b.claim_id IS NULL AND b.superseded_at IS NULL;
 IF NOT FOUND OR binding.id::text IS DISTINCT FROM NEW.payload->>'procedureBindingId' OR binding.reference_day IS NULL
 THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_BINDING_REQUIRED' USING ERRCODE='23514';END IF;
 -- selectRuleSet refuses a missing dimension on ANY otherwise-applicable effective draft/reviewed/adopted candidate,
 -- including when another wildcard candidate matches. A known mismatch in a different dimension excludes that candidate.
 IF EXISTS(SELECT FROM public.procedural_rule_sets r JOIN public.procedural_rule_sources source
   ON source.organization_id=r.organization_id AND source.id=r.source_id
  WHERE r.organization_id=NEW.organization_id AND r.status IN('draft','reviewed','adopted')
   AND r.regime=binding.regime AND r.procedure_route=binding.procedure_route
   AND r.applicability->>'regime'=binding.regime AND r.applicability->>'procedureRoute'=binding.procedure_route
   AND r.effective_from<=binding.reference_day AND (r.effective_to IS NULL OR r.effective_to>binding.reference_day)
   AND (r.applicability->'employerIds'='"*"'::jsonb OR nullif(binding.employer_ref,'') IS NULL OR (r.applicability->'employerIds') ? binding.employer_ref)
   AND (r.applicability->'bargainingGroups'='"*"'::jsonb OR nullif(binding.bargaining_group,'') IS NULL OR (r.applicability->'bargainingGroups') ? binding.bargaining_group)
   AND (r.applicability->'classifications'='"*"'::jsonb OR nullif(binding.classification,'') IS NULL OR (r.applicability->'classifications') ? binding.classification)
   AND ((r.applicability->'employerIds'<>'"*"'::jsonb AND nullif(binding.employer_ref,'') IS NULL)
    OR (r.applicability->'bargainingGroups'<>'"*"'::jsonb AND nullif(binding.bargaining_group,'') IS NULL)
    OR (r.applicability->'classifications'<>'"*"'::jsonb AND nullif(binding.classification,'') IS NULL)))
 THEN RAISE EXCEPTION 'CASE_DECISION_SELECTION_MISSING_MATTER_FACT' USING ERRCODE='23514';END IF;
 SELECT count(*),min(r.id::text) INTO candidate_count,candidate_id FROM public.procedural_rule_sets r JOIN public.procedural_rule_sources s
  ON s.organization_id=r.organization_id AND s.id=r.source_id
 WHERE r.organization_id=NEW.organization_id AND r.status='adopted' AND r.regime=binding.regime AND r.procedure_route=binding.procedure_route
  AND r.applicability->>'regime'=binding.regime AND r.applicability->>'procedureRoute'=binding.procedure_route
  AND r.effective_from<=binding.reference_day AND (r.effective_to IS NULL OR r.effective_to>binding.reference_day)
  AND s.effective_from<=binding.reference_day AND (s.effective_to IS NULL OR s.effective_to>binding.reference_day)
  AND (r.applicability->'employerIds'='"*"'::jsonb OR (r.applicability->'employerIds') ? binding.employer_ref)
  AND (r.applicability->'bargainingGroups'='"*"'::jsonb OR (r.applicability->'bargainingGroups') ? binding.bargaining_group)
  AND (r.applicability->'classifications'='"*"'::jsonb OR (r.applicability->'classifications') ? binding.classification)
;
 SELECT * INTO rules FROM public.procedural_rule_sets WHERE organization_id=NEW.organization_id
  AND id::text=NEW.payload->>'ruleSetId' AND status='adopted' AND version::text=NEW.payload->>'ruleSetVersion'
  AND source_id::text=NEW.payload->>'ruleSourceId' AND regime=binding.regime AND procedure_route=binding.procedure_route;
 IF candidate_count<>1 OR NOT FOUND OR rules.id::text IS DISTINCT FROM candidate_id
  OR rules.effective_from>binding.reference_day OR (rules.effective_to IS NOT NULL AND rules.effective_to<=binding.reference_day)
  OR NOT(rules.applicability->'employerIds'='"*"'::jsonb OR (rules.applicability->'employerIds') ? binding.employer_ref)
  OR NOT(rules.applicability->'bargainingGroups'='"*"'::jsonb OR (rules.applicability->'bargainingGroups') ? binding.bargaining_group)
  OR NOT(rules.applicability->'classifications'='"*"'::jsonb OR (rules.applicability->'classifications') ? binding.classification)
 THEN RAISE EXCEPTION 'CASE_DECISION_EXACT_ADOPTED_SOURCE_REQUIRED' USING ERRCODE='23514';END IF;
  -- Same formal parent, agreement snapshot, source admission and reference-day checks as assertCaseAgreementEditionIn.
 SELECT * INTO grievance FROM public.grievances WHERE id=NEW.grievance_id AND organization_id=NEW.organization_id;
 SELECT source.source_kind INTO source_kind FROM public.procedural_rule_sources source WHERE id=rules.source_id AND organization_id=NEW.organization_id;
 edition:=rules.definition->'agreementEdition';
 IF source_kind='collective_agreement' AND (jsonb_typeof(edition) IS DISTINCT FROM 'object' OR jsonb_typeof(edition->'admission') IS DISTINCT FROM 'object')
 THEN RAISE EXCEPTION 'CASE_DECISION_ADMITTED_AGREEMENT_EDITION_REQUIRED' USING ERRCODE='23514';END IF;
 IF edition IS NOT NULL AND edition<>'null'::jsonb THEN
  IF grievance.id IS NULL OR grievance.cba_id::text IS DISTINCT FROM edition->>'agreementId'
   OR (grievance.employer_id IS NOT NULL AND grievance.employer_id::text IS DISTINCT FROM binding.employer_ref)
   OR (grievance.employer_id IS NULL AND edition->>'employerRef' IS NOT NULL AND edition->>'employerRef' IS DISTINCT FROM binding.employer_ref)
   OR binding.reference_day IS NULL OR binding.reference_day::text<edition->>'effectiveFromDay' OR binding.reference_day::text>edition->>'expiryDay'
  THEN RAISE EXCEPTION 'CASE_DECISION_ACTUAL_CASE_AGREEMENT_APPLICABILITY_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT * INTO agreement FROM public.collective_agreements WHERE id::text=edition->>'agreementId' AND organization_id=NEW.organization_id;
  IF NOT FOUND OR (jsonb_typeof(edition->'version') IS DISTINCT FROM 'number' OR agreement.version IS DISTINCT FROM (edition->>'version')::numeric) OR agreement.document_hash IS DISTINCT FROM edition->>'documentHash'
   OR agreement.document_hash !~ '^[a-f0-9]{64}$' OR isfinite(agreement.effective_date) IS NOT TRUE OR isfinite(agreement.expiry_date) IS NOT TRUE
   OR agreement.expiry_date<=agreement.effective_date
  THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_AGREEMENT_EDITION_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT settings,province_territory,address INTO organization FROM public.organizations WHERE id=NEW.organization_id;
  zone:=NULL;candidate_zone:=organization.settings->>'timezone';
  IF jsonb_typeof(organization.settings->'timezone')='string' AND EXISTS(SELECT FROM pg_timezone_names WHERE lower(name)=lower(candidate_zone)) THEN zone:=btrim(candidate_zone);END IF;
  IF zone IS NULL THEN
   province_key:=btrim(regexp_replace(upper(regexp_replace(normalize(coalesce(organization.province_territory,''),NFD),'[̀-ͯ]','','g')),'[^A-Z]+',' ','g'));
   zone:=coalesce('{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>province_key,'{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>('{"ONTARIO":"ON","QUEBEC":"QC","BRITISH COLUMBIA":"BC","COLOMBIE BRITANNIQUE":"BC","ALBERTA":"AB","MANITOBA":"MB","SASKATCHEWAN":"SK","NOVA SCOTIA":"NS","NOUVELLE ECOSSE":"NS","NEW BRUNSWICK":"NB","NOUVEAU BRUNSWICK":"NB","PRINCE EDWARD ISLAND":"PE","PEI":"PE","ILE DU PRINCE EDOUARD":"PE","NEWFOUNDLAND AND LABRADOR":"NL","NEWFOUNDLAND":"NL","TERRE NEUVE ET LABRADOR":"NL","YUKON":"YT","NORTHWEST TERRITORIES":"NT","TERRITOIRES DU NORD OUEST":"NT","NUNAVUT":"NU"}'::jsonb->>province_key));
  END IF;
  IF zone IS NULL THEN
   province_key:=btrim(regexp_replace(upper(regexp_replace(normalize(coalesce(organization.address->>'province',''),NFD),'[̀-ͯ]','','g')),'[^A-Z]+',' ','g'));
   zone:=coalesce('{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>province_key,'{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>('{"ONTARIO":"ON","QUEBEC":"QC","BRITISH COLUMBIA":"BC","COLOMBIE BRITANNIQUE":"BC","ALBERTA":"AB","MANITOBA":"MB","SASKATCHEWAN":"SK","NOVA SCOTIA":"NS","NOUVELLE ECOSSE":"NS","NEW BRUNSWICK":"NB","NOUVEAU BRUNSWICK":"NB","PRINCE EDWARD ISLAND":"PE","PEI":"PE","ILE DU PRINCE EDOUARD":"PE","NEWFOUNDLAND AND LABRADOR":"NL","NEWFOUNDLAND":"NL","TERRE NEUVE ET LABRADOR":"NL","YUKON":"YT","NORTHWEST TERRITORIES":"NT","TERRITOIRES DU NORD OUEST":"NT","NUNAVUT":"NU"}'::jsonb->>province_key));
  END IF;
  zone:=coalesce(zone,'America/Toronto');
  actual_snapshot:=jsonb_build_object('agreementId',agreement.id::text,'version',agreement.version,'documentHash',agreement.document_hash,
   'number',agreement.cba_number,'title',agreement.title,'jurisdiction',agreement.jurisdiction,'language',agreement.language,
   'employerRef',agreement.employer_id,'effectiveAt',to_char(agreement.effective_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'expiryAt',to_char(agreement.expiry_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'effectiveFromDay',to_char(agreement.effective_date AT TIME ZONE zone,'YYYY-MM-DD'),
   'expiryDay',to_char(agreement.expiry_date AT TIME ZONE zone,'YYYY-MM-DD'),'timeZone',zone,
   'rawTextDigest',CASE WHEN agreement.raw_text IS NULL THEN NULL ELSE encode(sha256(convert_to(agreement.raw_text,'UTF8')),'hex') END);
  admission:=agreement.structured_data->'proceduralSource';
  IF admission IS NOT NULL AND admission<>'null'::jsonb THEN
   IF jsonb_typeof(admission) IS DISTINCT FROM 'object'
    OR admission-ARRAY['documentId','versionId','versionNo','intakeId','contentHash','storageKeyDigest','sizeBytes','mimeType','scan','attachedBy','attachedAt']<>'{}'::jsonb
    OR (admission->>'documentId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR (admission->>'versionId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR (admission->>'intakeId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR jsonb_typeof(admission->'versionNo') IS DISTINCT FROM 'number' OR ((admission->>'versionNo')::numeric>0 AND (admission->>'versionNo')::numeric=trunc((admission->>'versionNo')::numeric)) IS NOT TRUE
    OR jsonb_typeof(admission->'sizeBytes') IS DISTINCT FROM 'number' OR ((admission->>'sizeBytes')::numeric>0 AND (admission->>'sizeBytes')::numeric=trunc((admission->>'sizeBytes')::numeric)) IS NOT TRUE
    OR admission->>'contentHash' IS DISTINCT FROM agreement.document_hash OR (admission->>'storageKeyDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE
    OR jsonb_typeof(admission->'mimeType') IS DISTINCT FROM 'string' OR length(admission->>'mimeType')<1
    OR jsonb_typeof(admission->'attachedBy') IS DISTINCT FROM 'string' OR length(admission->>'attachedBy')<1
    OR jsonb_typeof(admission->'attachedAt') IS DISTINCT FROM 'string'
    OR (admission->>'attachedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$') IS NOT TRUE
    OR jsonb_typeof(admission->'scan') IS DISTINCT FROM 'object'
    OR (admission->'scan')-ARRAY['status','engine','scannedAt']<>'{}'::jsonb
    OR admission->'scan'->>'status' IS DISTINCT FROM 'clean' OR admission->'scan'->>'engine' IS DISTINCT FROM 'clamav'
    OR (admission->'scan'->>'scannedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$') IS NOT TRUE
   THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_ADMISSION_SHAPE_REQUIRED' USING ERRCODE='23514';END IF;
   IF isfinite((admission->>'attachedAt')::timestamptz) IS NOT TRUE OR isfinite((admission->'scan'->>'scannedAt')::timestamptz) IS NOT TRUE
   THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_ADMISSION_TIME_REQUIRED' USING ERRCODE='23514';END IF;
   SELECT count(*) INTO matched FROM public.documents d
    JOIN public.document_versions v ON v.document_id=d.id AND v.organization_id=d.organization_id
    JOIN public.document_intakes i ON i.accepted_document_id=d.id AND i.accepted_version_id=v.id AND i.organization_id=d.organization_id
    JOIN public.document_links l ON l.document_id=d.id AND l.organization_id=d.organization_id AND l.linked_entity_type='collective_agreement' AND l.linked_entity_id=agreement.id
   WHERE d.id=(admission->>'documentId')::uuid AND v.id=(admission->>'versionId')::uuid AND i.id=(admission->>'intakeId')::uuid AND d.organization_id=NEW.organization_id
    AND d.status='active' AND d.privacy_label='public_internal' AND d.deleted_at IS NULL
    AND v.version_no=(admission->>'versionNo')::numeric AND v.content_hash=admission->>'contentHash' AND i.content_hash=v.content_hash AND i.storage_key=v.storage_key
    AND i.status='accepted' AND i.object_state='attached' AND i.size_bytes=(admission->>'sizeBytes')::numeric AND i.mime_type=admission->>'mimeType'
    AND (i.matter_type IS NULL OR (i.matter_type='collective_agreement' AND i.matter_id=agreement.id))
    AND (i.operation='create_document' OR (i.operation='append_version' AND i.target_document_id=d.id))
    AND encode(sha256(convert_to(v.storage_key,'UTF8')),'hex')=admission->>'storageKeyDigest'
    AND NOT EXISTS(SELECT FROM public.document_links other WHERE other.document_id=d.id
      AND (other.organization_id<>d.organization_id OR other.linked_entity_type<>'collective_agreement' OR other.linked_entity_id<>agreement.id));
   IF matched<>1 THEN RAISE EXCEPTION 'CASE_DECISION_DURABLE_AGREEMENT_ADMISSION_REQUIRED' USING ERRCODE='23514';END IF;
   actual_snapshot:=actual_snapshot||jsonb_build_object('admission',admission);
  END IF;
  IF encode(sha256(convert_to(public.ue_case_decision_compact_json_v1(actual_snapshot),'UTF8')),'hex') IS DISTINCT FROM edition->>'snapshotDigest'
  THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_SNAPSHOT_CHANGED' USING ERRCODE='23514';END IF;
 END IF;

 policy:=rules.definition->'workflow'->(CASE WHEN NEW.record_kind IN('abandonment','beyond_control_exception','abandonment_review') THEN 'disposition' ELSE 'adjudication' END);
 IF jsonb_typeof(policy) IS DISTINCT FROM 'object' OR NEW.payload->>'sourceClause' IS DISTINCT FROM policy->>(CASE
  WHEN NEW.record_kind='beyond_control_exception' THEN 'beyondControlClause'
  WHEN NEW.record_kind IN('abandonment','abandonment_review') THEN 'abandonmentClause' ELSE 'sourceClause' END)
 THEN RAISE EXCEPTION 'CASE_DECISION_EXACT_POLICY_REQUIRED' USING ERRCODE='23514';END IF;
 IF NEW.record_kind IN('abandonment','beyond_control_exception','abandonment_review') THEN
  IF jsonb_typeof(policy->'reviewIndependent') IS DISTINCT FROM 'boolean' OR jsonb_typeof(policy->'reviewAuthority') IS DISTINCT FROM 'object'
   OR jsonb_typeof(policy->'escalationClockKeys') IS DISTINCT FROM 'array'
   THEN RAISE EXCEPTION 'CASE_DECISION_EXPLICIT_REVIEW_POLICY_REQUIRED' USING ERRCODE='23514';END IF;
 ELSE
  IF jsonb_typeof(policy->'determinationAuthority') IS DISTINCT FROM 'object' OR jsonb_typeof(policy->'eligibleCategories') IS DISTINCT FROM 'array'
   OR (jsonb_typeof(policy->'parentApproval') IN('object','null')) IS NOT TRUE
   OR (jsonb_typeof(policy->'representationAuthority') IN('object','null')) IS NOT TRUE
   OR jsonb_typeof(policy->'referralClockKey') IS DISTINCT FROM 'string'
   THEN RAISE EXCEPTION 'CASE_DECISION_EXPLICIT_ADJUDICATION_POLICY_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.parent_record_id IS NOT NULL THEN
  SELECT * INTO parent FROM public.grievance_representation_records WHERE id=NEW.parent_record_id
   AND organization_id=NEW.organization_id AND grievance_id=NEW.grievance_id AND case_kind='grievance' AND claim_id IS NULL;
  IF NOT FOUND OR parent.decision_sequence IS NULL OR parent.decision_sequence<1 OR ((NEW.record_kind='adjudication_approval' OR (NEW.record_kind='abandonment_review' AND policy->'reviewIndependent'='true'::jsonb)) AND parent.recorded_by=actor) OR parent.payload->'procedureBindingId' IS DISTINCT FROM NEW.payload->'procedureBindingId'
   OR parent.payload->'ruleSetId' IS DISTINCT FROM NEW.payload->'ruleSetId' OR parent.payload->'ruleSetVersion' IS DISTINCT FROM NEW.payload->'ruleSetVersion'
   OR parent.payload->'ruleSourceId' IS DISTINCT FROM NEW.payload->'ruleSourceId'
   OR (NEW.record_kind='abandonment_review' AND parent.record_kind<>'abandonment')
   OR (NEW.record_kind IN('adjudication_approval','adjudication_representation') AND (parent.record_kind<>'adjudicability_finding' OR parent.payload->>'decision'<>'eligible'))
  THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_INDEPENDENT_PARENT_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.record_kind='abandonment' AND NEW.payload->>'basis'='missed_escalation_finding' THEN
  IF NOT EXISTS(SELECT FROM public.grievance_deadlines d JOIN public.grievances deadline_parent ON deadline_parent.id=d.grievance_id WHERE d.id::text=NEW.payload->>'missedDeadlineId'
   AND deadline_parent.organization_id=NEW.organization_id AND d.grievance_id=NEW.grievance_id AND d.superseded_at IS NULL
   AND d.status NOT IN('completed','met','waived','cancelled','superseded') AND d.due_date<clock_timestamp()
   AND d.calculation_provenance->'caseSource'->'bindingId'=NEW.payload->'procedureBindingId'
   AND d.calculation_provenance->'ruleSet'->'id'=NEW.payload->'ruleSetId'
   AND d.calculation_provenance->'ruleSet'->'version'=NEW.payload->'ruleSetVersion'
   AND EXISTS(SELECT FROM jsonb_array_elements_text(policy->'escalationClockKeys') key WHERE d.deadline_type='procedural:'||key))
  THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_MISSED_ESCALATION_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.record_kind='beyond_control_exception' AND NEW.payload->>'affectedDeadlineId' IS NOT NULL AND NOT EXISTS(
  SELECT FROM public.grievance_deadlines d JOIN public.grievances deadline_parent ON deadline_parent.id=d.grievance_id WHERE d.id::text=NEW.payload->>'affectedDeadlineId'
   AND deadline_parent.organization_id=NEW.organization_id AND d.grievance_id=NEW.grievance_id AND d.superseded_at IS NULL
   AND d.calculation_provenance->'caseSource'->'bindingId'=NEW.payload->'procedureBindingId'
   AND d.calculation_provenance->'ruleSet'->'id'=NEW.payload->'ruleSetId'
   AND d.calculation_provenance->'ruleSet'->'version'=NEW.payload->'ruleSetVersion')
 THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_AFFECTED_DEADLINE_REQUIRED' USING ERRCODE='23514';END IF;
 IF NEW.record_kind='abandonment_review' THEN
  IF NEW.payload->>'beyondControlRecordId' IS NOT NULL THEN
   SELECT * INTO beyond FROM public.grievance_representation_records b WHERE b.organization_id=NEW.organization_id
    AND b.grievance_id=NEW.grievance_id AND b.id::text=NEW.payload->>'beyondControlRecordId' AND b.record_kind='beyond_control_exception'
    AND b.payload->'procedureBindingId'=NEW.payload->'procedureBindingId' AND b.payload->'ruleSetId'=NEW.payload->'ruleSetId'
    AND b.payload->'ruleSetVersion'=NEW.payload->'ruleSetVersion' AND b.payload->'ruleSourceId'=NEW.payload->'ruleSourceId' AND b.decision_sequence>0;
   IF NOT FOUND OR (beyond.payload->>'affectedDeadlineId' IS NOT NULL AND beyond.payload->'affectedDeadlineId' IS DISTINCT FROM parent.payload->'missedDeadlineId')
   THEN RAISE EXCEPTION 'CASE_DECISION_EXACT_BEYOND_CONTROL_FINDING_REQUIRED' USING ERRCODE='23514';END IF;
  ELSIF NEW.payload->>'outcome'<>'confirm_abandonment' THEN
   RAISE EXCEPTION 'CASE_DECISION_BEYOND_CONTROL_REVIEW_REQUIRED' USING ERRCODE='23514';
  END IF;
 END IF;
 IF NEW.record_kind='adjudicability_finding' AND (NEW.payload->'matterCategory' IS DISTINCT FROM to_jsonb(binding.matter_category)
   OR (NEW.payload->>'decision'='eligible' AND NOT((policy->'eligibleCategories') ? binding.matter_category)))
 THEN RAISE EXCEPTION 'CASE_DECISION_ADJUDICABLE_CATEGORY_REQUIRED' USING ERRCODE='23514';END IF;
 requirement:=CASE NEW.record_kind WHEN 'abandonment_review' THEN policy->'reviewAuthority'
  WHEN 'adjudicability_finding' THEN policy->'determinationAuthority' WHEN 'adjudication_approval' THEN policy->'parentApproval'
  WHEN 'adjudication_representation' THEN policy->'representationAuthority' ELSE NULL END;
 IF NEW.record_kind IN('abandonment_review','adjudicability_finding','adjudication_approval','adjudication_representation') THEN
  IF jsonb_typeof(requirement) IS DISTINCT FROM 'object' OR (NEW.record_kind='adjudication_approval'
   AND (NEW.payload->>'parentPartyRef' IS DISTINCT FROM requirement->>'partyRef' OR requirement->>'recordingMode' IS DISTINCT FROM 'approved_delegated_signatory' OR NEW.payload->>'parentRecordingMode' IS DISTINCT FROM requirement->>'recordingMode'))
  THEN RAISE EXCEPTION 'CASE_DECISION_ADOPTED_INSTITUTIONAL_REQUIREMENT_REQUIRED' USING ERRCODE='42501';END IF;
  SELECT m.* INTO mandate FROM public.ue_authority_mandates m JOIN public.ue_authority_issuance_rules r
   ON r.organization_id=m.organization_id AND r.id=m.issuance_rule_id
  WHERE m.organization_id=NEW.organization_id AND m.id::text=NEW.payload->>'mandateId' AND m.principal_user_id=actor
   AND m.kind='executive_office' AND m.status='active' AND m.revoked_at IS NULL AND m.revoked_by IS NULL
   AND m.source_instrument=requirement->>'sourceInstrument' AND (requirement->>'power')=ANY(m.powers)
   AND r.source_instrument<>'' AND r.source_instrument<>'PENDING_INSTITUTIONAL_SOURCE'
   AND isfinite(r.created_at) AND isfinite(r.activated_at) AND r.activated_at<=NEW.recorded_at
   AND isfinite(m.created_at) AND m.created_at<=NEW.recorded_at
   AND (r.max_term_days IS NULL OR (r.max_term_days>0 AND m.expires_at-m.effective_at<=make_interval(days=>r.max_term_days)))
   AND m.scope=jsonb_build_object('resourceIds',jsonb_build_array(NEW.grievance_id::text))
   AND m.granted_by<>actor AND m.requires_acceptance AND isfinite(m.effective_at) AND isfinite(m.expires_at)
   AND m.effective_at<=clock_timestamp() AND m.expires_at>clock_timestamp() AND m.expires_at>m.effective_at
   AND r.domain='executive_office' AND r.operation='issue' AND r.status='active' AND r.requires_acceptance
   AND m.powers<@r.allowed_powers AND (requirement->>'power')=ANY(r.allowed_powers)
   AND cardinality(r.approved_by)>=2 AND cardinality(r.approved_by)=(SELECT count(DISTINCT approver) FROM unnest(r.approved_by) approver)
   AND NOT(r.drafted_by=ANY(r.approved_by))
   AND EXISTS(SELECT FROM public.ue_authority_approval_requests request WHERE request.organization_id=r.organization_id
    AND request.subject_type='rule_adoption' AND request.subject_id=r.id AND request.status='satisfied'
    AND request.required_approvals>=2 AND request.decided_at<=r.activated_at
    AND (SELECT array_agg(DISTINCT d.authority_line_user_id::text ORDER BY d.authority_line_user_id::text) FROM public.ue_authority_approval_decisions d
      WHERE d.organization_id=request.organization_id AND d.approval_request_id=request.id AND d.decision='approved'
       AND d.approver_user_id=d.authority_line_user_id AND d.delegation_id IS NULL AND d.approver_user_id<>r.drafted_by)
      IS NOT DISTINCT FROM (SELECT array_agg(approved::text ORDER BY approved::text) FROM unnest(r.approved_by) approved))
   AND (r.required_independent_approvals=0 OR EXISTS(SELECT FROM public.ue_authority_approval_requests request
    WHERE request.organization_id=m.organization_id AND request.id=m.approval_request_id AND request.subject_type='issuance:executive_office'
    AND request.subject_id=m.id AND request.proposed_by=m.granted_by AND request.subject_author_id=m.principal_user_id
    AND request.status='satisfied' AND request.required_approvals>=r.required_independent_approvals
    AND (SELECT count(DISTINCT d.authority_line_user_id) FROM public.ue_authority_approval_decisions d
     WHERE d.organization_id=request.organization_id AND d.approval_request_id=request.id AND d.decision='approved'
      AND d.approver_user_id=d.authority_line_user_id AND d.delegation_id IS NULL AND d.approver_user_id<>m.principal_user_id AND d.approver_user_id<>m.granted_by)>=request.required_approvals))
   AND EXISTS(SELECT FROM public.ue_authority_acceptances a WHERE a.organization_id=m.organization_id
    AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=actor
    AND isfinite(a.accepted_at) AND a.accepted_at<=clock_timestamp());
  SELECT count(*) INTO matched FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) member
   WHERE member.user_id=actor AND member.organization_id=NEW.organization_id AND member.member_active AND member.user_active AND member.lifecycle_state='active';
  IF mandate.id IS NULL OR matched<>1 OR EXISTS(SELECT FROM public.ue_authority_recusals
    WHERE organization_id=NEW.organization_id AND principal_user_id=actor AND resource_type='case' AND resource_id=NEW.grievance_id AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= clock_timestamp()
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE))
   OR EXISTS(SELECT FROM public.case_respondents respondent JOIN public.case_authority_scopes scoped
    ON scoped.organization_id=respondent.organization_id AND scoped.id=respondent.scope_id
    WHERE scoped.organization_id=NEW.organization_id AND scoped.case_id=NEW.grievance_id AND respondent.respondent_user_id=actor AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= clock_timestamp() AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE))
  THEN RAISE EXCEPTION 'CASE_DECISION_ACCEPTED_SCOPED_MANDATE_REQUIRED' USING ERRCODE='42501';END IF;
 END IF;
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id
 AND a.resource_type='grievances' AND a.resource_id::text=NEW.grievance_id::text AND a.user_id=NEW.recorded_by
 AND a.action='grievance_representation.'||NEW.record_kind AND a.details->>'recordId'=NEW.id::text
 AND a.details->'decision'=NEW.payload AND a.details->>'decisionSequence'=NEW.decision_sequence::text AND coalesce(a.details->>'outcome','success')='success'
 AND public.ue_case_domain_row_current(a.xmin))
 THEN RAISE EXCEPTION 'CASE_DECISION_MANDATORY_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 RETURN NEW;
END;
$case_decision$;
REVOKE ALL ON FUNCTION public.ue_case_decision_audit_guard_v1() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE FUNCTION public.ue_case_decision_command_audit_guard_v1() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $case_decision$#variable_conflict use_variable
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),''); row_org uuid:=NEW.organization_id;
 case_id uuid; prior_status text; target_status text:=to_jsonb(NEW)->>'status'; action text; review_id text; disposition_basis text;
 binding record; rules record; finding record; review record; decision_row record; deadline record; mandate record;
 edition jsonb; admission jsonb; actual_snapshot jsonb; agreement record; grievance record; organization record;
 zone text; candidate_zone text; province_key text; source_kind text;
 policy jsonb; requirement jsonb; required_kind text; decision_person text; matched integer; candidate_count integer; candidate_id text; person text;
 referral boolean:=false; fresh_referral boolean:=false;
BEGIN
 IF TG_TABLE_NAME='arbitrations' THEN
  case_id:=(to_jsonb(NEW)->>'grievance_id')::uuid;
  IF TG_OP='UPDATE' AND (to_jsonb(NEW)->'grievance_id' IS DISTINCT FROM to_jsonb(OLD)->'grievance_id'
    OR NEW.organization_id IS DISTINCT FROM OLD.organization_id)
   THEN RAISE EXCEPTION 'CASE_DECISION_ARBITRATION_PARENT_IMMUTABLE' USING ERRCODE='23514';END IF;
  referral:=target_status NOT IN('settled','withdrawn');
  fresh_referral:=TG_OP='INSERT' OR (TG_OP='UPDATE' AND to_jsonb(OLD)->>'status' IN('settled','withdrawn') AND referral);
 ELSE
  case_id:=NEW.id;
  IF TG_OP<>'UPDATE' OR to_jsonb(NEW)->'status' IS NOT DISTINCT FROM to_jsonb(OLD)->'status' THEN RETURN NULL;END IF;
  prior_status:=to_jsonb(OLD)->>'status';
  action:=CASE WHEN prior_status IN('settled','withdrawn','denied','closed','closed_no_case') AND target_status NOT IN('settled','withdrawn','denied','closed','closed_no_case') THEN 'reopen'
   WHEN target_status IN('settled','withdrawn','denied','closed','closed_no_case') THEN 'close'
   WHEN target_status='escalated' THEN 'escalate' ELSE NULL END;
  referral:=target_status='arbitration';fresh_referral:=referral;
  IF NOT referral AND action IS NULL THEN RETURN NULL;END IF;
 END IF;
 IF actor IS NULL OR row_org::text IS DISTINCT FROM nullif(current_setting('app.current_org_id',true),'')
  OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE
 THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_REAL_SESSION_REQUIRED' USING ERRCODE='42501';END IF;
 FOR person IN SELECT DISTINCT principal FROM (SELECT actor principal UNION SELECT recorded_by FROM public.grievance_representation_records
   WHERE organization_id=row_org AND grievance_id=case_id) people ORDER BY principal LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0));
 END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||case_id::text,0));
 IF public.ue_case_domain_authorized(row_org,case_id,'case:transition') IS NOT TRUE
  OR (action IN('close','reopen') AND public.ue_case_domain_authorized(row_org,case_id,'case:close') IS NOT TRUE)
 THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_CASE_AUTHORITY_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_TABLE_NAME='arbitrations' AND NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=row_org
   AND a.resource_type='arbitrations' AND a.resource_id::text=NEW.id::text AND a.user_id=actor
   AND a.action=CASE WHEN TG_OP='INSERT' THEN 'crud.arbitrations.create' ELSE 'crud.arbitrations.update' END
   AND coalesce(a.details->>'outcome','success')='success' AND public.ue_case_domain_row_current(a.xmin))
 THEN RAISE EXCEPTION 'CASE_DECISION_ARBITRATION_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 IF TG_TABLE_NAME='arbitrations' AND NOT referral THEN RETURN NULL;END IF;
 IF TG_TABLE_NAME='grievances' THEN
  SELECT a.details->>'dispositionReviewId',a.details->>'dispositionBasis' INTO review_id,disposition_basis FROM public.audit_logs a
   WHERE a.organization_id=row_org AND a.resource_type='grievances' AND a.resource_id::text=case_id::text AND a.user_id=actor
    AND a.action='grievance.status_change' AND a.details->'previousState'->>'status'=prior_status AND a.details->'newState'->>'status'=target_status
    AND coalesce(a.details->>'outcome','success')='success' AND public.ue_case_domain_row_current(a.xmin)
   ORDER BY a.created_at DESC,a.id DESC LIMIT 1;
  IF NOT FOUND OR disposition_basis IS NULL OR disposition_basis NOT IN('ordinary','documentary_abandonment','beyond_control_recovery')
   THEN RAISE EXCEPTION 'CASE_DECISION_EXPLICIT_ADMINISTRATIVE_OR_DOCUMENTARY_BASIS_REQUIRED' USING ERRCODE='23514';END IF;
  IF disposition_basis='ordinary' AND NOT referral THEN RETURN NULL;END IF;
  IF (referral AND disposition_basis<>'ordinary') OR (disposition_basis='documentary_abandonment' AND action<>'close')
    OR (disposition_basis='beyond_control_recovery' AND action NOT IN('reopen','escalate'))
   THEN RAISE EXCEPTION 'CASE_DECISION_DOCUMENTARY_ACTION_MISMATCH' USING ERRCODE='23514';END IF;
 END IF;
 SELECT * INTO binding FROM public.grievance_procedure_bindings WHERE organization_id=row_org AND grievance_id=case_id
  AND case_kind='grievance' AND claim_id IS NULL AND superseded_at IS NULL;
 IF NOT FOUND THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_CURRENT_BINDING_REQUIRED' USING ERRCODE='23514';END IF;
 -- selectRuleSet refuses a missing dimension on ANY otherwise-applicable effective draft/reviewed/adopted candidate,
 -- including when another wildcard candidate matches. A known mismatch in a different dimension excludes that candidate.
 IF EXISTS(SELECT FROM public.procedural_rule_sets r JOIN public.procedural_rule_sources source
   ON source.organization_id=r.organization_id AND source.id=r.source_id
  WHERE r.organization_id=row_org AND r.status IN('draft','reviewed','adopted')
   AND r.regime=binding.regime AND r.procedure_route=binding.procedure_route
   AND r.applicability->>'regime'=binding.regime AND r.applicability->>'procedureRoute'=binding.procedure_route
   AND r.effective_from<=binding.reference_day AND (r.effective_to IS NULL OR r.effective_to>binding.reference_day)
   AND (r.applicability->'employerIds'='"*"'::jsonb OR nullif(binding.employer_ref,'') IS NULL OR (r.applicability->'employerIds') ? binding.employer_ref)
   AND (r.applicability->'bargainingGroups'='"*"'::jsonb OR nullif(binding.bargaining_group,'') IS NULL OR (r.applicability->'bargainingGroups') ? binding.bargaining_group)
   AND (r.applicability->'classifications'='"*"'::jsonb OR nullif(binding.classification,'') IS NULL OR (r.applicability->'classifications') ? binding.classification)
   AND ((r.applicability->'employerIds'<>'"*"'::jsonb AND nullif(binding.employer_ref,'') IS NULL)
    OR (r.applicability->'bargainingGroups'<>'"*"'::jsonb AND nullif(binding.bargaining_group,'') IS NULL)
    OR (r.applicability->'classifications'<>'"*"'::jsonb AND nullif(binding.classification,'') IS NULL)))
 THEN RAISE EXCEPTION 'CASE_DECISION_SELECTION_MISSING_MATTER_FACT' USING ERRCODE='23514';END IF;
 SELECT count(*),min(r.id::text) INTO candidate_count,candidate_id FROM public.procedural_rule_sets r JOIN public.procedural_rule_sources s
  ON s.organization_id=r.organization_id AND s.id=r.source_id
 WHERE r.organization_id=row_org AND r.status='adopted' AND r.regime=binding.regime AND r.procedure_route=binding.procedure_route
  AND r.applicability->>'regime'=binding.regime AND r.applicability->>'procedureRoute'=binding.procedure_route
  AND r.effective_from<=binding.reference_day AND (r.effective_to IS NULL OR r.effective_to>binding.reference_day)
  AND s.effective_from<=binding.reference_day AND (s.effective_to IS NULL OR s.effective_to>binding.reference_day)
  AND (r.applicability->'employerIds'='"*"'::jsonb OR (r.applicability->'employerIds') ? binding.employer_ref)
  AND (r.applicability->'bargainingGroups'='"*"'::jsonb OR (r.applicability->'bargainingGroups') ? binding.bargaining_group)
  AND (r.applicability->'classifications'='"*"'::jsonb OR (r.applicability->'classifications') ? binding.classification)
;
 -- The selected current finding must retain the exact adopted source version and current binding.
 SELECT * INTO finding FROM public.grievance_representation_records WHERE organization_id=row_org AND grievance_id=case_id
  AND record_kind=CASE WHEN referral THEN 'adjudicability_finding' ELSE 'abandonment' END
  AND payload->>'procedureBindingId'=binding.id::text AND decision_sequence>0 ORDER BY decision_sequence DESC NULLS LAST,recorded_at DESC,id DESC LIMIT 1;
 IF NOT FOUND THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_CURRENT_FINDING_REQUIRED' USING ERRCODE='23514';END IF;
 SELECT * INTO rules FROM public.procedural_rule_sets WHERE organization_id=row_org AND id::text=finding.payload->>'ruleSetId'
  AND version::text=finding.payload->>'ruleSetVersion' AND source_id::text=finding.payload->>'ruleSourceId'
  AND status='adopted' AND regime=binding.regime AND procedure_route=binding.procedure_route
  AND effective_from<=binding.reference_day AND (effective_to IS NULL OR effective_to>binding.reference_day);
 IF NOT FOUND OR candidate_count<>1 OR rules.id::text IS DISTINCT FROM candidate_id THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_ADOPTED_SOURCE_REQUIRED' USING ERRCODE='23514';END IF;
  -- Same formal parent, agreement snapshot, source admission and reference-day checks as assertCaseAgreementEditionIn.
 SELECT * INTO grievance FROM public.grievances WHERE id=case_id AND organization_id=row_org;
 SELECT source.source_kind INTO source_kind FROM public.procedural_rule_sources source WHERE id=rules.source_id AND organization_id=row_org;
 edition:=rules.definition->'agreementEdition';
 IF source_kind='collective_agreement' AND (jsonb_typeof(edition) IS DISTINCT FROM 'object' OR jsonb_typeof(edition->'admission') IS DISTINCT FROM 'object')
 THEN RAISE EXCEPTION 'CASE_DECISION_ADMITTED_AGREEMENT_EDITION_REQUIRED' USING ERRCODE='23514';END IF;
 IF edition IS NOT NULL AND edition<>'null'::jsonb THEN
  IF grievance.id IS NULL OR grievance.cba_id::text IS DISTINCT FROM edition->>'agreementId'
   OR (grievance.employer_id IS NOT NULL AND grievance.employer_id::text IS DISTINCT FROM binding.employer_ref)
   OR (grievance.employer_id IS NULL AND edition->>'employerRef' IS NOT NULL AND edition->>'employerRef' IS DISTINCT FROM binding.employer_ref)
   OR binding.reference_day IS NULL OR binding.reference_day::text<edition->>'effectiveFromDay' OR binding.reference_day::text>edition->>'expiryDay'
  THEN RAISE EXCEPTION 'CASE_DECISION_ACTUAL_CASE_AGREEMENT_APPLICABILITY_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT * INTO agreement FROM public.collective_agreements WHERE id::text=edition->>'agreementId' AND organization_id=row_org;
  IF NOT FOUND OR (jsonb_typeof(edition->'version') IS DISTINCT FROM 'number' OR agreement.version IS DISTINCT FROM (edition->>'version')::numeric) OR agreement.document_hash IS DISTINCT FROM edition->>'documentHash'
   OR agreement.document_hash !~ '^[a-f0-9]{64}$' OR isfinite(agreement.effective_date) IS NOT TRUE OR isfinite(agreement.expiry_date) IS NOT TRUE
   OR agreement.expiry_date<=agreement.effective_date
  THEN RAISE EXCEPTION 'CASE_DECISION_CURRENT_AGREEMENT_EDITION_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT settings,province_territory,address INTO organization FROM public.organizations WHERE id=row_org;
  zone:=NULL;candidate_zone:=organization.settings->>'timezone';
  IF jsonb_typeof(organization.settings->'timezone')='string' AND EXISTS(SELECT FROM pg_timezone_names WHERE lower(name)=lower(candidate_zone)) THEN zone:=btrim(candidate_zone);END IF;
  IF zone IS NULL THEN
   province_key:=btrim(regexp_replace(upper(regexp_replace(normalize(coalesce(organization.province_territory,''),NFD),'[̀-ͯ]','','g')),'[^A-Z]+',' ','g'));
   zone:=coalesce('{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>province_key,'{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>('{"ONTARIO":"ON","QUEBEC":"QC","BRITISH COLUMBIA":"BC","COLOMBIE BRITANNIQUE":"BC","ALBERTA":"AB","MANITOBA":"MB","SASKATCHEWAN":"SK","NOVA SCOTIA":"NS","NOUVELLE ECOSSE":"NS","NEW BRUNSWICK":"NB","NOUVEAU BRUNSWICK":"NB","PRINCE EDWARD ISLAND":"PE","PEI":"PE","ILE DU PRINCE EDOUARD":"PE","NEWFOUNDLAND AND LABRADOR":"NL","NEWFOUNDLAND":"NL","TERRE NEUVE ET LABRADOR":"NL","YUKON":"YT","NORTHWEST TERRITORIES":"NT","TERRITOIRES DU NORD OUEST":"NT","NUNAVUT":"NU"}'::jsonb->>province_key));
  END IF;
  IF zone IS NULL THEN
   province_key:=btrim(regexp_replace(upper(regexp_replace(normalize(coalesce(organization.address->>'province',''),NFD),'[̀-ͯ]','','g')),'[^A-Z]+',' ','g'));
   zone:=coalesce('{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>province_key,'{"ON":"America/Toronto","QC":"America/Toronto","BC":"America/Vancouver","AB":"America/Edmonton","MB":"America/Winnipeg","SK":"America/Regina","NS":"America/Halifax","NB":"America/Halifax","PE":"America/Halifax","NL":"America/St_Johns","YT":"America/Whitehorse","NT":"America/Yellowknife","NU":"America/Iqaluit"}'::jsonb->>('{"ONTARIO":"ON","QUEBEC":"QC","BRITISH COLUMBIA":"BC","COLOMBIE BRITANNIQUE":"BC","ALBERTA":"AB","MANITOBA":"MB","SASKATCHEWAN":"SK","NOVA SCOTIA":"NS","NOUVELLE ECOSSE":"NS","NEW BRUNSWICK":"NB","NOUVEAU BRUNSWICK":"NB","PRINCE EDWARD ISLAND":"PE","PEI":"PE","ILE DU PRINCE EDOUARD":"PE","NEWFOUNDLAND AND LABRADOR":"NL","NEWFOUNDLAND":"NL","TERRE NEUVE ET LABRADOR":"NL","YUKON":"YT","NORTHWEST TERRITORIES":"NT","TERRITOIRES DU NORD OUEST":"NT","NUNAVUT":"NU"}'::jsonb->>province_key));
  END IF;
  zone:=coalesce(zone,'America/Toronto');
  actual_snapshot:=jsonb_build_object('agreementId',agreement.id::text,'version',agreement.version,'documentHash',agreement.document_hash,
   'number',agreement.cba_number,'title',agreement.title,'jurisdiction',agreement.jurisdiction,'language',agreement.language,
   'employerRef',agreement.employer_id,'effectiveAt',to_char(agreement.effective_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'expiryAt',to_char(agreement.expiry_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
   'effectiveFromDay',to_char(agreement.effective_date AT TIME ZONE zone,'YYYY-MM-DD'),
   'expiryDay',to_char(agreement.expiry_date AT TIME ZONE zone,'YYYY-MM-DD'),'timeZone',zone,
   'rawTextDigest',CASE WHEN agreement.raw_text IS NULL THEN NULL ELSE encode(sha256(convert_to(agreement.raw_text,'UTF8')),'hex') END);
  admission:=agreement.structured_data->'proceduralSource';
  IF admission IS NOT NULL AND admission<>'null'::jsonb THEN
   IF jsonb_typeof(admission) IS DISTINCT FROM 'object'
    OR admission-ARRAY['documentId','versionId','versionNo','intakeId','contentHash','storageKeyDigest','sizeBytes','mimeType','scan','attachedBy','attachedAt']<>'{}'::jsonb
    OR (admission->>'documentId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR (admission->>'versionId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR (admission->>'intakeId' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') IS NOT TRUE
    OR jsonb_typeof(admission->'versionNo') IS DISTINCT FROM 'number' OR ((admission->>'versionNo')::numeric>0 AND (admission->>'versionNo')::numeric=trunc((admission->>'versionNo')::numeric)) IS NOT TRUE
    OR jsonb_typeof(admission->'sizeBytes') IS DISTINCT FROM 'number' OR ((admission->>'sizeBytes')::numeric>0 AND (admission->>'sizeBytes')::numeric=trunc((admission->>'sizeBytes')::numeric)) IS NOT TRUE
    OR admission->>'contentHash' IS DISTINCT FROM agreement.document_hash OR (admission->>'storageKeyDigest' ~ '^[a-f0-9]{64}$') IS NOT TRUE
    OR jsonb_typeof(admission->'mimeType') IS DISTINCT FROM 'string' OR length(admission->>'mimeType')<1
    OR jsonb_typeof(admission->'attachedBy') IS DISTINCT FROM 'string' OR length(admission->>'attachedBy')<1
    OR jsonb_typeof(admission->'attachedAt') IS DISTINCT FROM 'string'
    OR (admission->>'attachedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$') IS NOT TRUE
    OR jsonb_typeof(admission->'scan') IS DISTINCT FROM 'object'
    OR (admission->'scan')-ARRAY['status','engine','scannedAt']<>'{}'::jsonb
    OR admission->'scan'->>'status' IS DISTINCT FROM 'clean' OR admission->'scan'->>'engine' IS DISTINCT FROM 'clamav'
    OR (admission->'scan'->>'scannedAt' ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$') IS NOT TRUE
   THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_ADMISSION_SHAPE_REQUIRED' USING ERRCODE='23514';END IF;
   IF isfinite((admission->>'attachedAt')::timestamptz) IS NOT TRUE OR isfinite((admission->'scan'->>'scannedAt')::timestamptz) IS NOT TRUE
   THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_ADMISSION_TIME_REQUIRED' USING ERRCODE='23514';END IF;
   SELECT count(*) INTO matched FROM public.documents d
    JOIN public.document_versions v ON v.document_id=d.id AND v.organization_id=d.organization_id
    JOIN public.document_intakes i ON i.accepted_document_id=d.id AND i.accepted_version_id=v.id AND i.organization_id=d.organization_id
    JOIN public.document_links l ON l.document_id=d.id AND l.organization_id=d.organization_id AND l.linked_entity_type='collective_agreement' AND l.linked_entity_id=agreement.id
   WHERE d.id=(admission->>'documentId')::uuid AND v.id=(admission->>'versionId')::uuid AND i.id=(admission->>'intakeId')::uuid AND d.organization_id=row_org
    AND d.status='active' AND d.privacy_label='public_internal' AND d.deleted_at IS NULL
    AND v.version_no=(admission->>'versionNo')::numeric AND v.content_hash=admission->>'contentHash' AND i.content_hash=v.content_hash AND i.storage_key=v.storage_key
    AND i.status='accepted' AND i.object_state='attached' AND i.size_bytes=(admission->>'sizeBytes')::numeric AND i.mime_type=admission->>'mimeType'
    AND (i.matter_type IS NULL OR (i.matter_type='collective_agreement' AND i.matter_id=agreement.id))
    AND (i.operation='create_document' OR (i.operation='append_version' AND i.target_document_id=d.id))
    AND encode(sha256(convert_to(v.storage_key,'UTF8')),'hex')=admission->>'storageKeyDigest'
    AND NOT EXISTS(SELECT FROM public.document_links other WHERE other.document_id=d.id
      AND (other.organization_id<>d.organization_id OR other.linked_entity_type<>'collective_agreement' OR other.linked_entity_id<>agreement.id));
   IF matched<>1 THEN RAISE EXCEPTION 'CASE_DECISION_DURABLE_AGREEMENT_ADMISSION_REQUIRED' USING ERRCODE='23514';END IF;
   actual_snapshot:=actual_snapshot||jsonb_build_object('admission',admission);
  END IF;
  IF encode(sha256(convert_to(public.ue_case_decision_compact_json_v1(actual_snapshot),'UTF8')),'hex') IS DISTINCT FROM edition->>'snapshotDigest'
  THEN RAISE EXCEPTION 'CASE_DECISION_AGREEMENT_SNAPSHOT_CHANGED' USING ERRCODE='23514';END IF;
 END IF;

 IF NOT referral THEN
  SELECT a.details->>'dispositionReviewId' INTO review_id FROM public.audit_logs a WHERE a.organization_id=row_org
   AND a.resource_type='grievances' AND a.resource_id::text=case_id::text AND a.user_id=actor AND a.action='grievance.status_change'
   AND a.details->'previousState'->>'status'=prior_status AND a.details->'newState'->>'status'=target_status
   AND coalesce(a.details->>'outcome','success')='success' AND public.ue_case_domain_row_current(a.xmin)
   ORDER BY a.created_at DESC,a.id DESC LIMIT 1;
  SELECT * INTO review FROM public.grievance_representation_records WHERE organization_id=row_org AND grievance_id=case_id
   AND record_kind='abandonment_review' AND parent_record_id=finding.id AND decision_sequence>0 ORDER BY decision_sequence DESC NULLS LAST,recorded_at DESC,id DESC LIMIT 1;
  IF NOT FOUND OR review.id::text IS DISTINCT FROM review_id
   OR review.payload->>'outcome' IS DISTINCT FROM (CASE action WHEN 'close' THEN 'confirm_abandonment' WHEN 'reopen' THEN 'reopen' ELSE 'resume_escalation' END)
   OR review.payload->'procedureBindingId' IS DISTINCT FROM finding.payload->'procedureBindingId'
   OR review.payload->'ruleSetId' IS DISTINCT FROM finding.payload->'ruleSetId'
   OR review.payload->'ruleSetVersion' IS DISTINCT FROM finding.payload->'ruleSetVersion'
   OR review.payload->'ruleSourceId' IS DISTINCT FROM finding.payload->'ruleSourceId'
  THEN RAISE EXCEPTION 'CASE_DECISION_EXACT_REVIEW_OUTCOME_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT * INTO deadline FROM public.grievance_representation_records b WHERE b.organization_id=row_org AND b.grievance_id=case_id
   AND b.record_kind='beyond_control_exception' AND b.decision_sequence>0 AND b.payload->'procedureBindingId'=finding.payload->'procedureBindingId'
   AND b.payload->'ruleSetId'=finding.payload->'ruleSetId' AND b.payload->'ruleSetVersion'=finding.payload->'ruleSetVersion'
   AND (b.payload->'affectedDeadlineId'='null'::jsonb OR b.payload->'affectedDeadlineId'=finding.payload->'missedDeadlineId')
   ORDER BY decision_sequence DESC NULLS LAST,recorded_at DESC,id DESC LIMIT 1;
  IF (action<>'close' AND deadline.id IS NULL) OR (deadline.id IS NOT NULL AND review.payload->>'beyondControlRecordId' IS DISTINCT FROM deadline.id::text)
  THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_BEYOND_CONTROL_REVIEW_REQUIRED' USING ERRCODE='23514';END IF;
  policy:=rules.definition->'workflow'->'disposition';
 ELSE
  policy:=rules.definition->'workflow'->'adjudication';
  IF jsonb_typeof(policy) IS DISTINCT FROM 'object' OR finding.payload->>'decision'<>'eligible'
   OR finding.payload->'matterCategory' IS DISTINCT FROM to_jsonb(binding.matter_category)
   OR ((policy->'eligibleCategories') ? binding.matter_category) IS NOT TRUE
  THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_ELIGIBLE_ADJUDICATION_REQUIRED' USING ERRCODE='23514';END IF;
  IF fresh_referral THEN
   SELECT d.* INTO deadline FROM public.grievance_deadlines d JOIN public.grievances deadline_parent ON deadline_parent.id=d.grievance_id WHERE deadline_parent.organization_id=row_org AND d.grievance_id=case_id
    AND d.deadline_type='procedural:'||(policy->>'referralClockKey') AND d.superseded_at IS NULL
    AND d.status NOT IN('cancelled','waived','superseded') AND d.due_date>=clock_timestamp()
    AND d.calculation_provenance->'caseSource'->>'bindingId'=binding.id::text
    AND d.calculation_provenance->'ruleSet'->'id'=finding.payload->'ruleSetId'
    AND d.calculation_provenance->'ruleSet'->'version'=finding.payload->'ruleSetVersion'
    ORDER BY d.created_at DESC,d.id DESC LIMIT 1;
   IF NOT FOUND THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_CURRENT_REFERRAL_CLOCK_REQUIRED' USING ERRCODE='23514';END IF;
  END IF;
 END IF;
 FOR required_kind IN SELECT unnest(CASE WHEN referral THEN ARRAY['adjudicability_finding','adjudication_approval','adjudication_representation'] ELSE ARRAY['abandonment_review'] END) LOOP
  requirement:=CASE required_kind WHEN 'abandonment_review' THEN policy->'reviewAuthority'
   WHEN 'adjudicability_finding' THEN policy->'determinationAuthority' WHEN 'adjudication_approval' THEN policy->'parentApproval'
   WHEN 'adjudication_representation' THEN policy->'representationAuthority' END;
  IF requirement='null'::jsonb AND required_kind IN('adjudication_approval','adjudication_representation') THEN CONTINUE;END IF;
  IF jsonb_typeof(requirement) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_REQUIRED_AUTHORITY_CONFIGURATION' USING ERRCODE='42501';END IF;
  IF required_kind='abandonment_review' THEN decision_row:=review;
  ELSIF required_kind='adjudicability_finding' THEN decision_row:=finding;
  ELSE
   SELECT * INTO decision_row FROM public.grievance_representation_records WHERE organization_id=row_org AND grievance_id=case_id
    AND record_kind=required_kind AND parent_record_id=finding.id AND decision_sequence>0 AND payload->'procedureBindingId'=finding.payload->'procedureBindingId'
    AND payload->'ruleSetId'=finding.payload->'ruleSetId' AND payload->'ruleSetVersion'=finding.payload->'ruleSetVersion'
    AND payload->'ruleSourceId'=finding.payload->'ruleSourceId' AND (required_kind<>'adjudication_approval' OR recorded_by<>finding.recorded_by) ORDER BY decision_sequence DESC NULLS LAST,recorded_at DESC,id DESC LIMIT 1;
   IF NOT FOUND OR (required_kind='adjudication_approval' AND (decision_row.payload->>'parentPartyRef' IS DISTINCT FROM requirement->>'partyRef' OR requirement->>'recordingMode' IS DISTINCT FROM 'approved_delegated_signatory' OR decision_row.payload->>'parentRecordingMode' IS DISTINCT FROM requirement->>'recordingMode'))
   THEN RAISE EXCEPTION 'CASE_DECISION_COMMAND_REQUIRED_INDEPENDENT_DECISION' USING ERRCODE='42501';END IF;
  END IF;
  decision_person:=decision_row.recorded_by;
    SELECT m.* INTO mandate FROM public.ue_authority_mandates m JOIN public.ue_authority_issuance_rules r
   ON r.organization_id=m.organization_id AND r.id=m.issuance_rule_id
  WHERE m.organization_id=row_org AND m.id::text=decision_row.payload->>'mandateId' AND m.principal_user_id=decision_person
   AND m.kind='executive_office' AND m.status='active' AND m.revoked_at IS NULL AND m.revoked_by IS NULL
   AND m.source_instrument=requirement->>'sourceInstrument' AND (requirement->>'power')=ANY(m.powers)
   AND r.source_instrument<>'' AND r.source_instrument<>'PENDING_INSTITUTIONAL_SOURCE'
   AND isfinite(r.created_at) AND isfinite(r.activated_at) AND r.activated_at<=decision_row.recorded_at
   AND isfinite(m.created_at) AND m.created_at<=decision_row.recorded_at
   AND (r.max_term_days IS NULL OR (r.max_term_days>0 AND m.expires_at-m.effective_at<=make_interval(days=>r.max_term_days)))
   AND m.scope=jsonb_build_object('resourceIds',jsonb_build_array(case_id::text))
   AND m.granted_by<>decision_person AND m.requires_acceptance AND isfinite(m.effective_at) AND isfinite(m.expires_at)
   AND m.effective_at<=clock_timestamp() AND m.expires_at>clock_timestamp() AND m.expires_at>m.effective_at
   AND r.domain='executive_office' AND r.operation='issue' AND r.status='active' AND r.requires_acceptance
   AND m.powers<@r.allowed_powers AND (requirement->>'power')=ANY(r.allowed_powers)
   AND cardinality(r.approved_by)>=2 AND cardinality(r.approved_by)=(SELECT count(DISTINCT approver) FROM unnest(r.approved_by) approver)
   AND NOT(r.drafted_by=ANY(r.approved_by))
   AND EXISTS(SELECT FROM public.ue_authority_approval_requests request WHERE request.organization_id=r.organization_id
    AND request.subject_type='rule_adoption' AND request.subject_id=r.id AND request.status='satisfied'
    AND request.required_approvals>=2 AND request.decided_at<=r.activated_at
    AND (SELECT array_agg(DISTINCT d.authority_line_user_id::text ORDER BY d.authority_line_user_id::text) FROM public.ue_authority_approval_decisions d
      WHERE d.organization_id=request.organization_id AND d.approval_request_id=request.id AND d.decision='approved'
       AND d.approver_user_id=d.authority_line_user_id AND d.delegation_id IS NULL AND d.approver_user_id<>r.drafted_by)
      IS NOT DISTINCT FROM (SELECT array_agg(approved::text ORDER BY approved::text) FROM unnest(r.approved_by) approved))
   AND (r.required_independent_approvals=0 OR EXISTS(SELECT FROM public.ue_authority_approval_requests request
    WHERE request.organization_id=m.organization_id AND request.id=m.approval_request_id AND request.subject_type='issuance:executive_office'
    AND request.subject_id=m.id AND request.proposed_by=m.granted_by AND request.subject_author_id=m.principal_user_id
    AND request.status='satisfied' AND request.required_approvals>=r.required_independent_approvals
    AND (SELECT count(DISTINCT d.authority_line_user_id) FROM public.ue_authority_approval_decisions d
     WHERE d.organization_id=request.organization_id AND d.approval_request_id=request.id AND d.decision='approved'
      AND d.approver_user_id=d.authority_line_user_id AND d.delegation_id IS NULL AND d.approver_user_id<>m.principal_user_id AND d.approver_user_id<>m.granted_by)>=request.required_approvals))
   AND EXISTS(SELECT FROM public.ue_authority_acceptances a WHERE a.organization_id=m.organization_id
    AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=decision_person
    AND isfinite(a.accepted_at) AND a.accepted_at<=clock_timestamp());
  SELECT count(*) INTO matched FROM user_management.ue_authority_membership_rows(row_org,ARRAY[decision_person]) member
   WHERE member.user_id=decision_person AND member.organization_id=row_org AND member.member_active AND member.user_active AND member.lifecycle_state='active';
  IF mandate.id IS NULL OR matched<>1 OR EXISTS(SELECT FROM public.ue_authority_recusals
    WHERE organization_id=row_org AND principal_user_id=decision_person AND resource_type='case' AND resource_id=case_id AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= clock_timestamp()
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE))
   OR EXISTS(SELECT FROM public.case_respondents respondent JOIN public.case_authority_scopes scoped
    ON scoped.organization_id=respondent.organization_id AND scoped.id=respondent.scope_id
    WHERE scoped.organization_id=row_org AND scoped.case_id=case_id AND respondent.respondent_user_id=decision_person AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= clock_timestamp() AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE))
  THEN RAISE EXCEPTION 'CASE_DECISION_ACCEPTED_SCOPED_MANDATE_REQUIRED' USING ERRCODE='42501';END IF;

 END LOOP;
 RETURN NULL;
END;
$case_decision$;
REVOKE ALL ON FUNCTION public.ue_case_decision_command_audit_guard_v1() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER ue_case_decision_source_v1 BEFORE INSERT ON public.grievance_representation_records FOR EACH ROW EXECUTE FUNCTION public.ue_case_decision_source_guard_v1();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_case_decision_audit_v1 AFTER INSERT ON public.grievance_representation_records DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_case_decision_audit_guard_v1();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_case_decision_arbitration_command_v1 AFTER INSERT OR UPDATE ON public.arbitrations DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_case_decision_command_audit_guard_v1();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_case_decision_disposition_command_v1 AFTER UPDATE ON public.grievances DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_case_decision_command_audit_guard_v1();
--> statement-breakpoint
