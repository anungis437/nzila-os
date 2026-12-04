-- PLATFORM_SQL 0115_support_grant_authority_closure
-- Preserving customer-consent access-control repair. Existing grants retain NULL provenance; no automatic approval qualification.
ALTER TABLE public.ue_support_access_grants ADD COLUMN authority_protocol_version smallint;
ALTER TABLE public.ue_support_access_grants ADD CONSTRAINT ue_support_access_authority_protocol CHECK(authority_protocol_version IS NULL OR authority_protocol_version=1);
--> statement-breakpoint
DO $support_grant_forward$ BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE (n.nspname='user_management' AND p.proname IN('auth_business_org_authorized','ue_authority_membership_rows')) OR (n.nspname='public' AND p.proname IN('ue_support_diagnostic_snapshot','ue_support_grant_audit_guard','ue_support_grant_audit_immutable','ue_case_domain_row_current'))) THEN RAISE EXCEPTION 'Partial support canonical installation requires reconciliation';END IF;
  EXECUTE $fresh_preimages$DO $grant_fresh_preimages$
 DECLARE expected jsonb:='[{"schema":"public","name":"ue_operational_incident_guard","signature":"public.ue_operational_incident_guard()","owner":"ue_v2_owner","bodyDigest":"591fc6d3e70e36034cb435c16c6217e323ec8cbe8abf3c882498eb8f40c70f88","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_support_grant_write_lock","signature":"public.ue_support_grant_write_lock()","owner":"ue_v2_owner","bodyDigest":"8a553b16f14a6fd050cf399c3c7c976bc8178ec398f025d9621a79fd1d0697b8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;
 BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Support exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Support exact function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Support exact function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Support exact source execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $grant_fresh_preimages$;$fresh_preimages$;
  -- Fresh-source declaration only: current post-auth registry must install the exact programme below before admission.
  RETURN;
 END IF;
 EXECUTE $support_grant_program$
