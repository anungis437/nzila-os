-- PLATFORM_SQL 0106_retained_evidence_guard_convergence
-- Reviewed exact source metadata convergence; legacy preanchor remains unchanged.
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
DO $retained_relations$ DECLARE item text; BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN RETURN; END IF;
 FOREACH item IN ARRAY ARRAY['employers','grievances','organization_members','rbac_audit_log','signature_documents']::text[] LOOP
  IF NOT EXISTS(SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=item AND c.relkind='r' AND c.relrowsecurity AND c.relforcerowsecurity AND pg_get_userbyid(c.relowner) IN (current_user,'ue_v2_owner')) THEN RAISE EXCEPTION 'Retained source table owner/RLS prerequisite differs: %',item; END IF;
 END LOOP;
END $retained_relations$;
--> statement-breakpoint
DO $member_source_functions$
DECLARE expected jsonb:='[{"name":"rbac_audit_log_append_only","body":"\nBEGIN\n  IF TG_OP IN (''DELETE'', ''TRUNCATE'') THEN\n    RAISE EXCEPTION ''rbac_audit_log is append-only: rows are never deleted'' USING ERRCODE = ''restrict_violation'';\n  END IF;\n  IF OLD.reviewed_at IS NOT NULL THEN\n    RAISE EXCEPTION ''rbac_audit_log is append-only: a recorded review is never changed'' USING ERRCODE = ''restrict_violation'';\n  END IF;\n  IF (to_jsonb(OLD) - ''reviewed_at'' - ''reviewed_by'' - ''review_notes'') IS DISTINCT FROM (to_jsonb(NEW) - ''reviewed_at'' - ''reviewed_by'' - ''review_notes'') THEN\n    RAISE EXCEPTION ''rbac_audit_log is append-only: only the review columns may change'' USING ERRCODE = ''restrict_violation'';\n  END IF;\n  RETURN NEW;\nEND\n","sha256":"d53ed7ea4906a07f7ff8e9f78a9f1e3089efc99443c421722767377059cff8f8"},{"name":"ue_demo_seed_provenance_immutable","body":"\nBEGIN\n  IF OLD.demo_seed_id IS DISTINCT FROM NEW.demo_seed_id THEN\n    RAISE EXCEPTION ''demo seed provenance is immutable'' USING ERRCODE = ''check_violation'';\n  END IF;\n  RETURN NEW;\nEND ","sha256":"740f08827dd13b5910b84f36700c15fa310c032f303cf26c03ba2c9d9d1fa9a0"},{"name":"ue_signature_documents_ack_guard","body":"\nBEGIN\n  IF OLD.provider_acknowledged_at IS NOT NULL\n     AND NEW.provider_acknowledged_at IS DISTINCT FROM OLD.provider_acknowledged_at THEN\n    RAISE EXCEPTION ''a provider acknowledgment timestamp is immutable once recorded'' USING ERRCODE = ''23000'';\n  END IF;\n  RETURN NEW;\nEND ","sha256":"75cb21a79bd4cffdc49becbcc5b483ff3c9cf7ad6fa41d0c8c4f97495a282341"}]'::jsonb; item jsonb; f record; canonical boolean; original boolean; quarantined boolean; canonical_anchor boolean;
BEGIN
  canonical_anchor:=to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL;
  IF NOT canonical_anchor THEN RETURN; END IF;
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
      NULL; -- exact absent function may be source-created only after every preimage has passed
    END IF;

  END LOOP;
