-- PLATFORM_SQL 0109_operational_controls
-- Prospective operational product increment. Apply only through the canonical preserving installer after registration.
-- Existing support grants remain explicitly unscoped and confer no diagnostic access.
ALTER TABLE public.ue_support_access_grants ADD COLUMN purpose varchar(40) NOT NULL DEFAULT 'legacy_unspecified';
ALTER TABLE public.ue_support_access_grants ADD CONSTRAINT ue_support_access_purpose CHECK (purpose IN ('legacy_unspecified','operational_diagnostics'));
--> statement-breakpoint
CREATE FUNCTION public.ue_support_grant_write_lock() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $ops_grant_lock$
BEGIN
 IF TG_OP='UPDATE' THEN
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.support.grant:'||OLD.id::text,0));
 IF NEW.id IS DISTINCT FROM OLD.id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
    OR NEW.grantee_user_id IS DISTINCT FROM OLD.grantee_user_id OR NEW.purpose IS DISTINCT FROM OLD.purpose
    OR NEW.scope IS DISTINCT FROM OLD.scope THEN RAISE EXCEPTION 'Support grant scope and identity are immutable' USING ERRCODE='23514'; END IF;
 ELSE PERFORM pg_advisory_xact_lock(hashtextextended('ue.support.grant:'||NEW.id::text,0)); END IF;
 -- Existing duration contract only; a requested or approved observation window cannot be infinite or inverted.
 IF NEW.status IN ('requested','approved') AND (NOT isfinite(NEW.created_at)
   OR (NEW.decided_at IS NOT NULL AND NOT isfinite(NEW.decided_at))
   OR (NEW.expires_at IS NOT NULL AND NOT isfinite(NEW.expires_at))
   OR (NEW.status='approved' AND (NEW.decided_at IS NULL OR NEW.expires_at IS NULL
     OR NEW.decided_at<NEW.created_at OR NEW.expires_at<=NEW.decided_at
     OR NEW.duration_minutes NOT BETWEEN 1 AND 240 OR NEW.expires_at>NEW.decided_at+make_interval(mins=>NEW.duration_minutes)))) THEN
   RAISE EXCEPTION 'Support grant requires a finite coherent existing-duration window' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $ops_grant_lock$;
