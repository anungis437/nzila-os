-- PLATFORM_SQL 0105_member_submission_retention
-- Source-owned closure for existing intake/transcript protections and retained member originals.
-- No new store, guessed legacy marker, historical replay, or destructive data repair.
DO $member_source_preflight$
BEGIN
  IF current_user IN ('union_eyes_runtime','union_eyes_system','nzila_auth_gateway','nzila_auth_system_gateway') THEN
    RAISE EXCEPTION 'A protected migration executor is required';
  END IF;
  IF EXISTS(SELECT FROM public.documents WHERE document_type='member_submission')
    OR EXISTS(SELECT FROM public.document_intakes WHERE matter_type='primary_case_member_submission_v1')
    OR EXISTS(SELECT FROM public.document_versions WHERE metadata->'caseSubmission'->>'mode'='member_submission') THEN
    RAISE EXCEPTION 'Existing reserved member submission source requires separate qualification; no row was guessed or changed';
  END IF;
END $member_source_preflight$;
--> statement-breakpoint
DO $member_source_anchor$
DECLARE item jsonb:='{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}'::jsonb; actual record; acl jsonb; wanted_acl jsonb;
BEGIN
  IF NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name') THEN RETURN; END IF;
  SELECT p.*,l.lanname AS language,pg_get_userbyid(p.proowner) AS owner_name,p.prorettype::regtype::text AS result_type INTO actual
    FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND OR actual.owner_name IS DISTINCT FROM item->>'owner' OR actual.language IS DISTINCT FROM item->>'language'
    OR encode(sha256(convert_to(actual.prosrc,'UTF8')),'hex') IS DISTINCT FROM item->>'bodyDigest'
    OR actual.prosecdef IS DISTINCT FROM (item->>'definer')::boolean OR actual.provolatile::text IS DISTINCT FROM item->>'volatility'
    OR actual.proisstrict IS DISTINCT FROM (item->>'strict')::boolean OR actual.proleakproof IS DISTINCT FROM (item->>'leakproof')::boolean
    OR actual.proretset IS DISTINCT FROM (item->>'returnsSet')::boolean OR actual.pronargdefaults IS DISTINCT FROM (item->>'defaultCount')::integer
    OR pg_get_expr(actual.proargdefaults,0) IS DISTINCT FROM item->>'defaults'
    OR actual.result_type IS DISTINCT FROM item->>'returns'
    OR COALESCE(to_jsonb(actual.proargnames),'null'::jsonb) IS DISTINCT FROM item->'argumentNames'
    OR COALESCE(to_jsonb(actual.proargmodes::text[]),'null'::jsonb) IS DISTINCT FROM item->'argumentModes'
    OR COALESCE(to_jsonb(actual.proconfig),'null'::jsonb) IS DISTINCT FROM item->'config'
    OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
    RAISE EXCEPTION 'Canonical member submission anchor preimage differs';
  END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl
    FROM aclexplode(COALESCE(actual.proacl,acldefault('f',actual.proowner))) a WHERE a.privilege_type='EXECUTE';
  wanted_acl:=item->'executeAcl';
  IF jsonb_array_length(acl)<>jsonb_array_length(wanted_acl) OR NOT (acl @> wanted_acl AND wanted_acl @> acl)
    THEN RAISE EXCEPTION 'Canonical member submission anchor exact EXECUTE authority differs'; END IF;
END $member_source_anchor$;