-- BEGIN SUPPORT_GRANT_AUTHORITY_PROGRAM
DO $grant_preimages$
 DECLARE expected jsonb:='[{"schema":"public","name":"ue_operational_incident_guard","signature":"public.ue_operational_incident_guard()","owner":"ue_v2_owner","bodyDigest":"591fc6d3e70e36034cb435c16c6217e323ec8cbe8abf3c882498eb8f40c70f88","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_support_diagnostic_snapshot","signature":"public.ue_support_diagnostic_snapshot(uuid,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"7bae57e8b659b5b12e58db3f956a379fe274eabae79b1fc60831f218f954ab07","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["target_org","grant_id"],"argumentModes":null,"allArgumentTypes":["uuid","uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_support_grant_write_lock","signature":"public.ue_support_grant_write_lock()","owner":"ue_v2_owner","bodyDigest":"8a553b16f14a6fd050cf399c3c7c976bc8178ec398f025d9621a79fd1d0697b8","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"ue_authority_membership_rows","signature":"user_management.ue_authority_membership_rows(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"f7343c94d02090e677c46e5911adf1a157aa6e8e1b44f6387d543efd0bd51ce4","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"record","returnsSet":true,"argumentNames":["p_org","p_users","user_id","organization_id","role","member_active","user_active","lifecycle_state"],"argumentModes":["i","i","t","t","t","t","t","t"],"allArgumentTypes":["uuid","text[]","text","uuid","text","boolean","boolean","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_case_domain_row_current","signature":"public.ue_case_domain_row_current(xid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"4c8b95f65928162a5ddc571447f4ebd2807d613e1cb4b22ad49f8602ab8a1334","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_xmin"],"argumentModes":null,"allArgumentTypes":["xid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;
 BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Support exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Support exact function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Support exact function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Support exact source execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $grant_preimages$;
 DO $grant_prerequisites$ DECLARE t record;BEGIN
 IF current_user<>'ue_v2_owner' AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Protected support migration owner required';END IF;
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='nzila_auth_org_authority_reader' AND NOT(rolsuper OR rolcanlogin OR rolbypassrls OR rolinherit OR rolcreatedb OR rolcreaterole))
  OR NOT has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE') OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE')
  OR pg_has_role('union_eyes_runtime','nzila_auth_org_authority_reader','MEMBER') OR pg_has_role('union_eyes_system','nzila_auth_org_authority_reader','MEMBER') THEN RAISE EXCEPTION 'Bounded support purpose reader/owner required';END IF;
 IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN('ue_support_grant_audit_guard','ue_support_grant_audit_immutable')) THEN RAISE EXCEPTION 'Support grant authority must have an absent audit programme preimage';END IF;
 IF EXISTS(SELECT FROM pg_policy WHERE polname IN('ue_support_grant_runtime_authority','ue_support_grant_audit_reader')) OR EXISTS(SELECT FROM pg_trigger WHERE tgname IN('ue_support_grant_no_delete','ue_support_grant_atomic_audit','ue_support_grant_audit_immutable')) THEN RAISE EXCEPTION 'Partial support grant authority programme requires reconciliation';END IF;
 IF NOT EXISTS(SELECT FROM pg_attribute a WHERE a.attrelid='public.ue_support_access_grants'::regclass AND a.attname='authority_protocol_version' AND a.atttypid='smallint'::regtype AND NOT a.attnotnull AND NOT a.atthasdef AND NOT a.attisdropped) THEN RAISE EXCEPTION 'Exact nullable support provenance column required';END IF;
 IF EXISTS(SELECT FROM public.ue_support_access_grants WHERE authority_protocol_version IS NOT NULL) THEN RAISE EXCEPTION 'Retained support provenance cannot be promoted during installation';END IF;
 SELECT x.*,p.proname,n.nspname AS fn_schema INTO t FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace WHERE x.tgrelid='public.ue_support_access_grants'::regclass AND x.tgname='ue_support_grant_write_lock';
 IF NOT FOUND OR t.fn_schema<>'public' OR t.proname<>'ue_support_grant_write_lock' OR t.tgtype<>23 OR t.tgenabled<>'O' OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred OR t.tgqual IS NOT NULL OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL
  OR (SELECT count(*) FROM pg_trigger WHERE tgfoid='public.ue_support_grant_write_lock()'::regprocedure)<>1 THEN RAISE EXCEPTION 'Support exact original grant trigger attachment differs';END IF;
 END $grant_prerequisites$;
 -- BEGIN SUPPORT_GRANT_INSTALLATION
 DO $grant_owner_handoff$ DECLARE prior jsonb;BEGIN
 SELECT topology INTO prior FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') topology_source;
 IF prior IS NULL THEN RAISE EXCEPTION 'Declared support database/schema topology required';END IF;
 PERFORM set_config('ue.support_install_topology',prior::text,true);
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'GRANT CREATE ON SCHEMA public TO ue_v2_owner';END IF;
 END $grant_owner_handoff$;
 GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader;
 CREATE OR REPLACE FUNCTION public.ue_support_grant_write_lock() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $grant_write$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');at timestamptz;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'SUPPORT_GRANT_RETAINED' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||COALESCE(actor,''),0));
 IF actor IS NULL OR ((NEW.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin','president'])) OR (NEW.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['executive']))) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_SUPPORT_ADMINISTRATOR_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.support.grant:'||NEW.id::text,0));
 at:=clock_timestamp();
 IF NEW.status IN('requested','approved') AND ((NEW.created_at IS NOT NULL AND NOT isfinite(NEW.created_at)) OR (NEW.decided_at IS NOT NULL AND NOT isfinite(NEW.decided_at)) OR (NEW.expires_at IS NOT NULL AND NOT isfinite(NEW.expires_at))) THEN RAISE EXCEPTION 'FINITE_COHERENT_SUPPORT_WINDOW_REQUIRED' USING ERRCODE='23514';END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.authority_protocol_version IS NOT NULL OR NEW.status IS DISTINCT FROM 'requested' OR NEW.requested_by IS DISTINCT FROM actor
   OR NEW.grantee_user_id IS NULL OR length(btrim(NEW.grantee_user_id))=0 OR NEW.grantee_user_id=actor
   OR NEW.scope IS DISTINCT FROM 'read' OR NEW.purpose NOT IN('legacy_unspecified','operational_diagnostics')
   OR NEW.reason IS NULL OR length(btrim(NEW.reason))=0 OR NEW.duration_minutes NOT BETWEEN 1 AND 240
   OR NEW.decided_by IS NOT NULL OR NEW.decided_at IS NOT NULL OR NEW.decision_note IS NOT NULL OR NEW.expires_at IS NOT NULL
   OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'ACTOR_BOUND_SUPPORT_REQUEST_REQUIRED' USING ERRCODE='23514'; END IF;
  NEW.authority_protocol_version:=1;NEW.created_at:=at;NEW.updated_at:=at;RETURN NEW;
 END IF;
 IF (NEW.id,NEW.organization_id,NEW.grantee_user_id,NEW.requested_by,NEW.reason,NEW.scope,NEW.purpose,NEW.duration_minutes,NEW.created_at,NEW.authority_protocol_version)
  IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.grantee_user_id,OLD.requested_by,OLD.reason,OLD.scope,OLD.purpose,OLD.duration_minutes,OLD.created_at,OLD.authority_protocol_version)
  THEN RAISE EXCEPTION 'SUPPORT_REQUEST_IDENTITY_AND_PROVENANCE_IMMUTABLE' USING ERRCODE='23514'; END IF;
 IF OLD.status='requested' AND NEW.status IN('approved','denied') THEN
  IF actor IN(OLD.requested_by,OLD.grantee_user_id) OR NEW.decided_by IS DISTINCT FROM actor OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL
   THEN RAISE EXCEPTION 'DISTINCT_ACTUAL_SUPPORT_DECIDER_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NEW.status='approved' AND OLD.authority_protocol_version IS DISTINCT FROM 1 THEN RAISE EXCEPTION 'LEGACY_SUPPORT_REQUEST_REQUIRES_REISSUE' USING ERRCODE='42501'; END IF;
  NEW.decided_at:=at;NEW.expires_at:=CASE WHEN NEW.status='approved' THEN at+make_interval(mins=>OLD.duration_minutes) ELSE NULL END;
  IF NEW.status='approved' AND (NOT isfinite(NEW.created_at) OR NOT isfinite(NEW.decided_at) OR NOT isfinite(NEW.expires_at)
   OR NEW.decided_at<NEW.created_at OR NEW.expires_at<=NEW.decided_at OR OLD.duration_minutes NOT BETWEEN 1 AND 240)
   THEN RAISE EXCEPTION 'FINITE_COHERENT_SUPPORT_WINDOW_REQUIRED' USING ERRCODE='23514'; END IF;
 ELSIF OLD.status='approved' AND NEW.status='revoked' THEN
  IF NEW.revoked_by IS DISTINCT FROM actor OR (NEW.decided_by,NEW.decided_at,NEW.decision_note,NEW.expires_at)
   IS DISTINCT FROM (OLD.decided_by,OLD.decided_at,OLD.decision_note,OLD.expires_at) THEN RAISE EXCEPTION 'ACTOR_BOUND_SUPPORT_REVOCATION_REQUIRED' USING ERRCODE='23514'; END IF;
  -- Retained expired/nonfinite/unverified approvals can always be ended; their old provenance is never rewritten.
  NEW.revoked_at:=at;
 ELSE RAISE EXCEPTION 'SUPPORT_GRANT_TRANSITION_REFUSED' USING ERRCODE='23514';
 END IF;
 NEW.updated_at:=at;RETURN NEW;
