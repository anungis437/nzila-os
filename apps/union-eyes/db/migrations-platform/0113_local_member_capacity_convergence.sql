-- PLATFORM_SQL 0113_local_member_capacity_convergence
-- Preserving Clerk membership eligibility only. No numeric staff floor, appointment,
-- case-handler, signing, administration, financial or external recipient power is granted.
-- Requires the exact forward 0110 issuer source when upgrading an existing canonical installation.
-- Registered historical SQL, retained rows, owners, function/trigger OIDs and grants are preserved.
DO $local_member_capacity$
DECLARE f record; t record; relation text; item jsonb; observed jsonb; observed_acl jsonb;
  before_oids jsonb; after_oids jsonb;
  profiles jsonb:='[{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_case_scope_amendment_authorized","signature":"public.ue_case_scope_amendment_authorized(uuid,uuid,uuid)","owner":"ue_v2_owner","language":"sql","volatility":"s","definer":false,"returns":"boolean","argumentNames":["row_org","row_case","rule_id"],"allArgumentTypes":["uuid","uuid","uuid"],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false},{"role":"union_eyes_system","grantable":false}],"bodyDigest":"73ee7ef77bf48e8f3719d33fcc8a8cb2c4e3dfa7cc69b90b2038577a7b4fa8e6"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_authority_guard_issuer","signature":"public.ue_authority_guard_issuer()","owner":"ue_v2_owner","language":"plpgsql","volatility":"v","definer":false,"returns":"trigger","argumentNames":null,"allArgumentTypes":[],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}],"bodyDigest":"9ec2d542afd04568f74df2a456789ecddeef53980317c47cd1f73138a377b563"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_load_deadline_reminder","signature":"public.ue_load_deadline_reminder(uuid,jsonb,boolean)","owner":"nzila_auth_org_authority_reader","language":"plpgsql","volatility":"v","definer":true,"returns":"jsonb","argumentNames":["reminder_id","candidate","dispatch_lock"],"allArgumentTypes":["uuid","jsonb","boolean"],"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}],"bodyDigest":"d44ad871484ff3dfa578b3bd2af42cfa8f34ef322ef9c9699064e30a4bbcc22b"}]'::jsonb;
  accepted_profiles jsonb:='[{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_case_scope_amendment_authorized","signature":"public.ue_case_scope_amendment_authorized(uuid,uuid,uuid)","owner":"ue_v2_owner","language":"sql","volatility":"s","definer":false,"returns":"boolean","argumentNames":["row_org","row_case","rule_id"],"allArgumentTypes":["uuid","uuid","uuid"],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false},{"role":"union_eyes_system","grantable":false}],"bodyDigest":"73ee7ef77bf48e8f3719d33fcc8a8cb2c4e3dfa7cc69b90b2038577a7b4fa8e6"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_case_scope_amendment_authorized","signature":"public.ue_case_scope_amendment_authorized(uuid,uuid,uuid)","owner":"ue_v2_owner","language":"sql","volatility":"s","definer":false,"returns":"boolean","argumentNames":["row_org","row_case","rule_id"],"allArgumentTypes":["uuid","uuid","uuid"],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false},{"role":"union_eyes_system","grantable":false}],"bodyDigest":"16c4fe04f70c28a5f526bf13b9d0852bc89dd906cfab776b871de0d4b779d3b7"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_authority_guard_issuer","signature":"public.ue_authority_guard_issuer()","owner":"ue_v2_owner","language":"plpgsql","volatility":"v","definer":false,"returns":"trigger","argumentNames":null,"allArgumentTypes":[],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}],"bodyDigest":"9ec2d542afd04568f74df2a456789ecddeef53980317c47cd1f73138a377b563"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_authority_guard_issuer","signature":"public.ue_authority_guard_issuer()","owner":"ue_v2_owner","language":"plpgsql","volatility":"v","definer":false,"returns":"trigger","argumentNames":null,"allArgumentTypes":[],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}],"bodyDigest":"b6c0ca59bc272c9a7d78c3ca6c91f54cf44d9f609c471c1d83a36671b73080db"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_load_deadline_reminder","signature":"public.ue_load_deadline_reminder(uuid,jsonb,boolean)","owner":"nzila_auth_org_authority_reader","language":"plpgsql","volatility":"v","definer":true,"returns":"jsonb","argumentNames":["reminder_id","candidate","dispatch_lock"],"allArgumentTypes":["uuid","jsonb","boolean"],"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}],"bodyDigest":"d44ad871484ff3dfa578b3bd2af42cfa8f34ef322ef9c9699064e30a4bbcc22b"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_load_deadline_reminder","signature":"public.ue_load_deadline_reminder(uuid,jsonb,boolean)","owner":"nzila_auth_org_authority_reader","language":"plpgsql","volatility":"v","definer":true,"returns":"jsonb","argumentNames":["reminder_id","candidate","dispatch_lock"],"allArgumentTypes":["uuid","jsonb","boolean"],"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}],"bodyDigest":"7d4ebee808f73940befa7c6b36d35038071ef0ac0c50ab361ba8484125aa0701"}]'::jsonb;