--> statement-breakpoint
DO $member_source_functions$
DECLARE expected jsonb:='[{"name":"ue_document_intakes_guard","body":"\nDECLARE\n  v_version record;\nBEGIN\n  IF TG_OP = ''DELETE'' THEN\n    RAISE EXCEPTION ''document_intakes rows are never deleted'' USING ERRCODE = ''23000'';\n  END IF;\n\n  IF TG_OP = ''INSERT'' THEN\n    IF NEW.status <> ''open'' THEN\n      RAISE EXCEPTION ''an intake starts open'' USING ERRCODE = ''23000'';\n    END IF;\n    RETURN NEW;\n  END IF;\n\n  IF NEW.id IS DISTINCT FROM OLD.id\n     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id\n     OR NEW.principal_user_id IS DISTINCT FROM OLD.principal_user_id\n     OR NEW.operation IS DISTINCT FROM OLD.operation\n     OR NEW.target_document_id IS DISTINCT FROM OLD.target_document_id\n     OR NEW.storage_key IS DISTINCT FROM OLD.storage_key\n     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename\n     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type\n     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes\n     OR NEW.content_hash IS DISTINCT FROM OLD.content_hash\n     OR NEW.created_at IS DISTINCT FROM OLD.created_at\n     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN\n    RAISE EXCEPTION ''the identity of an intake is immutable'' USING ERRCODE = ''23000'';\n  END IF;\n\n  IF OLD.status = ''accepted'' THEN\n    RAISE EXCEPTION ''an accepted intake is terminal'' USING ERRCODE = ''23000'';\n  END IF;\n\n  IF OLD.status IN (''cancelled'', ''expired'') AND NEW.status <> OLD.status THEN\n    RAISE EXCEPTION ''a % intake is terminal'', OLD.status USING ERRCODE = ''23000'';\n  END IF;\n\n  IF OLD.status = ''open'' AND NEW.status <> ''open'' THEN\n    IF NEW.status = ''expired'' AND now() < OLD.expires_at THEN\n      RAISE EXCEPTION ''an intake cannot expire before its expiry'' USING ERRCODE = ''23000'';\n    END IF;\n    IF NEW.status = ''accepted'' THEN\n      IF now() >= OLD.expires_at THEN\n        RAISE EXCEPTION ''an expired intake cannot be accepted'' USING ERRCODE = ''23000'';\n      END IF;\n      -- Acceptance must name the exact version that holds this exact object, with the checksum the server computed.\n      SELECT dv.document_id, dv.organization_id, dv.storage_key, dv.content_hash\n        INTO v_version\n        FROM public.document_versions dv\n       WHERE dv.id = NEW.accepted_version_id;\n      IF NOT FOUND\n         OR v_version.document_id IS DISTINCT FROM NEW.accepted_document_id\n         OR v_version.organization_id IS DISTINCT FROM OLD.organization_id\n         OR v_version.storage_key IS DISTINCT FROM OLD.storage_key\n         OR v_version.content_hash IS DISTINCT FROM OLD.content_hash THEN\n        RAISE EXCEPTION ''an intake can only be accepted by the version that holds its object'' USING ERRCODE = ''23000'';\n      END IF;\n      IF OLD.operation = ''append_version'' AND NEW.accepted_document_id IS DISTINCT FROM OLD.target_document_id THEN\n        RAISE EXCEPTION ''an intake can only be accepted into its target document'' USING ERRCODE = ''23000'';\n      END IF;\n    END IF;\n  END IF;\n\n  IF NEW.object_state IS DISTINCT FROM OLD.object_state THEN\n    IF OLD.object_state = ''present'' AND NEW.object_state = ''attached'' AND NEW.status = ''accepted'' THEN\n      NULL;\n    ELSIF NEW.object_state IN (''deletion_pending'', ''deleted'', ''deletion_failed'')\n          AND OLD.object_state IN (''present'', ''deletion_pending'', ''deletion_failed'')\n          AND NEW.status IN (''cancelled'', ''expired'') THEN\n      -- An object any version references is attached to a document and is never deleted.\n      IF EXISTS (\n        SELECT 1 FROM public.document_versions dv\n         WHERE dv.organization_id = OLD.organization_id AND dv.storage_key = OLD.storage_key\n      ) THEN\n        RAISE EXCEPTION ''an object that a document version references cannot be deleted'' USING ERRCODE = ''23000'';\n      END IF;\n    ELSE\n      RAISE EXCEPTION ''illegal object state transition % -> %'', OLD.object_state, NEW.object_state USING ERRCODE = ''23000'';\n    END IF;\n  END IF;\n\n  RETURN NEW;\nEND ","sha256":"4e999f7523051ca235a3e8d1ff7c0b955123091ca11d59fc77fb4b9fc449162e"},{"name":"ue_document_transcript_revisions_guard","body":"\nDECLARE\n  v_doc_org uuid;\n  v_ver record;\n  v_head integer;\n  v_base record;\nBEGIN\n  IF TG_OP <> ''INSERT'' THEN\n    RAISE EXCEPTION ''transcript revisions are append-only'' USING ERRCODE = ''23000'';\n  END IF;\n\n  SELECT organization_id INTO v_doc_org FROM public.documents WHERE id = NEW.document_id;\n  SELECT organization_id, document_id, content_hash INTO v_ver FROM public.document_versions WHERE id = NEW.version_id;\n  IF v_doc_org IS DISTINCT FROM NEW.organization_id\n     OR v_ver.organization_id IS DISTINCT FROM NEW.organization_id\n     OR v_ver.document_id IS DISTINCT FROM NEW.document_id THEN\n    RAISE EXCEPTION ''a transcript belongs to one version of one document of one organization'' USING ERRCODE = ''23000'';\n  END IF;\n  IF v_ver.content_hash IS DISTINCT FROM NEW.source_content_hash THEN\n    RAISE EXCEPTION ''a transcript records the content hash of the version it was read from'' USING ERRCODE = ''23000'';\n  END IF;\n\n  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;\n  IF NEW.revision_no IS DISTINCT FROM coalesce(v_head, 0) + 1 THEN\n    RAISE EXCEPTION ''transcript revisions are contiguous (head %, got %)'', coalesce(v_head, 0), NEW.revision_no USING ERRCODE = ''23000'';\n  END IF;\n\n  IF NEW.state = ''human_reviewed'' THEN\n    SELECT state, authored_by INTO v_base FROM public.document_transcript_revisions\n     WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.base_revision_no;\n    -- Review is independent: the reviewer is not the author of the human draft being reviewed.\n    IF v_base.state = ''human_draft'' AND v_base.authored_by = NEW.reviewed_by THEN\n      RAISE EXCEPTION ''a transcript cannot be reviewed by its own author'' USING ERRCODE = ''23000'';\n    END IF;\n  END IF;\n  RETURN NEW;\nEND ","sha256":"6ef65a0fbc27f34601ee7364af5db7909da9f5d772eefe2caf655bcac7cbd6ef"},{"name":"ue_document_transcript_publications_guard","body":"\nDECLARE\n  v_rev record;\n  v_head integer;\nBEGIN\n  IF TG_OP <> ''INSERT'' THEN\n    RAISE EXCEPTION ''transcript publications are append-only'' USING ERRCODE = ''23000'';\n  END IF;\n  SELECT organization_id, state, text_hash INTO v_rev FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.revision_no;\n  IF NOT FOUND OR v_rev.organization_id IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION ''the published revision does not exist in this organization'' USING ERRCODE = ''23000'';\n  END IF;\n  IF v_rev.state <> ''human_reviewed'' THEN\n    RAISE EXCEPTION ''only a human-reviewed revision can be published as evidence'' USING ERRCODE = ''23000'';\n  END IF;\n  IF v_rev.text_hash IS DISTINCT FROM NEW.text_hash THEN\n    RAISE EXCEPTION ''the publication must carry the hash of the revision text'' USING ERRCODE = ''23000'';\n  END IF;\n  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions\n   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;\n  IF NEW.revision_no IS DISTINCT FROM v_head THEN\n    RAISE EXCEPTION ''only the head revision can be published'' USING ERRCODE = ''23000'';\n  END IF;\n  RETURN NEW;\nEND ","sha256":"90f56831ac778969b65f8ffc42723d76d9b47e8bfd4f796903b2ee08b9491f34"},{"name":"document_intakes_matter_immutable","body":"\nBEGIN\n  IF NEW.matter_type IS DISTINCT FROM OLD.matter_type OR NEW.matter_id IS DISTINCT FROM OLD.matter_id THEN\n    RAISE EXCEPTION ''document_intakes: the matter of an intake cannot change'' USING ERRCODE = ''check_violation'';\n  END IF;\n  RETURN NEW;\nEND ","sha256":"9aff4f7401763d8f1d3b2a69c32741fb845b1cfd63f76c6b9e6f75023d0ba5c0"}]'::jsonb; item jsonb; f record; canonical boolean; original boolean; quarantined boolean; canonical_anchor boolean;
BEGIN
  canonical_anchor:=to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL;
  IF canonical_anchor AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ue_v2_owner'
      AND rolsuper IS FALSE AND rolbypassrls IS FALSE AND rolcanlogin IS FALSE AND rolinherit IS TRUE AND rolcreatedb IS FALSE AND rolcreaterole IS FALSE) THEN
    RAISE EXCEPTION 'Protected canonical source owner differs';
  END IF;
  FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
    SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
      WHERE p.oid=to_regprocedure('public.'||(item->>'name')||'()');
    IF FOUND THEN
      IF f.pronargs<>0 OR f.prorettype<>'trigger'::regtype OR f.language<>'plpgsql' OR f.provolatile<>'v'
        OR f.prosecdef OR f.proisstrict OR f.proleakproof OR f.proretset OR f.pronargdefaults<>0
        OR encode(sha256(convert_to(f.prosrc,'UTF8')),'hex') IS DISTINCT FROM item->>'sha256'
        OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=item->>'name')<>1 THEN
        RAISE EXCEPTION 'Released intake function body/signature preimage differs: %',item->>'name';
      END IF;
      original:=NOT canonical_anchor AND f.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AND f.proconfig IS NULL
        AND NOT EXISTS((SELECT grantee,privilege_type,is_grantable FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))))
          EXCEPT (SELECT grantee,privilege_type,is_grantable FROM aclexplode(acldefault('f',f.proowner))))
        AND NOT EXISTS((SELECT grantee,privilege_type,is_grantable FROM aclexplode(acldefault('f',f.proowner)))
          EXCEPT (SELECT grantee,privilege_type,is_grantable FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner)))));
      quarantined:=canonical_anchor AND f.proowner=(SELECT oid FROM pg_roles WHERE rolname=current_user) AND f.proconfig IS NULL
        AND (SELECT count(*) FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))))=1
        AND EXISTS(SELECT FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.grantee=f.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable);
      canonical:=canonical_anchor AND pg_get_userbyid(f.proowner)='ue_v2_owner' AND f.proconfig=ARRAY['search_path=pg_catalog, public']
        AND (SELECT count(*) FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))))=1
        AND EXISTS(SELECT FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.grantee=f.proowner AND a.privilege_type='EXECUTE' AND NOT a.is_grantable);
      IF original IS NOT TRUE AND quarantined IS NOT TRUE AND canonical IS NOT TRUE THEN RAISE EXCEPTION 'Released intake function owner/path/ACL preimage differs: %',item->>'name'; END IF;
    ELSE
      IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname=item->>'name') THEN RAISE EXCEPTION 'Unknown released intake guard overload: %',item->>'name'; END IF;
      EXECUTE format('CREATE FUNCTION public.%I() RETURNS trigger LANGUAGE plpgsql AS %L',item->>'name',item->>'body');
    END IF;
    IF canonical_anchor THEN
      EXECUTE format('ALTER FUNCTION public.%I() SET search_path=pg_catalog,public',item->>'name');
      EXECUTE format('REVOKE ALL ON FUNCTION public.%I() FROM PUBLIC,union_eyes_runtime,union_eyes_system',item->>'name');
      EXECUTE format('ALTER FUNCTION public.%I() OWNER TO ue_v2_owner',item->>'name');
    END IF;
  END LOOP;