REVOKE ALL ON FUNCTION public.ue_support_grant_write_lock() FROM PUBLIC;
ALTER FUNCTION public.ue_support_grant_write_lock() OWNER TO ue_v2_owner;
CREATE TRIGGER ue_support_grant_write_lock BEFORE INSERT OR UPDATE ON public.ue_support_access_grants FOR EACH ROW EXECUTE FUNCTION public.ue_support_grant_write_lock();
--> statement-breakpoint
CREATE TABLE public.ue_operational_incidents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES public.organizations(id),
 kind text NOT NULL CHECK (kind IN ('operational','privacy')), summary varchar(500) NOT NULL CHECK (length(btrim(summary)) BETWEEN 10 AND 500),
 severity text NOT NULL CHECK (severity IN ('low','medium','high','critical')),
 owner_user_id text NOT NULL, created_by text NOT NULL,
 status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','contained','remediated','closed')),
 version integer NOT NULL DEFAULT 1 CHECK (version>0), client_request_id uuid NOT NULL,
 request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
 remediation_evidence varchar(2000), privacy_review jsonb,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 UNIQUE(organization_id,client_request_id),
 CONSTRAINT ue_operational_incidents_remediation_check CHECK (status NOT IN ('remediated','closed') OR COALESCE(length(btrim(remediation_evidence))>=10,false)),
 CONSTRAINT ue_operational_incidents_privacy_only_check CHECK (kind='privacy' OR privacy_review IS NULL),
 CONSTRAINT ue_operational_incidents_privacy_close_check CHECK (status<>'closed' OR kind<>'privacy' OR COALESCE(privacy_review->>'decision'='notification_not_required',false))
);
CREATE INDEX ue_operational_incidents_org_status ON public.ue_operational_incidents(organization_id,status,created_at);
--> statement-breakpoint
CREATE FUNCTION public.ue_operational_incident_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $ops_incident_guard$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Operational incident evidence is retained' USING ERRCODE='23514'; END IF;
 IF (NEW.id,NEW.organization_id,NEW.kind,NEW.summary,NEW.severity,NEW.created_by,NEW.client_request_id,NEW.request_hash,NEW.created_at)
    IS DISTINCT FROM (OLD.id,OLD.organization_id,OLD.kind,OLD.summary,OLD.severity,OLD.created_by,OLD.client_request_id,OLD.request_hash,OLD.created_at)
 THEN RAISE EXCEPTION 'Operational incident identity and original report are immutable' USING ERRCODE='23514'; END IF;
 IF OLD.status='closed' OR NEW.version<>OLD.version+1 THEN RAISE EXCEPTION 'Closed incidents are retained and versions advance once' USING ERRCODE='23514'; END IF;
 IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
  IF (NEW.status,NEW.remediation_evidence,NEW.privacy_review) IS DISTINCT FROM (OLD.status,OLD.remediation_evidence,OLD.privacy_review) THEN
   RAISE EXCEPTION 'Ownership transfer cannot also change incident findings' USING ERRCODE='23514'; END IF;
 ELSE
  IF OLD.owner_user_id IS DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'') THEN
   RAISE EXCEPTION 'Only the accountable owner may record incident findings' USING ERRCODE='42501'; END IF;
  IF NEW.status IS DISTINCT FROM OLD.status AND NOT ((OLD.status='open' AND NEW.status='contained') OR (OLD.status='contained' AND NEW.status='remediated') OR (OLD.status='remediated' AND NEW.status='closed')) THEN
   RAISE EXCEPTION 'Operational incident state transition refused' USING ERRCODE='23514'; END IF;
  IF NEW.remediation_evidence IS DISTINCT FROM OLD.remediation_evidence AND NOT(OLD.status='contained' AND NEW.status='remediated') THEN
   RAISE EXCEPTION 'Remediation evidence is recorded at remediation' USING ERRCODE='23514'; END IF;
  IF NEW.privacy_review IS DISTINCT FROM OLD.privacy_review AND (NEW.kind<>'privacy' OR NEW.status<>OLD.status
    OR jsonb_typeof(NEW.privacy_review) IS DISTINCT FROM 'object' OR NEW.privacy_review->>'reviewerUserId' IS DISTINCT FROM OLD.owner_user_id
    OR COALESCE(NEW.privacy_review->>'decision' NOT IN ('notification_required','notification_not_required','undetermined'),true)
    OR COALESCE(length(btrim(NEW.privacy_review->>'applicableLaw')),0)<3 OR COALESCE(length(btrim(NEW.privacy_review->>'evidence')),0)<10) THEN
   RAISE EXCEPTION 'Privacy review must preserve its accountable human basis' USING ERRCODE='23514'; END IF;
 END IF;
 NEW.updated_at:=clock_timestamp();
 RETURN NEW;
END $ops_incident_guard$;
REVOKE ALL ON FUNCTION public.ue_operational_incident_guard() FROM PUBLIC;
ALTER FUNCTION public.ue_operational_incident_guard() OWNER TO ue_v2_owner;
CREATE TRIGGER ue_operational_incident_guard BEFORE UPDATE OR DELETE ON public.ue_operational_incidents FOR EACH ROW EXECUTE FUNCTION public.ue_operational_incident_guard();