BEGIN
  IF current_user IN ('union_eyes_runtime','union_eyes_system','nzila_auth_gateway','nzila_auth_system_gateway','nzila_auth_org_authority_reader') THEN
    RAISE EXCEPTION 'Local member convergence requires the protected migration executor'; END IF;
  IF NOT EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname IN ('ue_case_scope_amendment_authorized','ue_authority_guard_issuer','ue_load_deadline_reminder')) THEN
    IF to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NOT NULL
      OR to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL
      OR EXISTS(SELECT FROM pg_trigger WHERE tgname='ue_authority_guard_issuer') THEN
      RAISE EXCEPTION 'Local member partial canonical installation is unsupported'; END IF;
    -- Fresh source installation applies the current physical guards and companion after auth bootstrap.
    -- This branch is not evidence of an executed upgrade.
    RETURN;
  END IF;
  LOCK TABLE public.ue_authority_mandates,public.ue_authority_delegations,
    public.ue_authority_resource_relationships,public.case_authority_scopes,public.case_scope_proposals,
    public.deadline_reminders IN SHARE ROW EXCLUSIVE MODE;

  FOR item IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
      WHERE p.oid=to_regprocedure(item->>'signature');
    IF NOT FOUND OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
      RAISE EXCEPTION 'Local member exact function or overload differs: %',item->>'signature'; END IF;
    observed:=jsonb_build_object('schema','public','name',f.proname,'signature',item->>'signature',
      'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
      'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
      'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
      'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
      'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(a.type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) a(type_oid))),
      'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig),
      'parallel',f.proparallel::text,'kind',f.prokind::text,'variadic',f.provariadic::regtype::text,
      'cost',f.procost,'rows',f.prorows,'support',f.prosupport::regproc::text);
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
      'grantable',a.is_grantable)),'[]'::jsonb) INTO observed_acl
      FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
    IF NOT EXISTS(SELECT FROM jsonb_array_elements(accepted_profiles) candidate
      WHERE candidate->>'signature'=item->>'signature' AND observed=(candidate-'executeAcl')
        AND observed_acl @> (candidate->'executeAcl') AND (candidate->'executeAcl') @> observed_acl
        AND jsonb_array_length(observed_acl)=jsonb_array_length(candidate->'executeAcl')) THEN
      RAISE EXCEPTION 'Local member exact source, metadata or ACL differs: %',item->>'signature'; END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_trigger WHERE tgfoid=to_regprocedure('public.ue_authority_guard_issuer()'))<>3 THEN
    RAISE EXCEPTION 'Local member exact issuer trigger set differs'; END IF;
  FOREACH relation IN ARRAY ARRAY['ue_authority_mandates','ue_authority_delegations','ue_authority_resource_relationships'] LOOP
    SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
      FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE x.tgrelid=to_regclass('public.'||relation) AND x.tgname='ue_authority_guard_issuer';
    IF NOT FOUND THEN RAISE EXCEPTION 'Local member required issuer trigger absent: %',relation; END IF;
    IF t.function_schema<>'public' OR t.proname<>'ue_authority_guard_issuer' OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype
      OR t.tgtype<>23 OR t.tgenabled<>'O' OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred
      OR t.tgqual IS NOT NULL OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Local member exact issuer trigger metadata differs: %',relation; END IF;
    IF NOT EXISTS(SELECT FROM pg_class c WHERE c.oid=t.tgrelid AND c.relkind='r'
      AND pg_get_userbyid(c.relowner)='ue_v2_owner' AND c.relrowsecurity AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION 'Local member protected issuer relation owner/RLS differs: %',relation; END IF;
  END LOOP;

  SELECT jsonb_object_agg(profile.value->>'signature',to_regprocedure(profile.value->>'signature')::oid::text)
    INTO before_oids FROM jsonb_array_elements(profiles) AS profile(value);

  EXECUTE $local_member_replace$CREATE OR REPLACE FUNCTION public.ue_case_scope_amendment_authorized(row_org uuid,row_case uuid,rule_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $local_member_body$
 SELECT user_management.auth_business_org_authorized(row_org,ARRAY['officer','chief_steward','secretary_treasurer','vice_president','president']::text[])
 AND EXISTS(SELECT FROM ue_authority_issuance_rules r WHERE r.id=rule_id AND r.organization_id=row_org
   AND r.domain='case_assignment' AND r.operation='amend' AND r.status='active' AND 'scope'=ANY(r.allowed_powers)
   AND btrim(r.source_instrument)<>'' AND r.source_instrument<>'PENDING_INSTITUTIONAL_SOURCE'
   AND ((user_management.auth_business_org_authorized(row_org,ARRAY['member']::text[]) AND r.issuer_capacities && ARRAY['member']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['clerk']::text[]) AND r.issuer_capacities && ARRAY['member']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['health_safety_rep']::text[]) AND r.issuer_capacities && ARRAY['member','steward']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['bargaining_committee']::text[]) AND r.issuer_capacities && ARRAY['member','steward']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['steward']::text[]) AND r.issuer_capacities && ARRAY['member','steward']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['officer']::text[]) AND r.issuer_capacities && ARRAY['member','officer']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['chief_steward']::text[]) AND r.issuer_capacities && ARRAY['member','steward','chief_steward']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['secretary_treasurer']::text[]) AND r.issuer_capacities && ARRAY['member','officer','executive','financial_officer']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['vice_president']::text[]) AND r.issuer_capacities && ARRAY['member','officer','executive']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['president']::text[]) AND r.issuer_capacities && ARRAY['member','officer','executive']::text[]) OR (user_management.auth_business_org_authorized(row_org,ARRAY['admin']::text[]) AND r.issuer_capacities && ARRAY['member']::text[]))
   AND (r.issuer_mandate_kind IS NULL OR EXISTS(SELECT FROM ue_authority_mandates im WHERE im.organization_id=row_org
     AND im.principal_user_id=current_setting('app.current_user_id',true) AND im.kind=r.issuer_mandate_kind
     AND r.issuer_mandate_power=ANY(im.powers) AND im.status='active' AND im.revoked_at IS NULL
  AND isfinite(im.effective_at) AND isfinite(im.expires_at) AND im.effective_at<=clock_timestamp() AND im.expires_at>clock_timestamp()
  AND (NOT im.requires_acceptance OR EXISTS(SELECT FROM ue_authority_acceptances a WHERE a.organization_id=im.organization_id
    AND a.instrument_type='mandate' AND a.instrument_id=im.id AND a.accepted_by=im.principal_user_id
    AND isfinite(a.accepted_at) AND a.accepted_at<=clock_timestamp())))))
 AND EXISTS(SELECT FROM ue_authority_mandates m WHERE m.organization_id=row_org
   AND m.principal_user_id=current_setting('app.current_user_id',true) AND m.kind='supervisory'
   AND 'assign'=ANY(m.powers) AND (m.scope->'resourceIds') ? row_case::text AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=clock_timestamp() AND m.expires_at>clock_timestamp()
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM ue_authority_acceptances a WHERE a.organization_id=m.organization_id
    AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=m.principal_user_id
    AND isfinite(a.accepted_at) AND a.accepted_at<=clock_timestamp()))
   AND btrim(m.source_instrument)<>'' AND m.source_instrument<>'PENDING_INSTITUTIONAL_SOURCE')
 AND NOT EXISTS(SELECT FROM ue_authority_recusals WHERE organization_id=row_org AND resource_type='case' AND resource_id=row_case
   AND principal_user_id=current_setting('app.current_user_id',true) AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= clock_timestamp()
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE))
 AND NOT EXISTS(SELECT FROM case_respondents p JOIN case_authority_scopes s ON s.id=p.scope_id AND s.organization_id=p.organization_id
   WHERE s.organization_id=row_org AND s.case_id=row_case AND p.revoked_at IS NULL
   AND p.respondent_user_id=current_setting('app.current_user_id',true))
$local_member_body$$local_member_replace$;

  EXECUTE $local_member_replace$CREATE OR REPLACE FUNCTION public.ue_authority_guard_issuer() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $local_member_body$
#variable_conflict use_variable
DECLARE issuer text; holder text; dom text; r public.ue_authority_issuance_rules%ROWTYPE;
  issuer_role text; holder_role text; issuer_caps text[]; holder_caps text[]; holder_allowed text[];
  checked_at timestamptz; target uuid; req_id uuid; op text:='issue'; confers boolean:=true; reactivates boolean:=true; scoped record; confidential boolean; live_votes integer;