END $member_source_functions$;
--> statement-breakpoint
DO $member_source_trigger_preimages$
DECLARE expected jsonb:='[{"table":"document_intakes","name":"document_intakes_guard","function":"ue_document_intakes_guard","events":"INSERT OR UPDATE OR DELETE","tgtype":31},{"table":"document_intakes","name":"document_intakes_matter_immutable","function":"document_intakes_matter_immutable","events":"UPDATE","tgtype":19},{"table":"document_transcript_revisions","name":"document_transcript_revisions_guard","function":"ue_document_transcript_revisions_guard","events":"INSERT OR UPDATE OR DELETE","tgtype":31},{"table":"document_transcript_publications","name":"document_transcript_publications_guard","function":"ue_document_transcript_publications_guard","events":"INSERT OR UPDATE OR DELETE","tgtype":31}]'::jsonb; item jsonb; t record;
BEGIN
  FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
    SELECT x.*,p.proname,n.nspname AS function_schema INTO t FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid
      JOIN pg_namespace n ON n.oid=p.pronamespace WHERE x.tgrelid=to_regclass('public.'||(item->>'table')) AND x.tgname=item->>'name';
    IF FOUND AND (t.proname IS DISTINCT FROM item->>'function' OR t.function_schema<>'public' OR t.tgtype<>(item->>'tgtype')::integer
      OR t.tgisinternal OR t.tgdeferrable OR t.tginitdeferred OR t.tgenabled<>'O' OR t.tgqual IS NOT NULL
      OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL) THEN
      RAISE EXCEPTION 'Released intake trigger preimage differs: %.%',item->>'table',item->>'name';
    END IF;
  END LOOP;