END;
$grant_write$;
 ALTER FUNCTION public.ue_support_grant_write_lock() OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION public.ue_support_grant_write_lock() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 CREATE OR REPLACE FUNCTION public.ue_support_diagnostic_snapshot(target_org uuid,grant_id uuid) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $grant_read$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),''); g record;
  platform_org uuid:='00000000-0000-0000-0000-000000000000'; role_name text; snapshot jsonb;
  prior_case_org text:=current_setting('ue.case_domain_org',true); prior_people text:=current_setting('ue.case_domain_people',true);
  prior_support_org text:=current_setting('ue.support_target_org',true); prior_grant text:=current_setting('ue.support_grant',true);
BEGIN
 -- Principal ordering is shared with membership/mandate revocation. The real session must be bound to the platform organization.
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||COALESCE(actor,''),0));
 IF actor IS NULL OR user_management.auth_business_org_authorized(platform_org,NULL::text[]) IS NOT TRUE THEN
  RAISE EXCEPTION 'Verified platform organization session required' USING ERRCODE='42501'; END IF;
 SELECT role INTO role_name FROM user_management.ue_authority_membership_rows(platform_org,ARRAY[actor])
   WHERE user_id=actor AND member_active AND user_active AND lifecycle_state='active';
 -- These settings narrow the existing protected reader's rows; the real verified platform session and mandate below remain authority.
 PERFORM set_config('ue.case_domain_org',platform_org::text,true);
 PERFORM set_config('ue.case_domain_people',ARRAY[actor]::text,true);
 IF role_name IS DISTINCT FROM 'executive' AND NOT EXISTS (
  SELECT FROM public.ue_authority_mandates m WHERE m.organization_id=platform_org AND m.principal_user_id=actor
    AND m.kind='platform_staff' AND m.status='active' AND m.revoked_at IS NULL
    AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.expires_at>m.effective_at
    AND m.effective_at<=clock_timestamp() AND m.expires_at>clock_timestamp()
    AND 'platform.organization.manage'=ANY(m.powers)
    AND (NOT m.requires_acceptance OR EXISTS (SELECT FROM public.ue_authority_acceptances a
      WHERE a.organization_id=m.organization_id AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=actor AND isfinite(a.accepted_at) AND a.accepted_at<=clock_timestamp()))
 ) THEN RAISE EXCEPTION 'Live scoped platform mandate required' USING ERRCODE='42501'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.support.grant:'||grant_id::text,0));
 PERFORM set_config('ue.support_target_org',target_org::text,true);
 PERFORM set_config('ue.support_grant',grant_id::text,true);
 SELECT id,scope,purpose,status,revoked_at,expires_at,created_at,decided_at,duration_minutes,authority_protocol_version INTO g FROM public.ue_support_access_grants WHERE id=grant_id AND organization_id=target_org AND grantee_user_id=actor;
 IF NOT FOUND OR g.authority_protocol_version IS DISTINCT FROM 1 OR g.purpose<>'operational_diagnostics' OR g.scope<>'read' OR g.status<>'approved'
    OR g.revoked_at IS NOT NULL OR g.expires_at IS NULL OR g.decided_at IS NULL
    OR NOT isfinite(g.created_at) OR NOT isfinite(g.decided_at) OR NOT isfinite(g.expires_at)
    OR g.decided_at<g.created_at OR g.expires_at<=g.decided_at OR g.duration_minutes NOT BETWEEN 1 AND 240
    OR g.expires_at>g.decided_at+make_interval(mins=>g.duration_minutes) OR g.expires_at<=clock_timestamp() THEN
  RAISE EXCEPTION 'Live purpose-specific support grant required' USING ERRCODE='42501'; END IF;
 -- Only aggregate transport states. No arbitrary SQL, identifiers, member/case content, error payloads, or healthy inference.
 SELECT COALESCE(jsonb_object_agg(status,n),'{}'::jsonb) INTO snapshot FROM (
   SELECT CASE WHEN status::text IN ('pending','processing','completed','failed','partial','cancelled','queued','running','success')
      THEN status::text ELSE 'unrecognized' END AS status,count(*) AS n
    FROM public.ingestion_batches WHERE organization_id=target_org GROUP BY 1
 ) counts;
 IF g.expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'Support grant expired during observation' USING ERRCODE='42501'; END IF;
 snapshot:=jsonb_build_object('organizationId',target_org,'grantId',grant_id,'purpose','operational_diagnostics',
   'expiresAt',g.expires_at,'observedAt',clock_timestamp(),'ingestionBatchStates',snapshot,'serviceHealth','not_assessed');
 PERFORM set_config('ue.case_domain_org',COALESCE(prior_case_org,''),true);
 PERFORM set_config('ue.case_domain_people',COALESCE(prior_people,''),true);
 PERFORM set_config('ue.support_target_org',COALESCE(prior_support_org,''),true);
 PERFORM set_config('ue.support_grant',COALESCE(prior_grant,''),true);
 RETURN snapshot;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',COALESCE(prior_case_org,''),true);
 PERFORM set_config('ue.case_domain_people',COALESCE(prior_people,''),true);
 PERFORM set_config('ue.support_target_org',COALESCE(prior_support_org,''),true);
 PERFORM set_config('ue.support_grant',COALESCE(prior_grant,''),true);
 RAISE;