BEGIN
  -- Trusted fixture/bootstrap owners are not tenant principals. Runtime and system paths never inherit this exception.
  IF current_user='ue_v2_owner' OR EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RETURN NEW; END IF;
  confers:=TG_OP='INSERT';
  IF NOT confers THEN
    issuer:=NULLIF(current_setting('app.current_user_id',true),'');
    reactivates:=TG_TABLE_NAME='ue_authority_mandates' AND OLD.status='suspended' AND NEW.status='active';
    IF NEW.status='revoked' AND OLD.status<>'revoked' THEN op:='revoke';
    ELSIF TG_TABLE_NAME='ue_authority_mandates' AND ((OLD.status='active' AND NEW.status='suspended') OR reactivates) THEN op:='suspend';
    ELSE RETURN NEW; END IF;
  END IF;
  IF TG_TABLE_NAME='ue_authority_resource_relationships' THEN
    IF confers AND (NEW.origin<>'explicit' OR NEW.relation NOT IN ('owner','assignee','collaborator') OR NEW.resource_type<>'case') THEN
      RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: persisted subject/derived authority is not a source' USING ERRCODE='42501'; END IF;
    IF confers THEN issuer:=NEW.granted_by; END IF;holder:=NEW.principal_user_id;dom:='case_assignment';target:=NEW.resource_id;
  ELSIF TG_TABLE_NAME='ue_authority_mandates' THEN
    IF confers THEN issuer:=NEW.granted_by; END IF;holder:=NEW.principal_user_id;dom:=NEW.kind;req_id:=NEW.approval_request_id;
    IF reactivates AND (NOT public.ue_authority_scope_valid(NEW.scope) OR array_position(NEW.powers,NULL) IS NOT NULL OR EXISTS(SELECT FROM unnest(NEW.powers) power WHERE power='' OR power<>btrim(power))) THEN RAISE EXCEPTION 'INSTRUMENT_INVALID: malformed mandate scope' USING ERRCODE='42501'; END IF;
  ELSE IF confers THEN issuer:=NEW.delegator_user_id; END IF;holder:=NEW.delegate_user_id;dom:='delegation';req_id:=NEW.approval_request_id; END IF;
  IF (dom='platform_staff') IS DISTINCT FROM (NEW.organization_id='00000000-0000-0000-0000-000000000000'::uuid) THEN
    RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: platform scope and authority domain differ' USING ERRCODE='42501'; END IF;
  IF issuer IS NULL OR issuer IS DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'') OR (issuer=holder AND op<>'revoke')
    THEN RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: authenticated independent issuer required' USING ERRCODE='42501'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0))
    FROM (SELECT DISTINCT person FROM unnest(ARRAY[issuer,holder]||COALESCE((SELECT array_agg(d.authority_line_user_id) FROM public.ue_authority_approval_decisions d WHERE d.organization_id=NEW.organization_id AND d.approval_request_id=req_id AND d.decision='approved'),'{}'::text[])) person ORDER BY person) people;
  IF target IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||target::text,0)); END IF;
  checked_at:=clock_timestamp();
  IF to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NULL THEN
    RAISE EXCEPTION 'ISSUER_AUTHORITY_UNAVAILABLE: canonical membership authority is required' USING ERRCODE='42501'; END IF;
  SELECT role INTO issuer_role FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[issuer])
    WHERE member_active AND user_active AND lifecycle_state='active';
  IF NOT FOUND OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[issuer]))<>1 THEN
    RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: issuer is not a unique live canonical member' USING ERRCODE='42501'; END IF;
  SELECT role INTO holder_role FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[holder])
    WHERE member_active AND user_active AND lifecycle_state='active';
  IF reactivates AND (NOT FOUND OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[holder]))<>1) THEN
    RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: holder is not a unique live canonical member' USING ERRCODE='42501'; END IF;
  issuer_caps:=CASE WHEN NEW.organization_id='00000000-0000-0000-0000-000000000000'::uuid THEN CASE lower(issuer_role) WHEN 'executive' THEN ARRAY['member','executive']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] ELSE '{}'::text[] END ELSE CASE lower(issuer_role) WHEN 'member' THEN ARRAY['member']::text[] WHEN 'clerk' THEN ARRAY['member']::text[] WHEN 'health_safety_rep' THEN ARRAY['member','steward']::text[] WHEN 'bargaining_committee' THEN ARRAY['member','steward']::text[] WHEN 'steward' THEN ARRAY['member','steward']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] WHEN 'chief_steward' THEN ARRAY['member','steward','chief_steward']::text[] WHEN 'secretary_treasurer' THEN ARRAY['member','officer','executive','financial_officer']::text[] WHEN 'vice_president' THEN ARRAY['member','officer','executive']::text[] WHEN 'president' THEN ARRAY['member','officer','executive']::text[] WHEN 'admin' THEN ARRAY['member']::text[] ELSE '{}'::text[] END END;holder_caps:=CASE WHEN NEW.organization_id='00000000-0000-0000-0000-000000000000'::uuid THEN CASE lower(holder_role) WHEN 'executive' THEN ARRAY['member','executive']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] ELSE '{}'::text[] END ELSE CASE lower(holder_role) WHEN 'member' THEN ARRAY['member']::text[] WHEN 'clerk' THEN ARRAY['member']::text[] WHEN 'health_safety_rep' THEN ARRAY['member','steward']::text[] WHEN 'bargaining_committee' THEN ARRAY['member','steward']::text[] WHEN 'steward' THEN ARRAY['member','steward']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] WHEN 'chief_steward' THEN ARRAY['member','steward','chief_steward']::text[] WHEN 'secretary_treasurer' THEN ARRAY['member','officer','executive','financial_officer']::text[] WHEN 'vice_president' THEN ARRAY['member','officer','executive']::text[] WHEN 'president' THEN ARRAY['member','officer','executive']::text[] WHEN 'admin' THEN ARRAY['member']::text[] ELSE '{}'::text[] END END;
  IF confers THEN SELECT * INTO r FROM public.ue_authority_issuance_rules WHERE id=NEW.issuance_rule_id AND organization_id=NEW.organization_id;
  ELSE SELECT * INTO r FROM public.ue_authority_issuance_rules WHERE organization_id=NEW.organization_id AND domain=dom AND operation=op AND status='active'; END IF;
  IF NOT FOUND OR r.status<>'active' OR r.domain<>dom OR r.operation<>op
    OR (cardinality(r.issuer_capacities)>0 AND NOT (issuer_caps && r.issuer_capacities)) THEN
    RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: issuer is not eligible under this active institutional rule' USING ERRCODE='42501'; END IF;
  IF r.issuer_mandate_kind IS NOT NULL AND NOT EXISTS(SELECT FROM public.ue_authority_mandates m
    WHERE m.principal_user_id=issuer AND m.kind=r.issuer_mandate_kind AND r.issuer_mandate_power=ANY(m.powers) AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))) THEN
    RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: required issuing mandate is not live and accepted' USING ERRCODE='42501'; END IF;
  holder_allowed:=CASE dom WHEN 'supervisory' THEN ARRAY['chief_steward','officer','executive']::text[] WHEN 'financial' THEN ARRAY['financial_officer','executive','trustee','auditor']::text[] WHEN 'governance_review' THEN ARRAY['member']::text[] WHEN 'executive_office' THEN ARRAY['executive']::text[] WHEN 'emergency_access' THEN ARRAY['steward','chief_steward','officer','executive','financial_officer']::text[] WHEN 'platform_staff' THEN ARRAY['officer','executive']::text[] WHEN 'delegation' THEN ARRAY['officer','executive']::text[] WHEN 'case_assignment' THEN ARRAY['steward','chief_steward','officer']::text[] WHEN 'recusal' THEN ARRAY['member']::text[] ELSE '{}'::text[] END;
  IF reactivates AND NOT (holder_caps && holder_allowed) THEN RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: holder capacity is not eligible' USING ERRCODE='42501'; END IF;
  IF dom='platform_staff' THEN
    IF reactivates AND (cardinality(NEW.powers)=0 OR array_position(NEW.powers,NULL) IS NOT NULL
      OR NOT(NEW.powers<@ARRAY['platform.user_directory.read','platform.member_activity.read','platform.stats.read','platform.pilot_fixture.manage','platform.pilot.manage','platform.organization_directory.read','platform.database_health.read','platform.database.maintain','platform.feature_flags.manage','platform.jobs.manage','platform.email_suppressions.manage','platform.user_directory.manage','platform.document_backfill.manage','platform.ai_cache.manage','platform.organization.manage','platform.icra_review.manage','platform.queue.read','platform.auth_diagnostics.run','platform.marketing_content.publish','platform.cba_dataset.curate']::text[])) THEN
      RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: platform mandate powers exceed the canonical capability ceiling' USING ERRCODE='42501'; END IF;
  END IF;
  IF confers AND r.required_independent_approvals>0 THEN
    SELECT count(DISTINCT d.authority_line_user_id) INTO live_votes FROM public.ue_authority_approval_decisions d
      WHERE d.organization_id=NEW.organization_id AND d.approval_request_id=NEW.approval_request_id AND d.decision='approved'
        AND d.authority_line_user_id NOT IN(issuer,holder) AND d.approver_user_id NOT IN(issuer,holder)
        AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[d.authority_line_user_id]) member
          WHERE member.member_active AND member.user_active AND member.lifecycle_state='active');
    IF live_votes<r.required_independent_approvals THEN RAISE EXCEPTION 'APPROVAL_NOT_SATISFIED: recorded approving authority is no longer live' USING ERRCODE='42501'; END IF;
  END IF;
  IF dom='case_assignment' THEN
    SELECT s.id,s.claim_id,s.grievance_id,s.grievance_mirror_id,s.mirror_recorded_at,s.mirror_recorded_by,
      CASE WHEN u.organization_id=NEW.organization_id AND u.status::text='active' AND u.archived_at IS NULL THEN u.id END AS unit_id,
      CASE WHEN t.organization_id=NEW.organization_id AND t.retired_at IS NULL AND length(btrim(t.source_instrument))>0 THEN t.id END AS territory_id
      INTO scoped FROM public.case_authority_scopes s LEFT JOIN public.bargaining_units u ON u.id=s.unit_id
      LEFT JOIN public.case_territories t ON t.id=s.territory_id WHERE s.organization_id=NEW.organization_id AND s.case_id=target;
    PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource,0))
      FROM (SELECT DISTINCT resource FROM unnest(ARRAY[scoped.unit_id::text,scoped.territory_id::text]) resource WHERE resource IS NOT NULL ORDER BY resource) resources;
    SELECT s.id,s.claim_id,s.grievance_id,s.grievance_mirror_id,s.mirror_recorded_at,s.mirror_recorded_by,
      CASE WHEN u.organization_id=NEW.organization_id AND u.status::text='active' AND u.archived_at IS NULL THEN u.id END AS unit_id,
      CASE WHEN t.organization_id=NEW.organization_id AND t.retired_at IS NULL AND length(btrim(t.source_instrument))>0 THEN t.id END AS territory_id
      INTO scoped FROM public.case_authority_scopes s LEFT JOIN public.bargaining_units u ON u.id=s.unit_id
      LEFT JOIN public.case_territories t ON t.id=s.territory_id WHERE s.organization_id=NEW.organization_id AND s.case_id=target;
    checked_at:=clock_timestamp();
    IF NOT EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[issuer]) member WHERE member.member_active AND member.user_active AND member.lifecycle_state='active') THEN RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: session authority expired while waiting' USING ERRCODE='42501'; END IF;
    IF r.issuer_mandate_kind IS NOT NULL AND NOT EXISTS(SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=issuer AND m.kind=r.issuer_mandate_kind AND r.issuer_mandate_power=ANY(m.powers) AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))) THEN RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: issuing mandate expired while waiting' USING ERRCODE='42501'; END IF;
    IF EXISTS(SELECT FROM public.claims WHERE organization_id=NEW.organization_id AND claim_id=target)
      AND EXISTS(SELECT FROM public.grievances WHERE organization_id=NEW.organization_id AND id=target)
      AND (scoped.id IS NULL OR scoped.claim_id IS DISTINCT FROM target OR scoped.grievance_mirror_id IS DISTINCT FROM target
        OR scoped.mirror_recorded_at IS NULL OR NOT isfinite(scoped.mirror_recorded_at) OR scoped.mirror_recorded_at>checked_at OR scoped.mirror_recorded_by IS NULL)
      THEN RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: ambiguous case origin' USING ERRCODE='42501'; END IF;
    IF EXISTS(SELECT FROM public.ue_authority_recusals WHERE organization_id=NEW.organization_id AND resource_type='case' AND resource_id=target
      AND (principal_user_id=issuer OR (reactivates AND principal_user_id=holder)) AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= checked_at
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE))
      OR EXISTS(SELECT FROM public.case_respondents WHERE organization_id=NEW.organization_id AND scope_id=scoped.id
        AND (respondent_user_id=issuer OR (reactivates AND respondent_user_id=holder)) AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= checked_at AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE)) THEN
      RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: a conflicted issuer or holder cannot receive case authority' USING ERRCODE='42501'; END IF;
    SELECT COALESCE(is_confidential,false) INTO confidential FROM public.grievances WHERE organization_id=NEW.organization_id AND id=target;
    IF NOT FOUND THEN SELECT false INTO confidential FROM public.claims WHERE organization_id=NEW.organization_id AND claim_id=target;
      IF NOT FOUND THEN RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: case does not exist' USING ERRCODE='42501'; END IF; END IF;
    IF NOT(issuer_caps && ARRAY['chief_steward','officer','executive']) OR NOT EXISTS(
      SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=issuer AND m.kind='supervisory' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
        AND 'assign'=ANY(m.powers) AND NOT ('read_privileged'=ANY(m.powers))
        AND NOT(m.powers && ARRAY['disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])
        AND (NOT confidential OR m.scope->>'classificationCeiling'='confidential')
        AND (m.scope->'resourceIds' ? target::text OR (scoped.unit_id IS NOT NULL AND m.scope->'unitIds' ? scoped.unit_id::text)
          OR (scoped.territory_id IS NOT NULL AND m.scope->'territoryIds' ? scoped.territory_id::text))) THEN
      RAISE EXCEPTION 'ISSUER_AUTHORITY_REQUIRED: issuer has no live scoped case:assign authority' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='ue_authority_mandates' AND reactivates THEN
    IF NOT confers AND (NEW.expires_at<=checked_at OR NOT isfinite(NEW.expires_at) OR NOT isfinite(NEW.effective_at)) THEN RAISE EXCEPTION 'INSTRUMENT_INVALID: expired or malformed mandate cannot resume' USING ERRCODE='42501'; END IF;
    IF dom='supervisory' AND (jsonb_array_length(COALESCE(NEW.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(NEW.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(NEW.scope->'resourceIds','[]'))=0 OR 'read_privileged'=ANY(NEW.powers)) THEN
      RAISE EXCEPTION 'INSTRUMENT_INVALID: supervisory mandate has no valid bounded jurisdiction' USING ERRCODE='42501'; END IF;
    IF dom IN('governance_review','emergency_access') AND jsonb_array_length(COALESCE(NEW.scope->'resourceIds','[]'))=0 THEN RAISE EXCEPTION 'INSTRUMENT_INVALID: mandate must name exact resources' USING ERRCODE='42501'; END IF;
    IF dom='financial' THEN
      IF NEW.powers && ARRAY['prepare','approve','execute'] AND (NEW.monetary_limit_minor IS NULL OR NEW.monetary_limit_minor<0 OR NEW.monetary_limit_minor>9007199254740991 OR NEW.currency IS NULL OR length(btrim(NEW.currency))=0) THEN RAISE EXCEPTION 'INSTRUMENT_INVALID: safe monetary limit and currency required' USING ERRCODE='42501'; END IF;
      IF jsonb_array_length(COALESCE(NEW.scope->'accountIds','[]'))=0 THEN RAISE EXCEPTION 'INSTRUMENT_INVALID: financial mandate must name accounts' USING ERRCODE='42501'; END IF;
      IF ('prepare'=ANY(NEW.powers) AND 'approve'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('prepare'=ANY(NEW.powers) AND 'approve'=ANY(m.powers)) OR ('approve'=ANY(NEW.powers) AND 'prepare'=ANY(m.powers)))) OR ('approve'=ANY(NEW.powers) AND 'execute'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('approve'=ANY(NEW.powers) AND 'execute'=ANY(m.powers)) OR ('execute'=ANY(NEW.powers) AND 'approve'=ANY(m.powers)))) OR ('prepare'=ANY(NEW.powers) AND 'execute'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('prepare'=ANY(NEW.powers) AND 'execute'=ANY(m.powers)) OR ('execute'=ANY(NEW.powers) AND 'prepare'=ANY(m.powers)))) OR ('execute'=ANY(NEW.powers) AND 'reconcile'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('execute'=ANY(NEW.powers) AND 'reconcile'=ANY(m.powers)) OR ('reconcile'=ANY(NEW.powers) AND 'execute'=ANY(m.powers)))) OR ('prepare'=ANY(NEW.powers) AND 'audit'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('prepare'=ANY(NEW.powers) AND 'audit'=ANY(m.powers)) OR ('audit'=ANY(NEW.powers) AND 'prepare'=ANY(m.powers)))) OR ('approve'=ANY(NEW.powers) AND 'audit'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('approve'=ANY(NEW.powers) AND 'audit'=ANY(m.powers)) OR ('audit'=ANY(NEW.powers) AND 'approve'=ANY(m.powers)))) OR ('execute'=ANY(NEW.powers) AND 'audit'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('execute'=ANY(NEW.powers) AND 'audit'=ANY(m.powers)) OR ('audit'=ANY(NEW.powers) AND 'execute'=ANY(m.powers)))) OR ('reconcile'=ANY(NEW.powers) AND 'audit'=ANY(NEW.powers)) OR EXISTS(
  SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='financial' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))
    AND EXISTS(SELECT FROM jsonb_array_elements_text(NEW.scope->'accountIds') proposed(account)
      JOIN jsonb_array_elements_text(m.scope->'accountIds') held(account) USING(account))
    AND (('reconcile'=ANY(NEW.powers) AND 'audit'=ANY(m.powers)) OR ('audit'=ANY(NEW.powers) AND 'reconcile'=ANY(m.powers)))) THEN RAISE EXCEPTION 'SEGREGATION_OF_DUTIES: incompatible financial mandates' USING ERRCODE='42501'; END IF;
    END IF;
    IF confers AND dom='emergency_access' AND NOT EXISTS(SELECT FROM public.ue_authority_approval_decisions d WHERE d.organization_id=NEW.organization_id AND d.approval_request_id=NEW.approval_request_id AND d.decision='approved' AND d.authority_line_user_id=NEW.approved_by AND d.authority_line_user_id NOT IN(issuer,holder)) THEN RAISE EXCEPTION 'APPROVAL_NOT_SATISFIED: emergency approver must name its recorded independent authority line' USING ERRCODE='42501'; END IF;
    IF dom IN('executive_office','financial') AND EXISTS(SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind='governance_review' AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))) THEN RAISE EXCEPTION 'SEGREGATION_OF_DUTIES: operational office cannot coexist with independent oversight' USING ERRCODE='42501'; END IF;
    IF dom='governance_review' AND EXISTS(SELECT FROM public.ue_authority_mandates m WHERE m.principal_user_id=holder AND m.kind IN('executive_office','financial') AND m.organization_id=NEW.organization_id AND m.status='active' AND m.revoked_at IS NULL
  AND isfinite(m.effective_at) AND isfinite(m.expires_at) AND m.effective_at<=checked_at AND m.expires_at>checked_at
  AND m.expires_at>m.effective_at AND length(btrim(m.source_instrument))>0
  AND m.granted_by<>m.principal_user_id AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
  AND public.ue_authority_scope_valid(m.scope) AND (m.kind<>'supervisory' OR (
    jsonb_array_length(COALESCE(m.scope->'unitIds','[]'))+jsonb_array_length(COALESCE(m.scope->'territoryIds','[]'))+jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0
    AND NOT(m.powers && ARRAY['read_privileged','disclose_to_member','export_sealed_evidence','close','case:disclose_to_member','case:export_sealed_evidence','case:close'])))
  AND (m.kind<>'governance_review' OR jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0)
  AND (m.kind<>'financial' OR (jsonb_array_length(COALESCE(m.scope->'accountIds','[]'))>0
    AND (NOT(m.powers && ARRAY['prepare','approve','execute']) OR (m.monetary_limit_minor BETWEEN 0 AND 9007199254740991 AND length(btrim(m.currency))>0))))
  AND (m.kind<>'emergency_access' OR (m.approved_by IS NOT NULL AND m.approved_by<>m.principal_user_id
    AND length(btrim(m.justification))>=20 AND m.expires_at<=m.effective_at+interval '24 hours'
    AND jsonb_array_length(COALESCE(m.scope->'resourceIds','[]'))>0 AND m.powers<@ARRAY['read','read_internal']))
  AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances accepted
    WHERE accepted.organization_id=m.organization_id AND accepted.instrument_type='mandate' AND accepted.instrument_id=m.id
      AND accepted.accepted_by=m.principal_user_id AND isfinite(accepted.accepted_at) AND accepted.accepted_at<=checked_at))) THEN
      RAISE EXCEPTION 'SEGREGATION_OF_DUTIES: independent oversight cannot be held with operational office' USING ERRCODE='42501'; END IF;
  END IF;
  RETURN NEW;