END $member_source_trigger_preimages$;
--> statement-breakpoint
DO $member_source_checks$
DECLARE expected jsonb:='[{"table":"document_intakes","name":"document_intakes_operation_ck","expression":"(operation IN (''create_document'', ''append_version''))"},{"table":"document_intakes","name":"document_intakes_status_ck","expression":"(status IN (''open'', ''accepted'', ''expired'', ''cancelled''))"},{"table":"document_intakes","name":"document_intakes_object_state_ck","expression":"(object_state IN (''present'', ''attached'', ''deletion_pending'', ''deleted'', ''deletion_failed''))"},{"table":"document_intakes","name":"document_intakes_size_ck","expression":"(size_bytes > 0 AND size_bytes <= 52428800)"},{"table":"document_intakes","name":"document_intakes_hash_ck","expression":"(content_hash ~ ''^[0-9a-f]{64}$'')"},{"table":"document_intakes","name":"document_intakes_ttl_ck","expression":"(expires_at > created_at AND expires_at <= created_at + interval ''1 day'')"},{"table":"document_intakes","name":"document_intakes_target_ck","expression":"((operation = ''append_version'') = (target_document_id IS NOT NULL))"},{"table":"document_intakes","name":"document_intakes_key_ck","expression":"(storage_key LIKE ''documents/'' || organization_id::text || ''/intake/'' || id::text || ''/%'')"},{"table":"document_intakes","name":"document_intakes_open_ck","expression":"(status <> ''open'' OR (object_state = ''present'' AND accepted_at IS NULL AND accepted_document_id IS NULL AND accepted_version_id IS NULL AND cancelled_at IS NULL AND expired_at IS NULL))"},{"table":"document_intakes","name":"document_intakes_accepted_ck","expression":"(status <> ''accepted'' OR (object_state = ''attached'' AND accepted_at IS NOT NULL AND accepted_document_id IS NOT NULL AND accepted_version_id IS NOT NULL AND cancelled_at IS NULL AND expired_at IS NULL))"},{"table":"document_intakes","name":"document_intakes_cancelled_ck","expression":"(status <> ''cancelled'' OR (cancelled_at IS NOT NULL AND object_state <> ''attached'' AND accepted_at IS NULL AND accepted_version_id IS NULL))"},{"table":"document_intakes","name":"document_intakes_expired_ck","expression":"(status <> ''expired'' OR (expired_at IS NOT NULL AND object_state <> ''attached'' AND accepted_at IS NULL AND accepted_version_id IS NULL))"},{"table":"document_intakes","name":"document_intakes_attached_ck","expression":"(object_state <> ''attached'' OR status = ''accepted'')"},{"table":"document_intakes","name":"document_intakes_matter_ck","expression":"((matter_type IS NULL) = (matter_id IS NULL))"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_state_ck","expression":"(state IN (''machine_extraction'', ''human_draft'', ''human_reviewed''))"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_no_ck","expression":"(revision_no >= 1 AND (base_revision_no IS NULL OR base_revision_no = revision_no - 1))"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_hash_ck","expression":"(text_hash = encode(sha256(convert_to(text, ''UTF8'')), ''hex'') AND source_content_hash ~ ''^[0-9a-f]{64}$'')"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_class_ck","expression":"(classification IN (''public_internal'', ''team_confidential'', ''lro_confidential'', ''privileged'', ''case_restricted'', ''highly_sensitive''))"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_machine_ck","expression":"(state <> ''machine_extraction'' OR (revision_no = 1 AND base_revision_no IS NULL AND engine IS NOT NULL AND engine_version IS NOT NULL AND confidence IS NOT NULL AND reviewed_by IS NULL AND reviewed_at IS NULL))"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_human_ck","expression":"(state = ''machine_extraction'' OR (revision_no >= 2 AND base_revision_no IS NOT NULL AND engine IS NULL AND confidence IS NULL))"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_draft_ck","expression":"(state <> ''human_draft'' OR (reviewed_by IS NULL AND reviewed_at IS NULL))"},{"table":"document_transcript_revisions","name":"document_transcript_revisions_reviewed_ck","expression":"(state <> ''human_reviewed'' OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL))"},{"table":"document_transcript_publications","name":"document_transcript_publications_purpose_ck","expression":"(length(btrim(purpose)) > 0)"}]'::jsonb; item jsonb; actual record; wanted text; temp_name text:='ue_member_submission_expected_check';
BEGIN
  FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
    IF EXISTS(SELECT FROM pg_constraint WHERE conrelid=to_regclass('public.'||(item->>'table')) AND conname=temp_name) THEN RAISE EXCEPTION 'Unexpected source comparison constraint'; END IF;
    SELECT x.contype,x.convalidated,pg_get_expr(x.conbin,x.conrelid) AS expression INTO actual FROM pg_constraint x
      WHERE x.conrelid=to_regclass('public.'||(item->>'table')) AND x.conname=item->>'name';
    IF FOUND THEN
      IF actual.contype<>'c' OR actual.convalidated IS NOT TRUE THEN RAISE EXCEPTION 'Existing source CHECK kind/validation differs: %',item->>'name'; END IF;
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%s) NOT VALID',item->>'table',temp_name,item->>'expression');
      SELECT pg_get_expr(x.conbin,x.conrelid) INTO wanted FROM pg_constraint x WHERE x.conrelid=to_regclass('public.'||(item->>'table')) AND x.conname=temp_name;
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',item->>'table',temp_name);
      IF actual.expression IS DISTINCT FROM wanted THEN RAISE EXCEPTION 'Existing source CHECK expression differs: %',item->>'name'; END IF;
    ELSE
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%s)',item->>'table',item->>'name',item->>'expression');
    END IF;
  END LOOP;