END $member_source_functions$;
--> statement-breakpoint
DO $retained_trigger_preimages$
DECLARE expected jsonb:='[{"table":"rbac_audit_log","name":"rbac_audit_log_append_only","function":"rbac_audit_log_append_only","tgtype":27,"definition":"CREATE TRIGGER rbac_audit_log_append_only BEFORE UPDATE OR DELETE ON public.rbac_audit_log FOR EACH ROW EXECUTE FUNCTION public.rbac_audit_log_append_only()","deferrable":false,"deferred":false},{"table":"rbac_audit_log","name":"rbac_audit_log_no_truncate","function":"rbac_audit_log_append_only","tgtype":34,"definition":"CREATE TRIGGER rbac_audit_log_no_truncate BEFORE TRUNCATE ON public.rbac_audit_log FOR EACH STATEMENT EXECUTE FUNCTION public.rbac_audit_log_append_only()","deferrable":false,"deferred":false},{"table":"grievances","name":"grievances_demo_seed_immutable","function":"ue_demo_seed_provenance_immutable","tgtype":19,"definition":"CREATE TRIGGER grievances_demo_seed_immutable BEFORE UPDATE ON public.grievances FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()","deferrable":false,"deferred":false},{"table":"employers","name":"employers_demo_seed_immutable","function":"ue_demo_seed_provenance_immutable","tgtype":19,"definition":"CREATE TRIGGER employers_demo_seed_immutable BEFORE UPDATE ON public.employers FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()","deferrable":false,"deferred":false},{"table":"organization_members","name":"organization_members_demo_seed_immutable","function":"ue_demo_seed_provenance_immutable","tgtype":19,"definition":"CREATE TRIGGER organization_members_demo_seed_immutable BEFORE UPDATE ON public.organization_members FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()","deferrable":false,"deferred":false},{"table":"signature_documents","name":"signature_documents_ack_guard","function":"ue_signature_documents_ack_guard","tgtype":19,"definition":"CREATE TRIGGER signature_documents_ack_guard BEFORE UPDATE ON public.signature_documents FOR EACH ROW EXECUTE FUNCTION public.ue_signature_documents_ack_guard()","deferrable":false,"deferred":false}]'::jsonb; item jsonb; t record;
BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN RETURN; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  SELECT x.*,p.proname,n.nspname AS function_schema INTO t FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE x.tgrelid=to_regclass('public.'||(item->>'table')) AND x.tgname=item->>'name';
  IF FOUND AND (t.proname IS DISTINCT FROM item->>'function' OR t.function_schema<>'public' OR t.tgtype<>(item->>'tgtype')::integer OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable IS DISTINCT FROM (item->>'deferrable')::boolean OR t.tginitdeferred IS DISTINCT FROM (item->>'deferred')::boolean OR t.tgenabled<>'O' OR t.tgqual IS NOT NULL OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL) THEN RAISE EXCEPTION 'Retained trigger preimage differs: %.%',item->>'table',item->>'name'; END IF;
 END LOOP;
END $retained_trigger_preimages$;
--> statement-breakpoint
DO $retained_check_preimages$
DECLARE expected jsonb:='[{"table_name":"signature_documents","name":"signature_documents_provider_ack_ck","type":"c","definition":"CHECK (((provider_acknowledged_at IS NULL) OR ((provider_envelope_id IS NOT NULL) AND ((provider)::text <> ''internal''::text))))"}]'::jsonb; item jsonb; actual record; wanted text; temporary_name text:='ue_retained_expected_check';
BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN RETURN; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF item->>'type'<>'c' THEN RAISE EXCEPTION 'Unreviewed retained constraint type'; END IF;
  SELECT x.contype,x.convalidated,pg_get_constraintdef(x.oid) AS definition INTO actual FROM pg_constraint x WHERE x.conrelid=to_regclass('public.'||(item->>'table_name')) AND x.conname=item->>'name';
  IF FOUND THEN
   IF actual.contype<>'c' OR NOT actual.convalidated THEN RAISE EXCEPTION 'Retained CHECK kind/validation differs'; END IF;
   IF EXISTS(SELECT FROM pg_constraint WHERE conrelid=to_regclass('public.'||(item->>'table_name')) AND conname=temporary_name) THEN RAISE EXCEPTION 'Unexpected retained comparison constraint'; END IF;
   EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s NOT VALID',item->>'table_name',temporary_name,item->>'definition');
   SELECT regexp_replace(pg_get_constraintdef(x.oid),' NOT VALID$','') INTO wanted FROM pg_constraint x WHERE x.conrelid=to_regclass('public.'||(item->>'table_name')) AND x.conname=temporary_name;
   EXECUTE format('ALTER TABLE public.%I DROP CONSTRAINT %I',item->>'table_name',temporary_name);
   IF actual.definition IS DISTINCT FROM wanted THEN RAISE EXCEPTION 'Retained CHECK expression differs'; END IF;
  END IF;
 END LOOP;