END;
$local_member_body$$local_member_replace$;

  EXECUTE $local_member_replace$CREATE OR REPLACE FUNCTION public.ue_load_deadline_reminder(reminder_id uuid,candidate jsonb,dispatch_lock boolean) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $local_member_body$
#variable_conflict use_variable
DECLARE q record; d record; c record; g record; s record; recipient record; has_claim boolean; has_grievance boolean;
  case_id uuid; org uuid; represented text; member_role text; checked_at timestamptz; adverse jsonb; relationships jsonb;
  source_binding jsonb; actor text:=NULLIF(current_setting('app.current_user_id',true),'');
BEGIN
  IF candidate IS NULL THEN
    SELECT id::uuid AS id,organization_id::uuid AS organization_id,source_table::text AS source_table,source_deadline_id::uuid AS source_deadline_id,recipient_user_id::text AS recipient_user_id,
      recipient_role::text AS recipient_role,recipient_email::text AS recipient_email,recipient_email_hash::text AS recipient_email_hash,
      scheduled_for::timestamptz AS scheduled_for,offset_days::integer AS offset_days,reminder_kind::text AS reminder_kind,timezone::text AS timezone,
      message_template::text AS message_template,message_subject::text AS message_subject,created_at::timestamptz AS created_at,status::text AS status INTO q
      FROM public.deadline_reminders WHERE id=reminder_id;
    IF NOT FOUND THEN RETURN NULL; END IF;
  ELSE
    IF reminder_id IS NOT NULL THEN RETURN NULL; END IF;
    SELECT * INTO q FROM jsonb_to_record(candidate) AS x(id uuid,organization_id uuid,source_table text,source_deadline_id uuid,
      recipient_user_id text,recipient_role text,recipient_email text,recipient_email_hash text,scheduled_for timestamptz,offset_days integer,
      reminder_kind text,timezone text,message_template text,message_subject text,created_at timestamptz,status text);
  END IF;
  IF q.recipient_user_id IS NULL OR length(q.recipient_user_id) NOT BETWEEN 1 AND 255
    OR q.recipient_user_id<>btrim(q.recipient_user_id) OR q.recipient_user_id ~ '[[:cntrl:]]'
    OR q.status IS NULL OR q.status NOT IN ('pending','claimed') OR q.created_at IS NULL OR NOT isfinite(q.created_at) OR q.created_at>clock_timestamp()
    OR q.scheduled_for IS NULL OR NOT isfinite(q.scheduled_for) THEN RETURN NULL; END IF;
  org:=q.organization_id;
  PERFORM set_config('ue.deadline_org',org::text,true);
  PERFORM set_config('ue.deadline_deadline',q.source_deadline_id::text,true);
  PERFORM set_config('ue.deadline_recipient',q.recipient_user_id,true);
  IF q.source_table='claim_deadlines' THEN
    SELECT id::uuid AS id,claim_id::uuid AS parent_id,organization_id::uuid AS organization_id,deadline_type::text AS deadline_type,
      due_date::timestamptz AS due_date,status::text AS status,superseded_at::timestamptz AS superseded_at,confirmation_status::text AS confirmation_status,
      confirmed_at::timestamptz AS confirmed_at,confirmed_by::text AS confirmed_by,calculated_due_date::timestamptz AS calculated_due_date,
      calculation_provenance::jsonb AS calculation_provenance,override_due_date::timestamptz AS override_due_date,reminder_days::integer[] AS reminder_days INTO d
      FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=org;
  ELSIF q.source_table='grievance_deadlines' THEN
    SELECT gd.id::uuid AS id,gd.grievance_id::uuid AS parent_id,parent_grievance.organization_id::uuid AS organization_id,gd.deadline_type::text AS deadline_type,
      gd.due_date::timestamptz AS due_date,gd.status::text AS status,gd.superseded_at::timestamptz AS superseded_at,gd.confirmation_status::text AS confirmation_status,
      gd.confirmed_at::timestamptz AS confirmed_at,gd.confirmed_by::text AS confirmed_by,gd.calculated_due_date::timestamptz AS calculated_due_date,
      gd.calculation_provenance::jsonb AS calculation_provenance,gd.override_due_date::timestamptz AS override_due_date,gd.reminder_days::integer[] AS reminder_days INTO d
      FROM public.grievance_deadlines gd JOIN public.grievances parent_grievance ON parent_grievance.id=gd.grievance_id
      WHERE gd.id=q.source_deadline_id AND parent_grievance.organization_id=org;
  ELSE RETURN NULL; END IF;
  IF NOT FOUND THEN RETURN NULL; END IF;
  case_id:=d.parent_id;
  IF dispatch_lock THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0))
      FROM (SELECT DISTINCT person FROM unnest(ARRAY[actor,q.recipient_user_id]) person WHERE person IS NOT NULL ORDER BY person) people;
  END IF;
  -- Semantic lock levels match case authorization and source writers; UUID order across levels is unsafe.
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||case_id::text,0));
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||q.source_deadline_id::text,0));
  PERFORM set_config('ue.deadline_case',case_id::text,true);
  checked_at:=clock_timestamp();
  -- Re-read the source after writer locks; a stale pre-lock image never authorizes a dispatch.
  IF q.source_table='claim_deadlines' THEN
    SELECT id::uuid AS id,claim_id::uuid AS parent_id,organization_id::uuid AS organization_id,deadline_type::text AS deadline_type,
      due_date::timestamptz AS due_date,status::text AS status,superseded_at::timestamptz AS superseded_at,confirmation_status::text AS confirmation_status,
      confirmed_at::timestamptz AS confirmed_at,confirmed_by::text AS confirmed_by,calculated_due_date::timestamptz AS calculated_due_date,
      calculation_provenance::jsonb AS calculation_provenance,override_due_date::timestamptz AS override_due_date,reminder_days::integer[] AS reminder_days INTO d
      FROM public.claim_deadlines WHERE id=q.source_deadline_id AND organization_id=org AND claim_id=case_id;
  ELSE
    SELECT gd.id::uuid AS id,gd.grievance_id::uuid AS parent_id,parent_grievance.organization_id::uuid AS organization_id,gd.deadline_type::text AS deadline_type,
      gd.due_date::timestamptz AS due_date,gd.status::text AS status,gd.superseded_at::timestamptz AS superseded_at,gd.confirmation_status::text AS confirmation_status,
      gd.confirmed_at::timestamptz AS confirmed_at,gd.confirmed_by::text AS confirmed_by,gd.calculated_due_date::timestamptz AS calculated_due_date,
      gd.calculation_provenance::jsonb AS calculation_provenance,gd.override_due_date::timestamptz AS override_due_date,gd.reminder_days::integer[] AS reminder_days INTO d
      FROM public.grievance_deadlines gd JOIN public.grievances parent_grievance ON parent_grievance.id=gd.grievance_id
      WHERE gd.id=q.source_deadline_id AND gd.grievance_id=case_id AND parent_grievance.organization_id=org;
  END IF;
  IF NOT FOUND OR NOT COALESCE(d.status IN ('pending','extended','missed'),false) OR d.superseded_at IS NOT NULL OR NOT COALESCE(d.confirmation_status IN ('HUMAN_CONFIRMED','SYSTEM_CALCULATED','OVERRIDDEN'),false)
    OR d.due_date IS NULL OR NOT isfinite(d.due_date) OR (d.override_due_date IS NOT NULL AND d.override_due_date IS DISTINCT FROM d.due_date)
    OR (d.confirmation_status IN ('HUMAN_CONFIRMED','OVERRIDDEN') AND (d.confirmed_at IS NULL OR NOT isfinite(d.confirmed_at)
      OR d.confirmed_at>checked_at OR NULLIF(btrim(d.confirmed_by),'') IS NULL))
    OR (d.confirmation_status='OVERRIDDEN' AND d.override_due_date IS NULL)
    OR (d.confirmation_status='SYSTEM_CALCULATED' AND (d.due_date IS DISTINCT FROM COALESCE(d.override_due_date,d.calculated_due_date) OR d.calculated_due_date IS NULL OR NOT isfinite(d.calculated_due_date)
      OR d.calculation_provenance IS NULL OR COALESCE(d.calculation_provenance->>'evidenceDigest','') !~ '^[a-f0-9]{64}$')) THEN RETURN NULL; END IF;
  IF d.deadline_type LIKE 'procedural:%' AND EXISTS(SELECT FROM public.grievance_procedural_exceptions e
    WHERE e.organization_id=org AND e.status='open' AND e.clock_key IN (substr(d.deadline_type,length('procedural:')+1),'case_applicability')
      AND ((q.source_table='claim_deadlines' AND e.case_kind='claim' AND e.claim_id=case_id AND e.grievance_id IS NULL)
        OR (q.source_table='grievance_deadlines' AND e.case_kind='grievance' AND e.grievance_id=case_id AND e.claim_id IS NULL))) THEN
    RETURN jsonb_build_object('deniedReason','PROCEDURAL_REVIEW_REQUIRED'); END IF;
  IF q.offset_days IS NULL OR q.offset_days<0 OR q.offset_days>365 OR NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=q.timezone)
    OR q.reminder_kind NOT IN ('upcoming','overdue') THEN RETURN NULL; END IF;
  IF q.reminder_kind='upcoming' AND (NOT COALESCE(q.offset_days=ANY(d.reminder_days),false)
    OR q.scheduled_for IS DISTINCT FROM (((d.due_date AT TIME ZONE q.timezone)-make_interval(days=>q.offset_days)) AT TIME ZONE q.timezone)) THEN RETURN NULL; END IF;
  IF q.reminder_kind='overdue' AND (q.offset_days<>0 OR d.due_date>checked_at OR q.scheduled_for<d.due_date) THEN RETURN NULL; END IF;
  SELECT claim_id,organization_id,member_id,created_at,metadata INTO c FROM public.claims WHERE claim_id=case_id AND organization_id=org;
  has_claim:=FOUND;
  SELECT id,organization_id,represented_member_user_id,created_at,has_legal_implications,is_confidential INTO g
    FROM public.grievances WHERE id=case_id AND organization_id=org; has_grievance:=FOUND;
  SELECT id,case_id,claim_id,grievance_id,grievance_mirror_id,mirror_recorded_at,mirror_recorded_by INTO s
    FROM public.case_authority_scopes a WHERE a.organization_id=org AND a.case_id=case_id;
  IF NOT has_claim AND NOT has_grievance THEN RETURN NULL; END IF;
  IF has_claim AND has_grievance THEN
    IF s.id IS NULL OR s.claim_id IS DISTINCT FROM case_id OR s.grievance_id IS NOT NULL OR s.grievance_mirror_id IS DISTINCT FROM case_id
      OR s.mirror_recorded_at IS NULL OR NOT isfinite(s.mirror_recorded_at) OR s.mirror_recorded_at>checked_at
      OR NULLIF(btrim(s.mirror_recorded_by),'') IS NULL OR c.metadata->>'escalatedGrievanceId' IS DISTINCT FROM case_id::text
      OR c.metadata->>'escalationKernelIdentity' IS DISTINCT FROM case_id::text OR g.represented_member_user_id IS DISTINCT FROM c.member_id THEN RETURN NULL; END IF;
    IF q.source_table='claim_deadlines' THEN RETURN NULL; END IF;
  ELSIF s.id IS NOT NULL AND ((has_claim AND s.claim_id IS DISTINCT FROM case_id) OR (has_grievance AND s.grievance_id IS DISTINCT FROM case_id)) THEN RETURN NULL; END IF;
  IF NOT (has_claim AND has_grievance) AND s.grievance_mirror_id IS NOT NULL THEN RETURN NULL; END IF;
  IF has_claim AND NOT has_grievance AND (c.metadata->>'escalatedGrievanceId' IS NOT NULL OR c.metadata->>'escalationKernelIdentity' IS NOT NULL) THEN RETURN NULL; END IF;
  IF (q.source_table='claim_deadlines' AND NOT has_claim) OR (q.source_table='grievance_deadlines' AND NOT has_grievance) THEN RETURN NULL; END IF;
  represented:=CASE WHEN has_claim THEN c.member_id ELSE g.represented_member_user_id END;
  SELECT m.role,u.email,u.locale INTO recipient FROM user_management.organization_users m JOIN user_management.users u USING(user_id)
    WHERE m.organization_id=org AND m.user_id=q.recipient_user_id AND m.is_active AND u.is_active AND u.lifecycle_state='active' AND u.email_verified;
  IF NOT FOUND OR (SELECT count(*) FROM user_management.organization_users WHERE organization_id=org AND user_id=q.recipient_user_id)<>1 THEN RETURN NULL; END IF;
  IF recipient.email IS NULL OR lower(btrim(recipient.email))<>lower(btrim(q.recipient_email))
    OR encode(sha256(convert_to(lower(btrim(recipient.email)),'UTF8')),'hex') IS DISTINCT FROM q.recipient_email_hash THEN
    RETURN jsonb_build_object('deniedReason','RECIPIENT_CHANGED'); END IF;
  member_role:=recipient.role;
  SELECT COALESCE(jsonb_agg(respondent_user_id),'[]'::jsonb) INTO adverse FROM public.case_respondents
    WHERE organization_id=org AND scope_id=s.id AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= checked_at AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE);
  IF adverse ? q.recipient_user_id OR EXISTS(SELECT FROM public.ue_authority_recusals WHERE organization_id=org
    AND principal_user_id=q.recipient_user_id AND resource_type='case' AND resource_id=case_id
    AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= checked_at
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE)) THEN RETURN NULL; END IF;
  IF q.recipient_role='grievor' THEN
    IF represented IS DISTINCT FROM q.recipient_user_id OR NOT COALESCE(member_role IN ('member','clerk','health_safety_rep','bargaining_committee','steward','officer','chief_steward','secretary_treasurer','vice_president','president','admin'),false)
      OR (has_grievance AND COALESCE(g.has_legal_implications,false)) THEN RETURN NULL; END IF;
  ELSIF q.recipient_role IN ('assigned_officer','assigned_steward') THEN
    IF NOT COALESCE(member_role IN ('health_safety_rep','bargaining_committee','steward','officer','chief_steward','secretary_treasurer','vice_president','president'),false) OR NOT EXISTS(SELECT FROM public.ue_authority_resource_relationships r
      WHERE r.organization_id=org AND r.principal_user_id=q.recipient_user_id AND r.resource_type='case' AND r.resource_id=case_id
        AND r.relation IN ('owner','assignee') AND r.origin='explicit' AND r.granted_by IS NOT NULL AND r.granted_by<>r.principal_user_id
        AND r.status='active' AND r.revoked_at IS NULL AND isfinite(r.effective_at) AND r.effective_at<=checked_at
        AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>checked_at AND r.expires_at>r.effective_at))
        AND (NOT COALESCE(g.has_legal_implications,false) OR r.privileged_access)) THEN RETURN NULL; END IF;
  ELSE RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(r)),'[]'::jsonb) INTO relationships FROM (
    SELECT id,organization_id,principal_user_id,resource_type,resource_id,relation,permissions,privileged_access,origin,granted_by,status,effective_at,expires_at,revoked_at
      FROM public.ue_authority_resource_relationships WHERE organization_id=org AND principal_user_id=q.recipient_user_id AND resource_type='case' AND resource_id=case_id) r;
  source_binding:=jsonb_build_object('reminder',jsonb_build_object('id',q.id,'organizationId',q.organization_id,'sourceTable',q.source_table,'sourceDeadlineId',q.source_deadline_id,
  'recipientId',q.recipient_user_id,'recipientRole',q.recipient_role,'recipientEmail',q.recipient_email,'recipientEmailHash',q.recipient_email_hash,
  'createdAt',to_char(q.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'scheduledFor',to_char(q.scheduled_for AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'offsetDays',q.offset_days,'kind',q.reminder_kind,'timezone',q.timezone,'template',q.message_template,'subject',q.message_subject),'caseId',case_id,'representedMember',represented,
    'dueDate',to_char(d.due_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'deadlineType',d.deadline_type,'confirmation',d.confirmation_status,'confirmedAt',to_char(d.confirmed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'confirmedBy',d.confirmed_by,
    'calculatedDue',to_char(d.calculated_due_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'overrideDue',to_char(d.override_due_date AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'provenance',d.calculation_provenance,'offsets',d.reminder_days);
  RETURN jsonb_build_object('organizationId',org,'caseId',case_id,'userId',q.recipient_user_id,'membershipRole',member_role,
    'representedMemberUserId',represented,'caseCreatedAt',CASE WHEN has_claim THEN c.created_at ELSE g.created_at END,
    'relationships',relationships,'checkedAt',checked_at,'recipientEmail',lower(btrim(recipient.email)),'recipientLocale',recipient.locale,
    'sourceHash',encode(sha256(convert_to(source_binding::text,'UTF8')),'hex'),'dueDate',d.due_date,'sourceTable',q.source_table,'sourceDeadlineId',q.source_deadline_id,
    'resource',jsonb_build_object('kind','case','id',case_id,'organizationId',org,'unitId',NULL,'territoryId',NULL,
      'classification',CASE WHEN has_grievance AND COALESCE(g.has_legal_implications,false) THEN 'privileged' ELSE 'standard' END,
      'confidential',CASE WHEN has_grievance THEN COALESCE(g.is_confidential,false) ELSE false END,'counselControlled',false,'adverseUserIds',adverse));
END;
$local_member_body$$local_member_replace$;

  profiles:='[{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_case_scope_amendment_authorized","signature":"public.ue_case_scope_amendment_authorized(uuid,uuid,uuid)","owner":"ue_v2_owner","language":"sql","volatility":"s","definer":false,"returns":"boolean","argumentNames":["row_org","row_case","rule_id"],"allArgumentTypes":["uuid","uuid","uuid"],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false},{"role":"union_eyes_system","grantable":false}],"bodyDigest":"16c4fe04f70c28a5f526bf13b9d0852bc89dd906cfab776b871de0d4b779d3b7"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_authority_guard_issuer","signature":"public.ue_authority_guard_issuer()","owner":"ue_v2_owner","language":"plpgsql","volatility":"v","definer":false,"returns":"trigger","argumentNames":null,"allArgumentTypes":[],"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}],"bodyDigest":"b6c0ca59bc272c9a7d78c3ca6c91f54cf44d9f609c471c1d83a36671b73080db"},{"schema":"public","strict":false,"leakproof":false,"returnsSet":false,"argumentModes":null,"defaultCount":0,"defaults":null,"parallel":"u","kind":"f","variadic":"-","cost":100,"rows":0,"support":"-","name":"ue_load_deadline_reminder","signature":"public.ue_load_deadline_reminder(uuid,jsonb,boolean)","owner":"nzila_auth_org_authority_reader","language":"plpgsql","volatility":"v","definer":true,"returns":"jsonb","argumentNames":["reminder_id","candidate","dispatch_lock"],"allArgumentTypes":["uuid","jsonb","boolean"],"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}],"bodyDigest":"7d4ebee808f73940befa7c6b36d35038071ef0ac0c50ab361ba8484125aa0701"}]'::jsonb;
  accepted_profiles:=profiles;

  FOR item IN SELECT value FROM jsonb_array_elements(profiles) LOOP
    SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
      WHERE p.oid=to_regprocedure(item->>'signature');
    IF NOT FOUND OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
      RAISE EXCEPTION 'Local member exact function or overload differs: %',item->>'signature'; END IF;
    observed:=jsonb_build_object('schema','public','name',f.proname,'signature',item->>'signature',
      'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
      'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
      'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
      'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
      'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(a.type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) a(type_oid))),
      'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig),
      'parallel',f.proparallel::text,'kind',f.prokind::text,'variadic',f.provariadic::regtype::text,
      'cost',f.procost,'rows',f.prorows,'support',f.prosupport::regproc::text);
    SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
      'grantable',a.is_grantable)),'[]'::jsonb) INTO observed_acl
      FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
    IF NOT EXISTS(SELECT FROM jsonb_array_elements(accepted_profiles) candidate
      WHERE candidate->>'signature'=item->>'signature' AND observed=(candidate-'executeAcl')
        AND observed_acl @> (candidate->'executeAcl') AND (candidate->'executeAcl') @> observed_acl
        AND jsonb_array_length(observed_acl)=jsonb_array_length(candidate->'executeAcl')) THEN
      RAISE EXCEPTION 'Local member exact source, metadata or ACL differs: %',item->>'signature'; END IF;
  END LOOP;

  IF (SELECT count(*) FROM pg_trigger WHERE tgfoid=to_regprocedure('public.ue_authority_guard_issuer()'))<>3 THEN
    RAISE EXCEPTION 'Local member exact issuer trigger set differs'; END IF;
  FOREACH relation IN ARRAY ARRAY['ue_authority_mandates','ue_authority_delegations','ue_authority_resource_relationships'] LOOP
    SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
      FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE x.tgrelid=to_regclass('public.'||relation) AND x.tgname='ue_authority_guard_issuer';
    IF NOT FOUND THEN RAISE EXCEPTION 'Local member required issuer trigger absent: %',relation; END IF;
    IF t.function_schema<>'public' OR t.proname<>'ue_authority_guard_issuer' OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype
      OR t.tgtype<>23 OR t.tgenabled<>'O' OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred
      OR t.tgqual IS NOT NULL OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Local member exact issuer trigger metadata differs: %',relation; END IF;
    IF NOT EXISTS(SELECT FROM pg_class c WHERE c.oid=t.tgrelid AND c.relkind='r'
      AND pg_get_userbyid(c.relowner)='ue_v2_owner' AND c.relrowsecurity AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION 'Local member protected issuer relation owner/RLS differs: %',relation; END IF;
  END LOOP;

  SELECT jsonb_object_agg(profile.value->>'signature',to_regprocedure(profile.value->>'signature')::oid::text)
    INTO after_oids FROM jsonb_array_elements(profiles) AS profile(value);
  IF before_oids IS DISTINCT FROM after_oids THEN
    RAISE EXCEPTION 'Local member preserving function OIDs differ'; END IF;
END $local_member_capacity$;