END $member_source_checks$;
--> statement-breakpoint
DO $member_source_indexes$
DECLARE expected jsonb:='[{"name":"document_intakes_storage_key_uidx","table":"document_intakes","unique":true,"keys":["storage_key"],"predicate":null,"sql":"CREATE UNIQUE INDEX IF NOT EXISTS document_intakes_storage_key_uidx ON public.document_intakes (storage_key);"},{"name":"document_intakes_accepted_version_uidx","table":"document_intakes","unique":true,"keys":["accepted_version_id"],"predicate":"accepted_version_id IS NOT NULL","sql":"CREATE UNIQUE INDEX IF NOT EXISTS document_intakes_accepted_version_uidx ON public.document_intakes (accepted_version_id) WHERE accepted_version_id IS NOT NULL;"},{"name":"document_intakes_principal_idx","table":"document_intakes","unique":false,"keys":["organization_id","principal_user_id","status"],"predicate":null,"sql":"CREATE INDEX IF NOT EXISTS document_intakes_principal_idx ON public.document_intakes (organization_id, principal_user_id, status);"},{"name":"document_intakes_reaper_idx","table":"document_intakes","unique":false,"keys":["status","expires_at"],"predicate":"status = ''open''","sql":"CREATE INDEX IF NOT EXISTS document_intakes_reaper_idx ON public.document_intakes (status, expires_at) WHERE status = ''open'';"},{"name":"document_intakes_object_idx","table":"document_intakes","unique":false,"keys":["object_state"],"predicate":"object_state IN (''present'', ''deletion_pending'', ''deletion_failed'')","sql":"CREATE INDEX IF NOT EXISTS document_intakes_object_idx ON public.document_intakes (object_state) WHERE object_state IN (''present'', ''deletion_pending'', ''deletion_failed'');"},{"name":"document_transcript_revisions_rev_uidx","table":"document_transcript_revisions","unique":true,"keys":["document_id","version_id","revision_no"],"predicate":null,"sql":"CREATE UNIQUE INDEX IF NOT EXISTS document_transcript_revisions_rev_uidx ON public.document_transcript_revisions (document_id, version_id, revision_no);"},{"name":"document_transcript_revisions_org_idx","table":"document_transcript_revisions","unique":false,"keys":["organization_id","document_id"],"predicate":null,"sql":"CREATE INDEX IF NOT EXISTS document_transcript_revisions_org_idx ON public.document_transcript_revisions (organization_id, document_id);"},{"name":"document_transcript_publications_rev_uidx","table":"document_transcript_publications","unique":true,"keys":["document_id","version_id","revision_no"],"predicate":null,"sql":"CREATE UNIQUE INDEX IF NOT EXISTS document_transcript_publications_rev_uidx ON public.document_transcript_publications (document_id, version_id, revision_no);"}]'::jsonb; item jsonb; actual record; actual_keys text[]; wanted_predicate text; temp_name text:='ue_member_submission_expected_index';
BEGIN
  FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
    SELECT i.*,a.amname,c.relnamespace,c.relam,c.relowner,t.relowner AS table_owner INTO actual
      FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_am a ON a.oid=c.relam
      WHERE c.oid=to_regclass('public.'||(item->>'name'));
    IF NOT FOUND THEN
      IF to_regclass('public.'||(item->>'name')) IS NOT NULL THEN RAISE EXCEPTION 'Source index name collides with another relation: %',item->>'name'; END IF;
      EXECUTE item->>'sql';
      SELECT i.*,a.amname,c.relnamespace,c.relam,c.relowner,t.relowner AS table_owner INTO actual
        FROM pg_index i JOIN pg_class c ON c.oid=i.indexrelid JOIN pg_class t ON t.oid=i.indrelid JOIN pg_am a ON a.oid=c.relam
        WHERE c.oid=to_regclass('public.'||(item->>'name'));
      IF NOT FOUND THEN RAISE EXCEPTION 'Source index was not created: %',item->>'name'; END IF;
    END IF;
    SELECT array_agg(a.attname::text ORDER BY k.ordinality) INTO actual_keys
      FROM unnest(actual.indkey::smallint[]) WITH ORDINALITY k(attnum,ordinality)
      JOIN pg_attribute a ON a.attrelid=actual.indrelid AND a.attnum=k.attnum;
    IF actual.indrelid IS DISTINCT FROM to_regclass('public.'||(item->>'table')) OR actual.amname<>'btree'
      OR actual.indisunique IS DISTINCT FROM (item->>'unique')::boolean OR NOT(actual.indisvalid AND actual.indisready AND actual.indislive)
      OR actual.indnkeyatts<>jsonb_array_length(item->'keys') OR actual.indnatts<>actual.indnkeyatts
      OR actual.indexprs IS NOT NULL OR actual.indnullsnotdistinct OR actual.relowner IS DISTINCT FROM actual.table_owner
      OR to_jsonb(actual_keys) IS DISTINCT FROM item->'keys'
      OR EXISTS(SELECT FROM unnest(actual.indoption::smallint[]) option_value WHERE option_value<>0)
      OR EXISTS(SELECT FROM unnest(actual.indkey::smallint[],actual.indclass::oid[]) k(attnum,opclass)
        JOIN pg_attribute a ON a.attrelid=actual.indrelid AND a.attnum=k.attnum JOIN pg_opclass c ON c.oid=k.opclass
        WHERE NOT c.opcdefault OR c.opcnamespace<>'pg_catalog'::regnamespace OR c.opcmethod<>actual.relam OR c.opcintype<>a.atttypid)
      OR EXISTS(SELECT FROM unnest(actual.indkey::smallint[],actual.indcollation::oid[]) k(attnum,collation_oid)
        JOIN pg_attribute a ON a.attrelid=actual.indrelid AND a.attnum=k.attnum WHERE k.collation_oid IS DISTINCT FROM a.attcollation) THEN
      RAISE EXCEPTION 'Existing intake/transcript index shape differs: %',item->>'name';
    END IF;
    wanted_predicate:=NULL;
    IF item->>'predicate' IS NOT NULL THEN
      IF EXISTS(SELECT FROM pg_constraint WHERE conrelid=actual.indrelid AND conname=temp_name) THEN RAISE EXCEPTION 'Unexpected source index comparison constraint'; END IF;
      EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I CHECK (%s) NOT VALID',item->>'table',temp_name,item->>'predicate');
      SELECT pg_get_expr(x.conbin,x.conrelid) INTO wanted_predicate FROM pg_constraint x WHERE x.conrelid=actual.indrelid AND x.conname=temp_name;
      EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',item->>'table',temp_name);
    END IF;
    IF pg_get_expr(actual.indpred,actual.indrelid) IS DISTINCT FROM wanted_predicate THEN
      RAISE EXCEPTION 'Existing intake/transcript index predicate differs: %',item->>'name';
    END IF;
  END LOOP;
END $member_source_indexes$;

--> statement-breakpoint
ALTER TABLE public.document_intakes ADD CONSTRAINT document_intakes_member_submission_purpose_ck CHECK (matter_type IS DISTINCT FROM 'primary_case_member_submission_v1' OR (operation = 'create_document' AND target_document_id IS NULL AND matter_id IS NOT NULL));
--> statement-breakpoint
CREATE FUNCTION public.ue_document_intakes_guard_v2() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $member_legacy$
DECLARE
  v_version record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'document_intakes rows are never deleted' USING ERRCODE = '23000';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'open' THEN
      RAISE EXCEPTION 'an intake starts open' USING ERRCODE = '23000';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
     OR NEW.principal_user_id IS DISTINCT FROM OLD.principal_user_id
     OR NEW.operation IS DISTINCT FROM OLD.operation
     OR NEW.target_document_id IS DISTINCT FROM OLD.target_document_id
     OR NEW.storage_key IS DISTINCT FROM OLD.storage_key
     OR NEW.original_filename IS DISTINCT FROM OLD.original_filename
     OR NEW.mime_type IS DISTINCT FROM OLD.mime_type
     OR NEW.size_bytes IS DISTINCT FROM OLD.size_bytes
     OR NEW.content_hash IS DISTINCT FROM OLD.content_hash
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.expires_at IS DISTINCT FROM OLD.expires_at THEN
    RAISE EXCEPTION 'the identity of an intake is immutable' USING ERRCODE = '23000';
  END IF;

  IF OLD.status = 'accepted' THEN
    RAISE EXCEPTION 'an accepted intake is terminal' USING ERRCODE = '23000';
  END IF;

  IF OLD.status IN ('cancelled', 'expired') AND NEW.status <> OLD.status THEN
    RAISE EXCEPTION 'a % intake is terminal', OLD.status USING ERRCODE = '23000';
  END IF;

  IF OLD.status = 'open' AND NEW.status <> 'open' THEN
    IF NEW.status = 'expired' AND now() < OLD.expires_at THEN
      RAISE EXCEPTION 'an intake cannot expire before its expiry' USING ERRCODE = '23000';
    END IF;
    IF NEW.status = 'accepted' THEN
      IF now() >= OLD.expires_at THEN
        RAISE EXCEPTION 'an expired intake cannot be accepted' USING ERRCODE = '23000';
      END IF;
      -- Acceptance must name the exact version that holds this exact object, with the checksum the server computed.
      SELECT dv.document_id, dv.organization_id, dv.storage_key, dv.content_hash
        INTO v_version
        FROM public.document_versions dv
       WHERE dv.id = NEW.accepted_version_id;
      IF NOT FOUND
         OR v_version.document_id IS DISTINCT FROM NEW.accepted_document_id
         OR v_version.organization_id IS DISTINCT FROM OLD.organization_id
         OR v_version.storage_key IS DISTINCT FROM OLD.storage_key
         OR v_version.content_hash IS DISTINCT FROM OLD.content_hash THEN
        RAISE EXCEPTION 'an intake can only be accepted by the version that holds its object' USING ERRCODE = '23000';
      END IF;
      IF OLD.operation = 'append_version' AND NEW.accepted_document_id IS DISTINCT FROM OLD.target_document_id THEN
        RAISE EXCEPTION 'an intake can only be accepted into its target document' USING ERRCODE = '23000';
      END IF;
    END IF;
  END IF;

  IF NEW.object_state IS DISTINCT FROM OLD.object_state THEN
    IF OLD.object_state = 'present' AND NEW.object_state = 'attached' AND NEW.status = 'accepted' THEN
      NULL;
    ELSIF NEW.object_state IN ('deletion_pending', 'deleted', 'deletion_failed')
          AND OLD.object_state IN ('present', 'deletion_pending', 'deletion_failed')
          AND NEW.status IN ('cancelled', 'expired') THEN
      -- An object any version references is attached to a document and is never deleted.
      IF EXISTS (
        SELECT 1 FROM public.document_versions dv
         WHERE dv.organization_id = OLD.organization_id AND dv.storage_key = OLD.storage_key
      ) THEN
        RAISE EXCEPTION 'an object that a document version references cannot be deleted' USING ERRCODE = '23000';
      END IF;
    ELSE
      RAISE EXCEPTION 'illegal object state transition % -> %', OLD.object_state, NEW.object_state USING ERRCODE = '23000';
    END IF;
  END IF;

  RETURN NEW;