END $grant_read$;
 ALTER FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) TO union_eyes_runtime;
 CREATE FUNCTION public.ue_support_grant_audit_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $grant_audit$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');expected_action text;
 prior_org text:=current_setting('ue.support_target_org',true);prior_grant text:=current_setting('ue.support_grant',true);
BEGIN
 IF actor IS NULL OR ((NEW.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin','president'])) OR (NEW.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['executive']))) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_SUPPORT_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 expected_action:=CASE WHEN TG_OP='INSERT' THEN 'support_access.requested' WHEN NEW.status='approved' THEN 'support_access.approved' WHEN NEW.status='denied' THEN 'support_access.denied' WHEN NEW.status='revoked' THEN 'support_access.revoked' ELSE NULL END;
 IF expected_action IS NULL OR (TG_OP='INSERT' AND NEW.requested_by IS DISTINCT FROM actor)
  OR (TG_OP='UPDATE' AND NEW.status IN('approved','denied') AND NEW.decided_by IS DISTINCT FROM actor)
  OR (TG_OP='UPDATE' AND NEW.status='revoked' AND NEW.revoked_by IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'ACTUAL_SUPPORT_TRANSITION_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ue.support_target_org',NEW.organization_id::text,true);PERFORM set_config('ue.support_grant',NEW.id::text,true);
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_type='ue_support_access_grants' AND a.resource_id=NEW.id::text
  AND a.action=expected_action AND a.user_id=actor AND public.ue_case_domain_row_current(a.xmin) AND isfinite(a.created_at) AND a.created_at>=NEW.updated_at
  AND a.content_hash IS NOT NULL AND (NEW.status='denied' OR a.details->>'outcome' IS DISTINCT FROM 'failure')
  AND a.details->>'granteeUserId'=NEW.grantee_user_id
  AND CASE WHEN TG_OP='INSERT' THEN a.details->>'scope'=NEW.scope AND a.details->>'purpose'=NEW.purpose AND a.details->>'durationMinutes'=NEW.duration_minutes::text
   WHEN NEW.status IN('approved','denied') THEN a.details->>'requestedBy'=NEW.requested_by AND a.details->>'durationMinutes'=NEW.duration_minutes::text
   ELSE a.details->>'requestedBy'=NEW.requested_by END) THEN RAISE EXCEPTION 'SUPPORT_GRANT_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 PERFORM set_config('ue.support_target_org',COALESCE(prior_org,''),true);PERFORM set_config('ue.support_grant',COALESCE(prior_grant,''),true);RETURN NULL;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.support_target_org',COALESCE(prior_org,''),true);PERFORM set_config('ue.support_grant',COALESCE(prior_grant,''),true);RAISE;