--> statement-breakpoint
-- BEGIN OPERATIONAL_DIAGNOSTIC_AUTHORITY_PROGRAM
-- This is an existing purpose-reader role, rather than SYSTEM execution or customer impersonation.
-- The reader has no login and is not granted to runtime. Only the definer below exposes the aggregate projection.
DO $ops_prerequisites$ BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL
    OR to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NULL THEN
  RAISE EXCEPTION 'Operational diagnostics requires canonical authenticated authority readers'; END IF;
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='nzila_auth_org_authority_reader' AND NOT (rolcanlogin OR rolsuper OR rolbypassrls OR rolinherit OR rolcreatedb OR rolcreaterole)) THEN
  RAISE EXCEPTION 'Operational diagnostics purpose reader role shape differs'; END IF;
 IF to_regprocedure('public.ue_support_diagnostic_snapshot(uuid,uuid)') IS NOT NULL OR EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_support_diagnostic_snapshot') THEN
  RAISE EXCEPTION 'Operational diagnostics function preimage is not absent'; END IF;
END $ops_prerequisites$;
--> statement-breakpoint
DO $ops_helper_profiles$
DECLARE expected jsonb:='[{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"ue_authority_membership_rows","signature":"user_management.ue_authority_membership_rows(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"f7343c94d02090e677c46e5911adf1a157aa6e8e1b44f6387d543efd0bd51ce4","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"record","returnsSet":true,"argumentNames":["p_org","p_users","user_id","organization_id","role","member_active","user_active","lifecycle_state"],"argumentModes":["i","i","t","t","t","t","t","t"],"allArgumentTypes":["uuid","text[]","text","uuid","text","boolean","boolean","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}]'::jsonb; item jsonb; f record; actual jsonb; observed_acl jsonb;
BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
   RAISE EXCEPTION 'Operational canonical helper overload source differs: %',item->>'signature'; END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Operational canonical helper absent: %',item->>'signature'; END IF;
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb)
    INTO observed_acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  actual:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),
   'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,
   'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
   'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(x,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) x)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  IF actual IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(observed_acl)<>jsonb_array_length(item->'executeAcl')
     OR NOT(observed_acl @> (item->'executeAcl') AND (item->'executeAcl') @> observed_acl) THEN
   RAISE EXCEPTION 'Operational canonical helper exact body/metadata/ACL source differs: %',item->>'signature'; END IF;
 END LOOP;
END $ops_helper_profiles$;
--> statement-breakpoint
GRANT SELECT(id,organization_id,grantee_user_id,scope,purpose,status,revoked_at,expires_at,created_at,decided_at,duration_minutes) ON public.ue_support_access_grants TO nzila_auth_org_authority_reader;
GRANT SELECT(organization_id,status) ON public.ingestion_batches TO nzila_auth_org_authority_reader;
CREATE POLICY ue_support_access_diagnostic_reader ON public.ue_support_access_grants FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.support_target_org',true),'') AND id::text=NULLIF(current_setting('ue.support_grant',true),'') AND grantee_user_id=NULLIF(current_setting('app.current_user_id',true),''));
CREATE POLICY ue_ingestion_diagnostic_reader ON public.ingestion_batches FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.support_target_org',true),''));
--> statement-breakpoint
GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader;
CREATE FUNCTION public.ue_support_diagnostic_snapshot(target_org uuid, grant_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ops_diagnostics$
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
 SELECT id,scope,purpose,status,revoked_at,expires_at,created_at,decided_at,duration_minutes INTO g FROM public.ue_support_access_grants WHERE id=grant_id AND organization_id=target_org AND grantee_user_id=actor;
 IF NOT FOUND OR g.purpose<>'operational_diagnostics' OR g.scope<>'read' OR g.status<>'approved'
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
END $ops_diagnostics$;
REVOKE ALL ON FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) FROM PUBLIC;
ALTER FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) OWNER TO nzila_auth_org_authority_reader;
GRANT EXECUTE ON FUNCTION public.ue_support_diagnostic_snapshot(uuid,uuid) TO union_eyes_runtime;
REVOKE CREATE ON SCHEMA public FROM nzila_auth_org_authority_reader;

-- END OPERATIONAL_DIAGNOSTIC_AUTHORITY_PROGRAM