END $member_legacy$;
--> statement-breakpoint
CREATE FUNCTION public.ue_document_transcript_revisions_guard_v2() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $member_legacy$
DECLARE
  v_doc_org uuid;
  v_ver record;
  v_head integer;
  v_base record;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'transcript revisions are append-only' USING ERRCODE = '23000';
  END IF;

  SELECT organization_id INTO v_doc_org FROM public.documents WHERE id = NEW.document_id;
  SELECT organization_id, document_id, content_hash INTO v_ver FROM public.document_versions WHERE id = NEW.version_id;
  IF v_doc_org IS DISTINCT FROM NEW.organization_id
     OR v_ver.organization_id IS DISTINCT FROM NEW.organization_id
     OR v_ver.document_id IS DISTINCT FROM NEW.document_id THEN
    RAISE EXCEPTION 'a transcript belongs to one version of one document of one organization' USING ERRCODE = '23000';
  END IF;
  IF v_ver.content_hash IS DISTINCT FROM NEW.source_content_hash THEN
    RAISE EXCEPTION 'a transcript records the content hash of the version it was read from' USING ERRCODE = '23000';
  END IF;

  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions
   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;
  IF NEW.revision_no IS DISTINCT FROM coalesce(v_head, 0) + 1 THEN
    RAISE EXCEPTION 'transcript revisions are contiguous (head %, got %)', coalesce(v_head, 0), NEW.revision_no USING ERRCODE = '23000';
  END IF;

  IF NEW.state = 'human_reviewed' THEN
    SELECT state, authored_by INTO v_base FROM public.document_transcript_revisions
     WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.base_revision_no;
    -- Review is independent: the reviewer is not the author of the human draft being reviewed.
    IF v_base.state = 'human_draft' AND v_base.authored_by = NEW.reviewed_by THEN
      RAISE EXCEPTION 'a transcript cannot be reviewed by its own author' USING ERRCODE = '23000';
    END IF;
  END IF;
  RETURN NEW;
END $member_legacy$;
--> statement-breakpoint
CREATE FUNCTION public.ue_document_transcript_publications_guard_v2() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $member_legacy$
DECLARE
  v_rev record;
  v_head integer;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'transcript publications are append-only' USING ERRCODE = '23000';
  END IF;
  SELECT organization_id, state, text_hash INTO v_rev FROM public.document_transcript_revisions
   WHERE document_id = NEW.document_id AND version_id = NEW.version_id AND revision_no = NEW.revision_no;
  IF NOT FOUND OR v_rev.organization_id IS DISTINCT FROM NEW.organization_id THEN
    RAISE EXCEPTION 'the published revision does not exist in this organization' USING ERRCODE = '23000';
  END IF;
  IF v_rev.state <> 'human_reviewed' THEN
    RAISE EXCEPTION 'only a human-reviewed revision can be published as evidence' USING ERRCODE = '23000';
  END IF;
  IF v_rev.text_hash IS DISTINCT FROM NEW.text_hash THEN
    RAISE EXCEPTION 'the publication must carry the hash of the revision text' USING ERRCODE = '23000';
  END IF;
  SELECT max(revision_no) INTO v_head FROM public.document_transcript_revisions
   WHERE document_id = NEW.document_id AND version_id = NEW.version_id;
  IF NEW.revision_no IS DISTINCT FROM v_head THEN
    RAISE EXCEPTION 'only the head revision can be published' USING ERRCODE = '23000';
  END IF;
  RETURN NEW;
END $member_legacy$;
--> statement-breakpoint
CREATE FUNCTION public.document_intakes_matter_immutable_v2() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $member_legacy$
BEGIN
  IF NEW.matter_type IS DISTINCT FROM OLD.matter_type OR NEW.matter_id IS DISTINCT FROM OLD.matter_id THEN
    RAISE EXCEPTION 'document_intakes: the matter of an intake cannot change' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $member_legacy$;