END;
$grant_audit$;
 ALTER FUNCTION public.ue_support_grant_audit_guard() OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_support_grant_audit_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_support_grant_audit_guard() TO ue_v2_owner;
 CREATE FUNCTION public.ue_support_grant_audit_immutable() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $grant_immutable$
BEGIN
 IF OLD.resource_type='ue_support_access_grants' OR (TG_OP='UPDATE' AND NEW.resource_type='ue_support_access_grants')
  THEN RAISE EXCEPTION 'SUPPORT_GRANT_AUDIT_IMMUTABLE' USING ERRCODE='23000'; END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;RETURN NEW;
END;
$grant_immutable$;
 ALTER FUNCTION public.ue_support_grant_audit_immutable() OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION public.ue_support_grant_audit_immutable() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT SELECT(authority_protocol_version,created_at,decided_at,duration_minutes,expires_at,grantee_user_id,id,organization_id,purpose,revoked_at,scope,status) ON public.ue_support_access_grants TO nzila_auth_org_authority_reader;
 GRANT SELECT(organization_id,user_id,action,resource_type,resource_id,details,created_at,content_hash,xmin) ON public.audit_logs TO nzila_auth_org_authority_reader;
 REVOKE SELECT ON public.ue_support_access_grants FROM union_eyes_system;
 GRANT SELECT(authority_protocol_version,created_at,decided_at,duration_minutes,expires_at,grantee_user_id,id,organization_id,purpose,revoked_at,scope,status) ON public.ue_support_access_grants TO union_eyes_system;
 CREATE POLICY ue_support_grant_runtime_authority ON public.ue_support_access_grants AS RESTRICTIVE FOR ALL TO union_eyes_runtime USING (((organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(organization_id,ARRAY['admin','president'])) OR (organization_id='00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(organization_id,ARRAY['executive'])))) WITH CHECK (((organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(organization_id,ARRAY['admin','president'])) OR (organization_id='00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(organization_id,ARRAY['executive']))));