END $retained_check_preimages$;
--> statement-breakpoint
DO $retained_source_apply$
DECLARE functions jsonb:='[{"name":"rbac_audit_log_append_only","body":"\nBEGIN\n  IF TG_OP IN (''DELETE'', ''TRUNCATE'') THEN\n    RAISE EXCEPTION ''rbac_audit_log is append-only: rows are never deleted'' USING ERRCODE = ''restrict_violation'';\n  END IF;\n  IF OLD.reviewed_at IS NOT NULL THEN\n    RAISE EXCEPTION ''rbac_audit_log is append-only: a recorded review is never changed'' USING ERRCODE = ''restrict_violation'';\n  END IF;\n  IF (to_jsonb(OLD) - ''reviewed_at'' - ''reviewed_by'' - ''review_notes'') IS DISTINCT FROM (to_jsonb(NEW) - ''reviewed_at'' - ''reviewed_by'' - ''review_notes'') THEN\n    RAISE EXCEPTION ''rbac_audit_log is append-only: only the review columns may change'' USING ERRCODE = ''restrict_violation'';\n  END IF;\n  RETURN NEW;\nEND\n","sha256":"d53ed7ea4906a07f7ff8e9f78a9f1e3089efc99443c421722767377059cff8f8"},{"name":"ue_demo_seed_provenance_immutable","body":"\nBEGIN\n  IF OLD.demo_seed_id IS DISTINCT FROM NEW.demo_seed_id THEN\n    RAISE EXCEPTION ''demo seed provenance is immutable'' USING ERRCODE = ''check_violation'';\n  END IF;\n  RETURN NEW;\nEND ","sha256":"740f08827dd13b5910b84f36700c15fa310c032f303cf26c03ba2c9d9d1fa9a0"},{"name":"ue_signature_documents_ack_guard","body":"\nBEGIN\n  IF OLD.provider_acknowledged_at IS NOT NULL\n     AND NEW.provider_acknowledged_at IS DISTINCT FROM OLD.provider_acknowledged_at THEN\n    RAISE EXCEPTION ''a provider acknowledgment timestamp is immutable once recorded'' USING ERRCODE = ''23000'';\n  END IF;\n  RETURN NEW;\nEND ","sha256":"75cb21a79bd4cffdc49becbcc5b483ff3c9cf7ad6fa41d0c8c4f97495a282341"}]'::jsonb; triggers jsonb:='[{"table":"rbac_audit_log","name":"rbac_audit_log_append_only","function":"rbac_audit_log_append_only","tgtype":27,"definition":"CREATE TRIGGER rbac_audit_log_append_only BEFORE UPDATE OR DELETE ON public.rbac_audit_log FOR EACH ROW EXECUTE FUNCTION public.rbac_audit_log_append_only()","deferrable":false,"deferred":false},{"table":"rbac_audit_log","name":"rbac_audit_log_no_truncate","function":"rbac_audit_log_append_only","tgtype":34,"definition":"CREATE TRIGGER rbac_audit_log_no_truncate BEFORE TRUNCATE ON public.rbac_audit_log FOR EACH STATEMENT EXECUTE FUNCTION public.rbac_audit_log_append_only()","deferrable":false,"deferred":false},{"table":"grievances","name":"grievances_demo_seed_immutable","function":"ue_demo_seed_provenance_immutable","tgtype":19,"definition":"CREATE TRIGGER grievances_demo_seed_immutable BEFORE UPDATE ON public.grievances FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()","deferrable":false,"deferred":false},{"table":"employers","name":"employers_demo_seed_immutable","function":"ue_demo_seed_provenance_immutable","tgtype":19,"definition":"CREATE TRIGGER employers_demo_seed_immutable BEFORE UPDATE ON public.employers FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()","deferrable":false,"deferred":false},{"table":"organization_members","name":"organization_members_demo_seed_immutable","function":"ue_demo_seed_provenance_immutable","tgtype":19,"definition":"CREATE TRIGGER organization_members_demo_seed_immutable BEFORE UPDATE ON public.organization_members FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()","deferrable":false,"deferred":false},{"table":"signature_documents","name":"signature_documents_ack_guard","function":"ue_signature_documents_ack_guard","tgtype":19,"definition":"CREATE TRIGGER signature_documents_ack_guard BEFORE UPDATE ON public.signature_documents FOR EACH ROW EXECUTE FUNCTION public.ue_signature_documents_ack_guard()","deferrable":false,"deferred":false}]'::jsonb; constraints jsonb:='[{"table_name":"signature_documents","name":"signature_documents_provider_ack_ck","type":"c","definition":"CHECK (((provider_acknowledged_at IS NULL) OR ((provider_envelope_id IS NOT NULL) AND ((provider)::text <> ''internal''::text))))"}]'::jsonb; item jsonb;
BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN RETURN; END IF;
 FOR item IN SELECT value FROM jsonb_array_elements(functions) LOOP
  IF to_regprocedure('public.'||(item->>'name')||'()') IS NULL THEN EXECUTE format('CREATE FUNCTION public.%I() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS %L',item->>'name',item->>'body'); END IF;
  EXECUTE format('ALTER FUNCTION public.%I() SET search_path=pg_catalog,public',item->>'name');
  EXECUTE format('REVOKE ALL ON FUNCTION public.%I() FROM PUBLIC,union_eyes_runtime,union_eyes_system',item->>'name');
  EXECUTE format('ALTER FUNCTION public.%I() OWNER TO ue_v2_owner',item->>'name');
 END LOOP;
 FOR item IN SELECT value FROM jsonb_array_elements(triggers) LOOP
  IF NOT EXISTS(SELECT FROM pg_trigger t WHERE t.tgrelid=to_regclass('public.'||(item->>'table')) AND t.tgname=item->>'name') THEN EXECUTE item->>'definition'; END IF;
 END LOOP;
 FOR item IN SELECT value FROM jsonb_array_elements(constraints) LOOP
  IF NOT EXISTS(SELECT FROM pg_constraint c WHERE c.conrelid=to_regclass('public.'||(item->>'table_name')) AND c.conname=item->>'name') THEN EXECUTE format('ALTER TABLE public.%I ADD CONSTRAINT %I %s',item->>'table_name',item->>'name',item->>'definition'); END IF;
 END LOOP;
END $retained_source_apply$;