--> statement-breakpoint
CREATE FUNCTION public.ue_member_submission_retention_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $member_retention$
DECLARE prior jsonb; candidate jsonb; source_document uuid; parent record;
BEGIN
  IF TG_OP='UPDATE' AND to_jsonb(NEW)=to_jsonb(OLD) THEN RETURN NEW; END IF;
  IF TG_OP<>'INSERT' THEN prior:=to_jsonb(OLD); END IF;
  IF TG_OP<>'DELETE' THEN candidate:=to_jsonb(NEW); END IF;
  IF TG_TABLE_NAME='documents' THEN
    IF prior->>'document_type'='member_submission' OR candidate->>'document_type'='member_submission' THEN
      IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_ORIGINAL_RETAINED' USING ERRCODE='23514'; END IF;
      NEW.created_at:=transaction_timestamp(); NEW.updated_at:=transaction_timestamp(); NEW.uploaded_at:=transaction_timestamp();
    END IF;
    IF TG_OP='DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  IF TG_TABLE_NAME NOT IN ('document_versions','document_links') THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_UNOWNED_TRIGGER_TARGET' USING ERRCODE='23514';
  END IF;
  IF prior IS NOT NULL THEN
    SELECT d.*,d.xmin AS source_xmin INTO parent FROM public.documents d WHERE d.id=(prior->>'document_id')::uuid;
    IF FOUND AND parent.document_type='member_submission' THEN
      RAISE EXCEPTION 'MEMBER_SUBMISSION_ORIGINAL_RETAINED' USING ERRCODE='23514';
    END IF;
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  source_document:=(candidate->>'document_id')::uuid;
  SELECT d.*,d.xmin AS source_xmin INTO parent FROM public.documents d WHERE d.id=source_document;
  IF NOT FOUND OR parent.organization_id::text IS DISTINCT FROM candidate->>'organization_id' THEN
    RAISE EXCEPTION 'DOCUMENT_SOURCE_TENANT_PARENT_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF parent.document_type='member_submission' THEN
    IF TG_OP<>'INSERT' OR public.ue_case_domain_row_current(parent.source_xmin) IS NOT TRUE
      OR parent.created_at<transaction_timestamp() THEN
      RAISE EXCEPTION 'MEMBER_SUBMISSION_ORIGINAL_RETAINED' USING ERRCODE='23514';
    END IF;
    IF TG_TABLE_NAME='document_versions' THEN
      IF NEW.version_no<>1 OR EXISTS(SELECT FROM public.document_versions v WHERE v.document_id=source_document) THEN
        RAISE EXCEPTION 'MEMBER_SUBMISSION_VERSION_EXPANSION_DENIED' USING ERRCODE='23514';
      END IF;
      NEW.uploaded_at:=transaction_timestamp();
    ELSE
      IF EXISTS(SELECT FROM public.document_links l WHERE l.document_id=source_document) THEN
        RAISE EXCEPTION 'MEMBER_SUBMISSION_LINK_EXPANSION_DENIED' USING ERRCODE='23514';
      END IF;
      NEW.linked_at:=transaction_timestamp();
    END IF;
  END IF;
  RETURN NEW;
END;
$member_retention$;
--> statement-breakpoint
CREATE FUNCTION public.ue_member_submission_genesis_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $member_retention$
DECLARE source_document uuid; actor text:=NULLIF(current_setting('app.current_user_id',true),'');
  i record; d record; v record; l record;
  c record; receipt jsonb; key_digest text; found_rows integer;
BEGIN
  IF TG_TABLE_NAME='documents' THEN
    IF NEW.document_type IS DISTINCT FROM 'member_submission' THEN RETURN NULL; END IF;
    source_document:=NEW.id;
  ELSIF TG_TABLE_NAME='document_intakes' THEN
    IF NEW.matter_type IS DISTINCT FROM 'primary_case_member_submission_v1' OR NEW.status<>'accepted' THEN RETURN NULL; END IF;
    source_document:=NEW.accepted_document_id;
  ELSE RAISE EXCEPTION 'MEMBER_SUBMISSION_UNOWNED_GENESIS_TARGET' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO found_rows FROM public.document_intakes x WHERE x.accepted_document_id=source_document
    AND x.matter_type='primary_case_member_submission_v1' AND x.status='accepted';
  IF found_rows<>1 THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_ACCEPTED_INTAKE_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT x.*,x.xmin AS source_xmin INTO i FROM public.document_intakes x WHERE x.accepted_document_id=source_document
    AND x.matter_type='primary_case_member_submission_v1' AND x.status='accepted';
  IF actor IS NULL OR i.principal_user_id IS DISTINCT FROM actor
    OR i.organization_id::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
    OR NULLIF(current_setting('app.authority_delegation_id',true),'') IS NOT NULL
    OR user_management.auth_business_org_authorized(i.organization_id,NULL::text[]) IS NOT TRUE THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_VERIFIED_SELF_SESSION_REQUIRED' USING ERRCODE='42501';
  END IF;
  -- Necessary live-standing filter only; this never grants generic document modification.
  IF public.ue_case_domain_authorized(i.organization_id,i.matter_id,'case:comment') IS NOT TRUE THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_CURRENT_STANDING_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT * INTO c FROM public.claims x WHERE x.organization_id=i.organization_id AND x.claim_id=i.matter_id;
  IF NOT FOUND OR c.member_id IS DISTINCT FROM actor OR c.status::text NOT IN ('submitted','under_review','assigned','investigation','pending_documentation')
    OR c.closed_at IS NOT NULL OR c.resolution_outcome='escalated_to_grievance'
    OR NULLIF(c.metadata->>'escalatedGrievanceId','') IS NOT NULL OR NULLIF(c.metadata->>'escalationKernelIdentity','') IS NOT NULL
    OR EXISTS(SELECT FROM public.grievances g WHERE g.organization_id=i.organization_id AND g.id=i.matter_id)
    OR EXISTS(SELECT FROM public.case_authority_scopes s WHERE s.organization_id=i.organization_id AND s.case_id=i.matter_id
      AND (s.grievance_id IS NOT NULL OR s.grievance_mirror_id IS NOT NULL)) THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_OWN_OPEN_PRIMARY_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT x.*,x.xmin AS source_xmin INTO d FROM public.documents x WHERE x.id=source_document;
  SELECT x.*,x.xmin AS source_xmin INTO v FROM public.document_versions x WHERE x.id=i.accepted_version_id;
  SELECT count(*) INTO found_rows FROM public.document_versions x WHERE x.document_id=source_document;
  IF found_rows<>1 THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_EXACT_ORIGINAL_VERSION_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT count(*) INTO found_rows FROM public.document_links x WHERE x.document_id=source_document;
  IF found_rows<>1 THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_EXACT_ORIGINAL_LINK_REQUIRED' USING ERRCODE='23514'; END IF;
  SELECT x.*,x.xmin AS source_xmin INTO l FROM public.document_links x WHERE x.document_id=source_document;
  IF public.ue_case_domain_row_current(d.source_xmin) IS NOT TRUE OR public.ue_case_domain_row_current(v.source_xmin) IS NOT TRUE
    OR public.ue_case_domain_row_current(l.source_xmin) IS NOT TRUE OR public.ue_case_domain_row_current(i.source_xmin) IS NOT TRUE THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_ATOMIC_GENESIS_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF i.operation<>'create_document' OR i.target_document_id IS NOT NULL OR i.object_state<>'attached' OR i.accepted_at IS NULL
    OR d.organization_id IS DISTINCT FROM i.organization_id OR d.uploaded_by IS DISTINCT FROM actor
    OR d.document_type IS DISTINCT FROM 'member_submission' OR d.privacy_label::text IS DISTINCT FROM 'case_restricted'
    OR d.blob_path IS DISTINCT FROM i.storage_key OR d.sha256 IS DISTINCT FROM i.content_hash OR d.checksum IS DISTINCT FROM i.content_hash
    OR d.size_bytes IS DISTINCT FROM i.size_bytes OR d.file_size::bigint IS DISTINCT FROM i.size_bytes
    OR d.mime_type IS DISTINCT FROM i.mime_type OR d.content_type IS DISTINCT FROM i.mime_type
    OR d.filename IS DISTINCT FROM i.original_filename OR NULLIF(btrim(d.blob_container),'') IS NULL
    OR d.source_system IS NOT NULL OR d.external_document_id IS NOT NULL OR d.import_batch_id IS NOT NULL
    OR v.organization_id IS DISTINCT FROM i.organization_id OR v.document_id IS DISTINCT FROM d.id OR v.version_no<>1
    OR v.uploaded_by IS DISTINCT FROM actor OR v.storage_key IS DISTINCT FROM i.storage_key OR v.content_hash IS DISTINCT FROM i.content_hash
    OR l.organization_id IS DISTINCT FROM i.organization_id OR l.document_id IS DISTINCT FROM d.id
    OR l.linked_entity_type::text IS DISTINCT FROM 'case' OR l.linked_entity_id IS DISTINCT FROM i.matter_id OR l.linked_by IS DISTINCT FROM actor THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_SOURCE_TUPLE_MISMATCH' USING ERRCODE='23514';
  END IF;
  key_digest:=encode(sha256(convert_to(i.storage_key,'UTF8')),'hex'); receipt:=v.metadata->'caseSubmission';
  IF receipt IS NULL OR NOT(receipt @> jsonb_build_object('purpose','ue_case_evidence_admission_v1','version',1,'mode','member_submission',
    'intakeId',i.id::text,'caseKind','claim','caseId',i.matter_id::text,'documentId',d.id::text,'versionId',v.id::text,
    'principalUserId',actor,'contentHash',i.content_hash,'storageKeyDigest',key_digest,'sizeBytes',i.size_bytes,'mimeType',i.mime_type))
    OR receipt->'scan'->>'status' IS DISTINCT FROM 'clean' OR receipt->'scan'->>'engine' IS DISTINCT FROM 'clamav'
    OR NULLIF(receipt->'scan'->>'scannedAt','') IS NULL THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_ADMISSION_RECEIPT_REQUIRED' USING ERRCODE='23514';
  END IF;
  BEGIN
    IF NOT isfinite((receipt->'scan'->>'scannedAt')::timestamptz) THEN RAISE EXCEPTION 'Invalid scan instant'; END IF;
  EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'MEMBER_SUBMISSION_ADMISSION_RECEIPT_REQUIRED' USING ERRCODE='23514'; END;
  IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=i.organization_id AND a.user_id=actor
    AND a.action='document.case_submission.accept' AND a.resource_type='documents' AND a.resource_id=d.id::text
    AND public.ue_case_domain_row_current(a.xmin) AND a.details @> jsonb_build_object('intakeId',i.id::text,'versionId',v.id::text,
      'caseKind','claim','caseId',i.matter_id::text,'mode','member_submission','contentHash',i.content_hash,'storageKeyDigest',key_digest))
    OR NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=i.organization_id AND a.user_id=actor
      AND a.action='document.intake.accept' AND a.resource_type='document_intakes' AND a.resource_id=i.id::text
      AND public.ue_case_domain_row_current(a.xmin) AND a.details @> jsonb_build_object('documentId',d.id::text,'versionId',v.id::text)) THEN
    RAISE EXCEPTION 'MEMBER_SUBMISSION_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';
  END IF;
  RETURN NULL;