CREATE POLICY ue_support_grant_audit_reader ON public.audit_logs AS PERMISSIVE FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.support_target_org',true),'') AND resource_type='ue_support_access_grants' AND resource_id=NULLIF(current_setting('ue.support_grant',true),''));
 CREATE TRIGGER ue_support_grant_no_delete BEFORE DELETE ON public.ue_support_access_grants FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_write_lock();
 CREATE CONSTRAINT TRIGGER ue_support_grant_atomic_audit AFTER INSERT OR UPDATE ON public.ue_support_access_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_audit_guard();
 CREATE TRIGGER ue_support_grant_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_audit_immutable();
 REVOKE CREATE ON SCHEMA public FROM nzila_auth_org_authority_reader;
 DO $grant_owner_restore$ DECLARE prior jsonb:=NULLIF(current_setting('ue.support_install_topology',true),'')::jsonb;actual jsonb;BEGIN
 IF prior IS NULL THEN RAISE EXCEPTION 'Exact support installer topology preimage required';END IF;
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ue_v2_owner';END IF;
 SELECT topology INTO actual FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable) ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') topology_source;
 IF actual IS DISTINCT FROM prior THEN RAISE EXCEPTION 'Support installer database/schema owner/expanded ACL topology changed';END IF;
 IF has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Support private reader CREATE was not revoked';END IF;
 PERFORM set_config('ue.support_install_topology','',true);
 END $grant_owner_restore$;
 -- END SUPPORT_GRANT_INSTALLATION
 DO $grant_postimages$
 DECLARE expected jsonb:='[{"schema":"public","name":"ue_operational_incident_guard","signature":"public.ue_operational_incident_guard()","owner":"ue_v2_owner","bodyDigest":"591fc6d3e70e36034cb435c16c6217e323ec8cbe8abf3c882498eb8f40c70f88","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"ue_authority_membership_rows","signature":"user_management.ue_authority_membership_rows(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"f7343c94d02090e677c46e5911adf1a157aa6e8e1b44f6387d543efd0bd51ce4","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"record","returnsSet":true,"argumentNames":["p_org","p_users","user_id","organization_id","role","member_active","user_active","lifecycle_state"],"argumentModes":["i","i","t","t","t","t","t","t"],"allArgumentTypes":["uuid","text[]","text","uuid","text","boolean","boolean","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_case_domain_row_current","signature":"public.ue_case_domain_row_current(xid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"4c8b95f65928162a5ddc571447f4ebd2807d613e1cb4b22ad49f8602ab8a1334","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_xmin"],"argumentModes":null,"allArgumentTypes":["xid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_support_grant_write_lock","signature":"public.ue_support_grant_write_lock()","owner":"ue_v2_owner","bodyDigest":"10718a2c306f4104caddf5639606074ef4031bf4eebcb121142e87167518483b","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_support_diagnostic_snapshot","signature":"public.ue_support_diagnostic_snapshot(uuid,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"87e6f52c3f370e11abb656bf92bab3c1d7e1c2ff1ef53ecc6602ff8faa8620f9","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["target_org","grant_id"],"argumentModes":null,"allArgumentTypes":["uuid","uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_support_grant_audit_guard","signature":"public.ue_support_grant_audit_guard()","owner":"nzila_auth_org_authority_reader","bodyDigest":"5491bf0077b265181c3b1bd38fdba5309bf21d9ba4ceefbc89f667dd7a32f4a6","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_support_grant_audit_immutable","signature":"public.ue_support_grant_audit_immutable()","owner":"ue_v2_owner","bodyDigest":"5b7a98b29b85442d1d606a14790bb8a63d29a5902c78667b67e48bcb9b08f7c7","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;
 BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Support exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Support exact function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Support exact function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Support exact source execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $grant_postimages$;
-- END SUPPORT_GRANT_AUTHORITY_PROGRAM
$support_grant_program$;
END $support_grant_forward$;