END;
$member_retention$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_document_intakes_guard_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_document_transcript_revisions_guard_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_document_transcript_publications_guard_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.document_intakes_matter_immutable_v2() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_member_submission_retention_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_member_submission_genesis_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
DO $member_source_owner$ BEGIN IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL THEN
ALTER FUNCTION public.ue_document_intakes_guard_v2() OWNER TO ue_v2_owner;
ALTER FUNCTION public.ue_document_transcript_revisions_guard_v2() OWNER TO ue_v2_owner;
ALTER FUNCTION public.ue_document_transcript_publications_guard_v2() OWNER TO ue_v2_owner;
ALTER FUNCTION public.document_intakes_matter_immutable_v2() OWNER TO ue_v2_owner;
ALTER FUNCTION public.ue_member_submission_retention_guard() OWNER TO ue_v2_owner;
ALTER FUNCTION public.ue_member_submission_genesis_guard() OWNER TO ue_v2_owner;
END IF; END $member_source_owner$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS document_intakes_guard ON public.document_intakes;
--> statement-breakpoint
CREATE TRIGGER document_intakes_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_intakes FOR EACH ROW EXECUTE FUNCTION public.ue_document_intakes_guard_v2();
--> statement-breakpoint
DROP TRIGGER IF EXISTS document_intakes_matter_immutable ON public.document_intakes;
--> statement-breakpoint
CREATE TRIGGER document_intakes_matter_immutable BEFORE UPDATE ON public.document_intakes FOR EACH ROW EXECUTE FUNCTION public.document_intakes_matter_immutable_v2();
--> statement-breakpoint
DROP TRIGGER IF EXISTS document_transcript_revisions_guard ON public.document_transcript_revisions;
--> statement-breakpoint
CREATE TRIGGER document_transcript_revisions_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_transcript_revisions FOR EACH ROW EXECUTE FUNCTION public.ue_document_transcript_revisions_guard_v2();
--> statement-breakpoint
DROP TRIGGER IF EXISTS document_transcript_publications_guard ON public.document_transcript_publications;
--> statement-breakpoint
CREATE TRIGGER document_transcript_publications_guard BEFORE INSERT OR UPDATE OR DELETE ON public.document_transcript_publications FOR EACH ROW EXECUTE FUNCTION public.ue_document_transcript_publications_guard_v2();
--> statement-breakpoint
CREATE TRIGGER member_submission_retention BEFORE INSERT OR UPDATE OR DELETE ON public.documents FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_retention_guard();
--> statement-breakpoint
CREATE TRIGGER member_submission_retention BEFORE INSERT OR UPDATE OR DELETE ON public.document_versions FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_retention_guard();
--> statement-breakpoint
CREATE TRIGGER member_submission_retention BEFORE INSERT OR UPDATE OR DELETE ON public.document_links FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_retention_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER member_submission_document_genesis AFTER INSERT ON public.documents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_genesis_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER member_submission_intake_genesis AFTER UPDATE ON public.document_intakes DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_submission_genesis_guard();
