-- Scoped0084 follows all platform dependencies, including final117, and immutable scoped0081.
DO $hs_workflow_forward$ BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'ue_hs_%') THEN RAISE EXCEPTION 'Partial H&S installation requires reconciliation';END IF;
  -- Declaration-only bootstrap phase; no functioning capability or journal qualification is implied.
  RETURN;
 END IF;
 EXECUTE $hs_workflow_forward_program$
-- Scoped0084: exact old0081 profiles, final117 helpers, preserving case-body replacement, then new workflow installation.
 DO $hs_workflow_old_profiles$ DECLARE expected jsonb:='[{"schema":"public","name":"ue_hs_case_authorized","signature":"public.ue_hs_case_authorized(uuid,uuid,text,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"b8d1a8ef93001b9001607552d3bbd40a077b71b4e79d4799f169c90faf786a37","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_case_id","requested_action","requested_kind"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_check_incident_audit","signature":"public.ue_hs_check_incident_audit()","owner":"nzila_auth_org_authority_reader","bodyDigest":"27f811758fda0347b0e3d87f2fa73856789826538d5f5f10f1a8fb66b09eec96","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_guard_binding","signature":"public.ue_hs_guard_binding()","owner":"nzila_auth_org_authority_reader","bodyDigest":"3131409eb674d632fa88748ec274d0284012463b4c71778f0c29f8aa64b70066","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_guard_incident","signature":"public.ue_hs_guard_incident()","owner":"ue_v2_owner","bodyDigest":"8fe7e79ab0e6beeef6e9916fae79fac1ebb6cb12f46c3e960703ca0ec0efa9d7","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_incident_audit_immutable","signature":"public.ue_hs_incident_audit_immutable()","owner":"ue_v2_owner","bodyDigest":"55d092bbd875e8e0211b8d801d3c92f781ac21046c0d97e044f274817942c7a9","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_incident_authorized","signature":"public.ue_hs_incident_authorized(uuid,uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"0f115f64e4c9e9480d59c7611942dcebe45250344303771acc6199346de14054","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_incident_id","requested_action"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_next_incident_number","signature":"public.ue_hs_next_incident_number(uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"90800f15331b18a6f7f269dfe69169a591e9cbec6c0bacc3e60411df7a0ce5d3","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"text","returnsSet":false,"argumentNames":["row_org"],"argumentModes":null,"allArgumentTypes":["uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Current exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Current exact source function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Current exact source function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Current exact source function execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $hs_workflow_old_profiles$;
 DO $hs_workflow_shared_profiles$ DECLARE expected jsonb:='[{"schema":"public","name":"ue_case_domain_row_current","signature":"public.ue_case_domain_row_current(xid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"4c8b95f65928162a5ddc571447f4ebd2807d613e1cb4b22ad49f8602ab8a1334","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_xmin"],"argumentModes":null,"allArgumentTypes":["xid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_case_domain_authorized","signature":"public.ue_case_domain_authorized(uuid,uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"83800a625ed7068067f783d21457efe0c431cfa8428c0a2b031d33a423840c10","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_case_id","requested_action"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_case_person_source_v1","signature":"public.ue_case_person_source_v1(uuid,uuid,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"c06dd6e2d1aa4da6af801d222b86701c0f7e429ef82d839b5f9124aead8d9403","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["row_org","target_case","proposed_legacy"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","uuid"],"defaultCount":1,"defaults":"NULL::uuid","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}]},{"schema":"public","name":"ue_case_person_projection_read_v1","signature":"public.ue_case_person_projection_read_v1(uuid,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"f966264acd759e7a9d4bfa47af30cb0e8f3187bda08100addf1923d0bde081f7","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_case_id"],"argumentModes":null,"allArgumentTypes":["uuid","uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false}]},{"schema":"public","name":"ue_case_represented_identity_v1","signature":"public.ue_case_represented_identity_v1(uuid,uuid,uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"2f049ef1fc6d8cd7573bb8b63942ab4e000514652f64ac3d5eaafd86fce12902","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["row_org","target_case","proposed_legacy"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","uuid"],"defaultCount":1,"defaults":"NULL::uuid","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Current exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Current exact source function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Current exact source function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Current exact source function execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $hs_workflow_shared_profiles$;
 DO $owner_prepare$ DECLARE prior jsonb;BEGIN
 IF current_user<>'ue_v2_owner' AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Protected programme installer required';END IF;
 IF has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Protected reader must initially have no CREATE';END IF;
 SELECT topology INTO prior FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
 ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') source_topology;
 IF prior IS NULL THEN RAISE EXCEPTION 'Complete installer database/schema context required';END IF;
 PERFORM set_config('ue.hsworkflow_forward.install_topology',prior::text,true);
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'GRANT CREATE ON SCHEMA public TO ue_v2_owner';END IF;
 END $owner_prepare$;
 GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader;
 CREATE OR REPLACE FUNCTION public.ue_hs_case_authorized(row_org uuid, target_case_id uuid, requested_action text, requested_kind text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_body$
#variable_conflict use_variable
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),''); member_role text; checked_at timestamptz;
  delegated uuid; delegator text; s record; c record; g record; has_claim boolean; has_grievance boolean; person_identity jsonb;
  privileged boolean:=false; confidential boolean:=false; primary_only boolean:=requested_action IN ('case:disclose_to_member','case:export_sealed_evidence','case:close');
  power text:=replace(requested_action,'case:',''); allowed boolean:=false;
  prior_org text:=current_setting('ue.case_domain_org',true); prior_case text:=current_setting('ue.case_domain_case',true);
  prior_people text:=current_setting('ue.case_domain_people',true);
BEGIN
  <<decision>>
  BEGIN
  IF actor IS NULL OR (requested_kind NOT IN ('claim','grievance') OR requested_kind IS NULL OR requested_action NOT IN ('case:read_third_party_restricted','case:write_notes','case:transition'))
    OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN EXIT decision; END IF;
  PERFORM set_config('ue.case_domain_org',row_org::text,true);
  PERFORM set_config('ue.case_domain_case',target_case_id::text,true);
  PERFORM set_config('ue.case_domain_people',ARRAY[actor]::text,true);
  IF NOT primary_only AND NULLIF(current_setting('app.authority_delegation_id',true),'') IS NOT NULL THEN
    BEGIN delegated:=current_setting('app.authority_delegation_id',true)::uuid; EXCEPTION WHEN invalid_text_representation THEN EXIT decision; END;
    SELECT delegator_user_id INTO delegator FROM public.ue_authority_delegations
      WHERE id=delegated AND organization_id=row_org AND delegate_user_id=actor;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0))
    FROM (SELECT DISTINCT person FROM unnest(ARRAY[actor,delegator]) person WHERE person IS NOT NULL ORDER BY person) people;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||target_case_id::text,0));
  PERFORM set_config('ue.case_domain_people',array_remove(ARRAY[actor,delegator],NULL)::text,true);
  SELECT a.id,a.organization_id,a.case_id,a.claim_id,a.grievance_id,a.unit_id,a.territory_id,a.grievance_mirror_id,a.mirror_recorded_at,a.mirror_recorded_by,u.organization_id AS unit_org,t.organization_id AS territory_org,CASE WHEN u.organization_id=row_org AND u.status::text='active' AND u.archived_at IS NULL THEN u.id END AS live_unit,
    CASE WHEN t.organization_id=row_org AND t.retired_at IS NULL AND length(btrim(t.source_instrument))>0 THEN t.id END AS live_territory
    INTO s FROM public.case_authority_scopes a LEFT JOIN public.bargaining_units u ON u.id=a.unit_id
    LEFT JOIN public.case_territories t ON t.id=a.territory_id WHERE a.organization_id=row_org AND a.case_id=target_case_id;
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource,0))
    FROM (SELECT DISTINCT resource FROM unnest(ARRAY[s.live_unit::text,s.live_territory::text]) resource WHERE resource IS NOT NULL ORDER BY resource) resources;
  SELECT organization_id,CASE WHEN organization_id=row_org AND status::text='active' AND archived_at IS NULL THEN id END INTO s.unit_org,s.live_unit FROM public.bargaining_units WHERE id=s.unit_id;
  SELECT organization_id,CASE WHEN organization_id=row_org AND retired_at IS NULL AND length(btrim(source_instrument))>0 THEN id END INTO s.territory_org,s.live_territory FROM public.case_territories WHERE id=s.territory_id;
  checked_at:=clock_timestamp();
  IF user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN EXIT decision; END IF;
  SELECT lower(m.role) INTO member_role FROM user_management.organization_users m JOIN user_management.users u USING(user_id)
    WHERE m.organization_id=row_org AND m.user_id=actor AND m.is_active AND u.is_active AND u.lifecycle_state='active';
  IF NOT FOUND OR (SELECT count(*) FROM user_management.organization_users WHERE organization_id=row_org AND user_id=actor)<>1 THEN EXIT decision; END IF;
  SELECT id,claim_id,member_id INTO c FROM public.claims WHERE organization_id=row_org AND claim_id=target_case_id;has_claim:=FOUND;
  SELECT id,created_by,grievant_id,represented_member_user_id,has_legal_implications,is_confidential INTO g
    FROM public.grievances WHERE organization_id=row_org AND id=target_case_id;has_grievance:=FOUND;
  IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;
  IF (requested_kind='claim' AND NOT has_claim) OR (requested_kind='grievance' AND (has_claim OR NOT has_grievance)) THEN EXIT decision; END IF;
  IF has_grievance THEN
    DECLARE prior_person_org text:=current_setting('ue.person_identity_org',true);
 prior_person_case text:=current_setting('ue.person_identity_case',true);
 BEGIN
  PERFORM set_config('ue.person_identity_org',row_org::text,true);
  PERFORM set_config('ue.person_identity_case',target_case_id::text,true);
  person_identity:=public.ue_case_person_source_v1(row_org,target_case_id,NULL::uuid);
  PERFORM set_config('ue.person_identity_org',coalesce(prior_person_org,''),true);
  PERFORM set_config('ue.person_identity_case',coalesce(prior_person_case,''),true);
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('ue.person_identity_org',coalesce(prior_person_org,''),true);
  PERFORM set_config('ue.person_identity_case',coalesce(prior_person_case,''),true);
  RAISE;
 END;
    IF person_identity IS NULL THEN EXIT decision; END IF;
  END IF;
  IF (SELECT count(*) FROM public.case_authority_scopes WHERE organization_id=row_org AND case_id=target_case_id)>1 THEN EXIT decision; END IF;
  IF has_claim AND has_grievance THEN
    IF s.id IS NULL OR s.claim_id IS DISTINCT FROM target_case_id OR s.grievance_id IS NOT NULL
      OR s.grievance_mirror_id IS DISTINCT FROM target_case_id OR s.mirror_recorded_at IS NULL OR NOT isfinite(s.mirror_recorded_at)
      OR s.mirror_recorded_at>checked_at OR s.mirror_recorded_by IS NULL OR length(s.mirror_recorded_by) NOT BETWEEN 1 AND 255 OR s.mirror_recorded_by<>btrim(s.mirror_recorded_by) OR s.mirror_recorded_by ~ '[[:cntrl:]]'
      OR g.represented_member_user_id IS DISTINCT FROM c.member_id THEN EXIT decision; END IF;
  ELSIF s.id IS NOT NULL AND ((has_claim AND s.claim_id IS DISTINCT FROM target_case_id) OR (has_grievance AND s.grievance_id IS DISTINCT FROM target_case_id)) THEN EXIT decision; END IF;
  IF (s.unit_id IS NOT NULL AND s.unit_org IS DISTINCT FROM row_org) OR (s.territory_id IS NOT NULL AND s.territory_org IS DISTINCT FROM row_org) THEN EXIT decision; END IF;
  -- An unresolved person withholds only that derived member relationship; independent staff/creator authority remains subject to every restriction below.
  IF s.territory_id IS NOT NULL AND s.live_territory IS NULL THEN s.live_territory:=NULL; END IF;
  IF EXISTS(SELECT FROM public.ue_authority_recusals WHERE organization_id=row_org AND principal_user_id=actor
      AND resource_type='case' AND resource_id=target_case_id AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= checked_at
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE))
    OR EXISTS(SELECT FROM public.case_respondents WHERE organization_id=row_org AND scope_id=s.id
      AND respondent_user_id=actor AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= checked_at AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE)) THEN EXIT decision; END IF;
  privileged:=has_grievance AND COALESCE(g.has_legal_implications,false);confidential:=has_grievance AND COALESCE(g.is_confidential,false);
  IF requested_action='case:comment' AND NOT privileged AND
    ((has_claim AND c.member_id=actor) OR (NOT has_claim AND (g.created_by=actor OR (person_identity->>'canonicalUserId')=actor))) THEN allowed:=true; END IF;
  IF requested_action<>'case:assign' AND member_role IN ('health_safety_rep','bargaining_committee','steward','officer','chief_steward','secretary_treasurer','vice_president','president') AND EXISTS(SELECT FROM public.ue_authority_resource_relationships r
    WHERE r.organization_id=row_org AND r.resource_type='case' AND r.resource_id=target_case_id AND r.principal_user_id=actor AND r.status='active' AND r.revoked_at IS NULL AND isfinite(r.effective_at)
  AND r.effective_at<=checked_at AND (r.expires_at IS NULL OR (isfinite(r.expires_at) AND r.expires_at>checked_at AND r.expires_at>r.effective_at))
      AND r.origin='explicit' AND r.granted_by IS NOT NULL AND r.granted_by<>actor
      AND array_position(r.permissions,NULL) IS NULL AND NOT EXISTS(SELECT FROM unnest(r.permissions) permission WHERE permission='' OR permission<>btrim(permission))
      AND (r.relation IN ('owner','assignee') OR (NOT primary_only AND r.relation='collaborator' AND power=ANY(r.permissions)))
      AND (NOT privileged OR r.privileged_access)) THEN allowed:=true; END IF;
  IF NOT primary_only AND (NOT privileged OR requested_action='case:assign') AND member_role IN ('officer','chief_steward','secretary_treasurer','vice_president','president') AND EXISTS(
    SELECT FROM public.ue_authority_mandates m WHERE m.organization_id=row_org AND m.principal_user_id=actor AND m.kind='supervisory'
      AND m.status='active' AND m.revoked_at IS NULL AND isfinite(m.effective_at)
  AND m.effective_at<=checked_at AND (m.expires_at IS NULL OR (isfinite(m.expires_at) AND m.expires_at>checked_at AND m.expires_at>m.effective_at)) AND m.expires_at IS NOT NULL AND NOT EXISTS(SELECT FROM public.ue_authority_acceptances invalid WHERE invalid.organization_id=row_org AND invalid.instrument_type='mandate' AND invalid.instrument_id=m.id AND invalid.accepted_by=actor AND (NOT isfinite(invalid.accepted_at) OR invalid.accepted_at>checked_at)) AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances a
  WHERE a.organization_id=row_org AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=actor
    AND isfinite(a.accepted_at) AND a.accepted_at<=checked_at)) AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
      AND length(btrim(m.source_instrument))>0 AND m.granted_by<>actor AND (CASE WHEN m.scope IS NULL OR jsonb_typeof(m.scope)<>'object' THEN false ELSE
    (m.scope-ARRAY['unitIds','territoryIds','resourceIds','accountIds','classificationCeiling'])='{}'::jsonb
    AND (NOT(m.scope ? 'classificationCeiling') OR m.scope->'classificationCeiling' IN ('"standard"'::jsonb,'"confidential"'::jsonb))
    AND NOT EXISTS(SELECT FROM jsonb_each(m.scope) field WHERE field.key IN ('unitIds','territoryIds','resourceIds','accountIds')
      AND (jsonb_typeof(field.value)<>'array' OR EXISTS(
        SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(field.value)='array' THEN field.value ELSE '[]'::jsonb END) item
        WHERE jsonb_typeof(item)<>'string' OR item#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
    END)
      AND NOT(m.powers && ARRAY['read_privileged','close','disclose_to_member','export_sealed_evidence','case:close','case:disclose_to_member','case:export_sealed_evidence'])
      AND power=ANY(m.powers) AND (NOT confidential OR m.scope->>'classificationCeiling'='confidential')
      AND (m.scope->'resourceIds' ? target_case_id::text OR (s.live_unit IS NOT NULL AND m.scope->'unitIds' ? s.live_unit::text)
        OR (s.live_territory IS NOT NULL AND m.scope->'territoryIds' ? s.live_territory::text))) THEN allowed:=true; END IF;
  IF NOT primary_only AND NOT privileged AND delegated IS NOT NULL AND delegator IS NOT NULL
    AND NOT EXISTS(SELECT FROM public.case_respondents WHERE organization_id=row_org AND scope_id=s.id AND respondent_user_id=delegator AND ((revoked_at IS NOT NULL AND isfinite(recorded_at) AND isfinite(revoked_at)
  AND revoked_at >= recorded_at AND revoked_at <= checked_at AND revoked_proposal_id IS NOT NULL
  AND revoked_by IS NOT NULL AND length(revoked_by) BETWEEN 1 AND 255 AND revoked_by=btrim(revoked_by)
  AND revoked_by !~ '[[:cntrl:]]') IS NOT TRUE))
    AND NOT EXISTS(SELECT FROM public.ue_authority_recusals WHERE organization_id=row_org AND principal_user_id=delegator
      AND resource_type='case' AND resource_id=target_case_id AND ((lifted_at IS NOT NULL AND isfinite(declared_at) AND isfinite(lifted_at)
  AND lifted_at >= declared_at AND lifted_at <= checked_at
  AND lifted_by IS NOT NULL AND lifted_by <> principal_user_id
  AND length(lifted_by) BETWEEN 1 AND 255 AND lifted_by = btrim(lifted_by)
  AND lifted_by !~ '[[:cntrl:]]') IS NOT TRUE))
    AND (SELECT count(*) FROM user_management.organization_users WHERE organization_id=row_org AND user_id=delegator)=1
    AND EXISTS(SELECT FROM user_management.organization_users m JOIN user_management.users u USING(user_id)
      WHERE m.organization_id=row_org AND m.user_id=delegator AND m.is_active AND u.is_active AND u.lifecycle_state='active')
    AND EXISTS(SELECT FROM public.ue_authority_delegations d WHERE d.id=delegated AND d.organization_id=row_org AND d.delegate_user_id=actor
      AND d.delegator_user_id=delegator AND delegator<>actor AND d.status='active' AND d.revoked_at IS NULL AND isfinite(d.effective_at)
  AND d.effective_at<=checked_at AND (d.expires_at IS NULL OR (isfinite(d.expires_at) AND d.expires_at>checked_at AND d.expires_at>d.effective_at)) AND d.expires_at IS NOT NULL
      AND requested_action=ANY(d.actions) AND 'case'=ANY(d.resource_types) AND array_position(d.actions,NULL) IS NULL AND array_position(d.resource_types,NULL) IS NULL
      AND NOT EXISTS(SELECT FROM unnest(d.actions||d.resource_types) value WHERE value='' OR value<>btrim(value))
      AND NOT EXISTS(SELECT FROM public.ue_authority_acceptances invalid WHERE invalid.organization_id=row_org AND invalid.instrument_type='delegation' AND invalid.instrument_id=d.id AND invalid.accepted_by=actor AND (NOT isfinite(invalid.accepted_at) OR invalid.accepted_at>checked_at)) AND (NOT d.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances a
  WHERE a.organization_id=row_org AND a.instrument_type='delegation' AND a.instrument_id=d.id AND a.accepted_by=actor
    AND isfinite(a.accepted_at) AND a.accepted_at<=checked_at))
      AND EXISTS(SELECT FROM public.ue_authority_mandates m WHERE m.organization_id=row_org AND m.principal_user_id=delegator AND m.kind='executive_office'
        AND m.status='active' AND m.revoked_at IS NULL AND isfinite(m.effective_at)
  AND m.effective_at<=checked_at AND (m.expires_at IS NULL OR (isfinite(m.expires_at) AND m.expires_at>checked_at AND m.expires_at>m.effective_at)) AND m.expires_at IS NOT NULL AND NOT EXISTS(SELECT FROM public.ue_authority_acceptances invalid WHERE invalid.organization_id=row_org AND invalid.instrument_type='mandate' AND invalid.instrument_id=m.id AND invalid.accepted_by=delegator AND (NOT isfinite(invalid.accepted_at) OR invalid.accepted_at>checked_at)) AND (NOT m.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances a
  WHERE a.organization_id=row_org AND a.instrument_type='mandate' AND a.instrument_id=m.id AND a.accepted_by=delegator
    AND isfinite(a.accepted_at) AND a.accepted_at<=checked_at)) AND cardinality(m.powers)>0 AND array_position(m.powers,NULL) IS NULL
  AND NOT EXISTS(SELECT FROM unnest(m.powers) power WHERE power='' OR power<>btrim(power))
        AND length(btrim(m.source_instrument))>0 AND m.granted_by<>delegator AND power=ANY(m.powers) AND (CASE WHEN m.scope IS NULL OR jsonb_typeof(m.scope)<>'object' THEN false ELSE
    (m.scope-ARRAY['unitIds','territoryIds','resourceIds','accountIds','classificationCeiling'])='{}'::jsonb
    AND (NOT(m.scope ? 'classificationCeiling') OR m.scope->'classificationCeiling' IN ('"standard"'::jsonb,'"confidential"'::jsonb))
    AND NOT EXISTS(SELECT FROM jsonb_each(m.scope) field WHERE field.key IN ('unitIds','territoryIds','resourceIds','accountIds')
      AND (jsonb_typeof(field.value)<>'array' OR EXISTS(
        SELECT FROM jsonb_array_elements(CASE WHEN jsonb_typeof(field.value)='array' THEN field.value ELSE '[]'::jsonb END) item
        WHERE jsonb_typeof(item)<>'string' OR item#>>'{}' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')))
    END)
        AND (m.scope->'resourceIds' ? target_case_id::text OR (s.live_unit IS NOT NULL AND m.scope->'unitIds' ? s.live_unit::text)
          OR (s.live_territory IS NOT NULL AND m.scope->'territoryIds' ? s.live_territory::text)))) THEN allowed:=true; END IF;
  END decision;
  PERFORM set_config('ue.case_domain_org',COALESCE(prior_org,''),true);
  PERFORM set_config('ue.case_domain_case',COALESCE(prior_case,''),true);
  PERFORM set_config('ue.case_domain_people',COALESCE(prior_people,''),true);
  RETURN allowed;
END;
$hs_body$;
 REVOKE CREATE ON SCHEMA public FROM nzila_auth_org_authority_reader;
 DO $owner_restore$ DECLARE prior jsonb:=NULLIF(current_setting('ue.hsworkflow_forward.install_topology',true),'')::jsonb;actual jsonb;BEGIN
 IF prior IS NULL THEN RAISE EXCEPTION 'Exact installer owner context preimage required';END IF;
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ue_v2_owner';END IF;
 SELECT topology INTO actual FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
 ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') source_topology;
 IF actual IS DISTINCT FROM prior OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Installer owner/schema/expanded ACL preservation or private CREATE revocation differs';END IF;
 PERFORM set_config('ue.hsworkflow_forward.install_topology','',true);
 END $owner_restore$;
 DO $hs_workflow_upgraded_profiles$ DECLARE expected jsonb:='[{"schema":"public","name":"ue_hs_case_authorized","signature":"public.ue_hs_case_authorized(uuid,uuid,text,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"2c7cd5d95b94e49f4ca8a604f9cba799fc010df7f8c54c7fd35b1ad91f639d30","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_case_id","requested_action","requested_kind"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_incident_authorized","signature":"public.ue_hs_incident_authorized(uuid,uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"0f115f64e4c9e9480d59c7611942dcebe45250344303771acc6199346de14054","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_incident_id","requested_action"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_next_incident_number","signature":"public.ue_hs_next_incident_number(uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"90800f15331b18a6f7f269dfe69169a591e9cbec6c0bacc3e60411df7a0ce5d3","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"text","returnsSet":false,"argumentNames":["row_org"],"argumentModes":null,"allArgumentTypes":["uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_guard_binding","signature":"public.ue_hs_guard_binding()","owner":"nzila_auth_org_authority_reader","bodyDigest":"3131409eb674d632fa88748ec274d0284012463b4c71778f0c29f8aa64b70066","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_guard_incident","signature":"public.ue_hs_guard_incident()","owner":"ue_v2_owner","bodyDigest":"8fe7e79ab0e6beeef6e9916fae79fac1ebb6cb12f46c3e960703ca0ec0efa9d7","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_check_incident_audit","signature":"public.ue_hs_check_incident_audit()","owner":"nzila_auth_org_authority_reader","bodyDigest":"27f811758fda0347b0e3d87f2fa73856789826538d5f5f10f1a8fb66b09eec96","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_incident_audit_immutable","signature":"public.ue_hs_incident_audit_immutable()","owner":"ue_v2_owner","bodyDigest":"55d092bbd875e8e0211b8d801d3c92f781ac21046c0d97e044f274817942c7a9","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Current exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Current exact source function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Current exact source function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Current exact source function execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $hs_workflow_upgraded_profiles$;
 -- BEGIN HEALTH_SAFETY_WORKFLOW_PROGRAM
 DO $hs_workflow_prerequisites$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='nzila_auth_org_authority_reader' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
  OR NOT has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE') OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') OR has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE WITH GRANT OPTION')
  OR pg_has_role('union_eyes_runtime','nzila_auth_org_authority_reader','MEMBER') OR pg_has_role('union_eyes_system','nzila_auth_org_authority_reader','MEMBER') THEN RAISE EXCEPTION 'Exact bounded H&S workflow reader role required';END IF;
 IF (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN('ue_hs_committee_case_contexts','ue_hs_intake_followups','joint_hs_committees') AND pg_get_userbyid(c.relowner)='ue_v2_owner' AND c.relrowsecurity AND c.relforcerowsecurity)<>3 THEN RAISE EXCEPTION 'Exact owned forced-RLS H&S workflow stores required';END IF;
 IF to_regprocedure('public.ue_hs_case_authorized(uuid,uuid,text,text)') IS NULL OR to_regprocedure('public.ue_case_domain_row_current(xid)') IS NULL OR to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN RAISE EXCEPTION 'Complete current H&S/canonical prerequisite functions required';END IF;
 IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN('ue_hs_metadata_administrator','ue_hs_committee_current','ue_hs_committee_options','ue_hs_context_write_guard','ue_hs_followup_write_guard','ue_hs_intake_completion_guard','ue_hs_workflow_audit_guard','ue_hs_workflow_audit_immutable')) THEN RAISE EXCEPTION 'Partial H&S workflow programme requires reconciliation';END IF;
 END $hs_workflow_prerequisites$;
 DO $owner_prepare$ DECLARE prior jsonb;BEGIN
 IF current_user<>'ue_v2_owner' AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Protected programme installer required';END IF;
 IF has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Protected reader must initially have no CREATE';END IF;
 SELECT topology INTO prior FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
 ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') source_topology;
 IF prior IS NULL THEN RAISE EXCEPTION 'Complete installer database/schema context required';END IF;
 PERFORM set_config('ue.hsworkflow.install_topology',prior::text,true);
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'GRANT CREATE ON SCHEMA public TO ue_v2_owner';END IF;
 END $owner_prepare$;
 GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader;
 GRANT SELECT(id,organization_id,committee_name,workplace_name,is_active) ON public.joint_hs_committees TO nzila_auth_org_authority_reader;
 GRANT SELECT(id,organization_id,incident_id,xmin) ON public.ue_hs_intake_followups TO nzila_auth_org_authority_reader;
 CREATE FUNCTION public.ue_hs_metadata_administrator(row_org uuid) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_workflow_body$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
BEGIN
 IF actor IS NULL OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||actor,0));
 RETURN ((row_org<>'00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(row_org,ARRAY['admin','president'])) OR (row_org='00000000-0000-0000-0000-000000000000'::uuid AND user_management.auth_business_org_authorized(row_org,ARRAY['executive']))) IS TRUE;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_metadata_administrator(row_org uuid) OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_metadata_administrator(row_org uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_metadata_administrator(row_org uuid) TO ue_v2_owner;
 GRANT EXECUTE ON FUNCTION public.ue_hs_metadata_administrator(row_org uuid) TO union_eyes_runtime;
CREATE FUNCTION public.ue_hs_committee_current(row_org uuid, target_committee uuid, target_case uuid, requested_kind text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_workflow_body$
DECLARE allowed boolean;prior_org text:=current_setting('ue.hscommittee.org',true);prior_id text:=current_setting('ue.hscommittee.id',true);
BEGIN
 IF (public.ue_hs_case_authorized(row_org,target_case,'case:read_third_party_restricted',requested_kind) AND public.ue_hs_case_authorized(row_org,target_case,'case:write_notes',requested_kind)) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM set_config('ue.hscommittee.org',row_org::text,true);PERFORM set_config('ue.hscommittee.id',target_committee::text,true);
 SELECT EXISTS(SELECT FROM public.joint_hs_committees WHERE organization_id=row_org AND id=target_committee AND is_active IS TRUE) INTO allowed;
 PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RETURN allowed;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RAISE;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_committee_current(row_org uuid, target_committee uuid, target_case uuid, requested_kind text) OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_committee_current(row_org uuid, target_committee uuid, target_case uuid, requested_kind text) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_committee_current(row_org uuid, target_committee uuid, target_case uuid, requested_kind text) TO ue_v2_owner;
 GRANT EXECUTE ON FUNCTION public.ue_hs_committee_current(row_org uuid, target_committee uuid, target_case uuid, requested_kind text) TO union_eyes_runtime;
CREATE FUNCTION public.ue_hs_committee_options(row_org uuid, target_case uuid, requested_kind text) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_workflow_body$
DECLARE answer jsonb;prior_org text:=current_setting('ue.hscommittee.org',true);prior_id text:=current_setting('ue.hscommittee.id',true);
BEGIN
 IF (public.ue_hs_case_authorized(row_org,target_case,'case:read_third_party_restricted',requested_kind) AND public.ue_hs_case_authorized(row_org,target_case,'case:write_notes',requested_kind)) IS NOT TRUE THEN RETURN '[]'::jsonb;END IF;
 PERFORM set_config('ue.hscommittee.org',row_org::text,true);PERFORM set_config('ue.hscommittee.id','',true);
 SELECT COALESCE(jsonb_agg(jsonb_build_object('id',id,'name',committee_name,'workplace',workplace_name) ORDER BY committee_name,id),'[]'::jsonb) INTO answer
 FROM (SELECT id,committee_name,workplace_name FROM public.joint_hs_committees WHERE organization_id=row_org AND is_active IS TRUE ORDER BY committee_name,id LIMIT 50) committee;
 PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RETURN answer;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hscommittee.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hscommittee.id',COALESCE(prior_id,''),true);RAISE;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_committee_options(row_org uuid, target_case uuid, requested_kind text) OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_committee_options(row_org uuid, target_case uuid, requested_kind text) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_committee_options(row_org uuid, target_case uuid, requested_kind text) TO ue_v2_owner;
 GRANT EXECUTE ON FUNCTION public.ue_hs_committee_options(row_org uuid, target_case uuid, requested_kind text) TO union_eyes_runtime;
CREATE FUNCTION public.ue_hs_context_write_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_workflow_body$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');kind text;
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HS_CONTEXT_RETAINED' USING ERRCODE='42501';END IF;
 kind:=CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END;
 IF actor IS NULL OR num_nonnulls(NEW.claim_id,NEW.grievance_id)<>1 OR (public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:read_third_party_restricted',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:write_notes',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)) IS NOT TRUE THEN RAISE EXCEPTION 'CURRENT_RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status IS DISTINCT FROM 'proposed' OR NEW.proposed_by IS DISTINCT FROM actor OR NEW.version IS DISTINCT FROM 1
   OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL
   OR public.ue_hs_committee_current(NEW.organization_id,NEW.committee_id,COALESCE(NEW.claim_id,NEW.grievance_id),kind) IS NOT TRUE
   THEN RAISE EXCEPTION 'NEW_SOURCE_BACKED_COMMITTEE_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;
  NEW.proposed_at:=clock_timestamp();NEW.updated_at:=NEW.proposed_at;RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['status','reviewed_by','reviewed_at','revoked_by','revoked_at','version','updated_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['status','reviewed_by','reviewed_at','revoked_by','revoked_at','version','updated_at']) OR NEW.version IS DISTINCT FROM OLD.version
   THEN RAISE EXCEPTION 'HS_CONTEXT_SOURCE_AND_IDENTITY_IMMUTABLE' USING ERRCODE='42501';END IF;
 IF OLD.status='proposed' AND NEW.status='reviewed' THEN
  IF public.ue_hs_committee_current(NEW.organization_id,NEW.committee_id,COALESCE(NEW.claim_id,NEW.grievance_id),kind) IS NOT TRUE
   OR NEW.reviewed_by IS DISTINCT FROM actor OR NEW.revoked_by IS NOT NULL OR NEW.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'CURRENT_COMMITTEE_SOURCE_REVIEW_REQUIRED' USING ERRCODE='42501';END IF;
  NEW.reviewed_at:=clock_timestamp();
 ELSIF OLD.status IN('proposed','reviewed') AND NEW.status='revoked' THEN
  IF NEW.revoked_by IS DISTINCT FROM actor OR NEW.reviewed_by IS DISTINCT FROM OLD.reviewed_by OR NEW.reviewed_at IS DISTINCT FROM OLD.reviewed_at THEN RAISE EXCEPTION 'HS_CONTEXT_REVOCATION_PROVENANCE_REQUIRED' USING ERRCODE='42501';END IF;
  NEW.revoked_at:=clock_timestamp();
 ELSE RAISE EXCEPTION 'HS_CONTEXT_TRANSITION_UNAVAILABLE' USING ERRCODE='42501';END IF;
 NEW.version:=OLD.version+1;NEW.updated_at:=clock_timestamp();RETURN NEW;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_context_write_guard() OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_context_write_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_context_write_guard() TO ue_v2_owner;
 
CREATE FUNCTION public.ue_hs_followup_write_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_workflow_body$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');report record;prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HS_FOLLOWUP_RETAINED' USING ERRCODE='42501';END IF;
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_OP='INSERT' THEN
  PERFORM set_config('ue.hs.org',NEW.organization_id::text,true);PERFORM set_config('ue.hs.incident',NEW.incident_id::text,true);
  SELECT organization_id,incident_number,created_by,is_anonymous,created_at,xmin INTO report FROM public.workplace_incidents WHERE id=NEW.incident_id;
  IF NOT FOUND OR report.organization_id IS DISTINCT FROM NEW.organization_id OR report.incident_number IS DISTINCT FROM NEW.incident_number
   OR NOT public.ue_case_domain_row_current(report.xmin) OR report.created_at<transaction_timestamp()
   OR (report.is_anonymous IS NOT TRUE AND report.created_by IS DISTINCT FROM actor)
   OR NEW.authority_state IS DISTINCT FROM 'authority_pending' OR NEW.protocol_version IS DISTINCT FROM 1 OR NEW.version IS DISTINCT FROM 1
   OR NEW.owner_user_id IS NOT NULL OR NEW.claimed_at IS NOT NULL OR NEW.acknowledged_by IS NOT NULL OR NEW.acknowledged_at IS NOT NULL
   THEN RAISE EXCEPTION 'NEW_UNBOUND_HS_FOLLOWUP_REQUIRED' USING ERRCODE='42501';END IF;
  PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); NEW.created_at:=clock_timestamp();NEW.updated_at:=NEW.created_at;RETURN NEW;
 END IF;
 IF public.ue_hs_metadata_administrator(NEW.organization_id) IS NOT TRUE THEN RAISE EXCEPTION 'CURRENT_OPERATIONAL_ADMINISTRATOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF (to_jsonb(NEW)-ARRAY['owner_user_id','claimed_at','acknowledged_by','acknowledged_at','version','updated_at']) IS DISTINCT FROM
    (to_jsonb(OLD)-ARRAY['owner_user_id','claimed_at','acknowledged_by','acknowledged_at','version','updated_at']) OR NEW.version IS DISTINCT FROM OLD.version
  THEN RAISE EXCEPTION 'HS_FOLLOWUP_RECEIPT_AND_AUTHORITY_STATE_IMMUTABLE' USING ERRCODE='42501';END IF;
 IF NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN
  IF NEW.owner_user_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'HS_FOLLOWUP_OWNER_MUST_BE_CURRENT_ACTOR' USING ERRCODE='42501';END IF;
  NEW.claimed_at:=clock_timestamp();NEW.acknowledged_by:=NULL;NEW.acknowledged_at:=NULL;
 ELSIF NEW.owner_user_id=actor AND OLD.acknowledged_by IS NULL AND NEW.acknowledged_by=actor THEN
  IF NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN RAISE EXCEPTION 'HS_FOLLOWUP_CLAIM_CLOCK_IMMUTABLE' USING ERRCODE='42501';END IF;
  NEW.acknowledged_at:=clock_timestamp();
 ELSE RAISE EXCEPTION 'HS_FOLLOWUP_TRANSITION_UNAVAILABLE' USING ERRCODE='42501';END IF;
 NEW.version:=OLD.version+1;NEW.updated_at:=clock_timestamp();RETURN NEW;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RAISE;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_followup_write_guard() OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_followup_write_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_followup_write_guard() TO ue_v2_owner;
 
CREATE FUNCTION public.ue_hs_intake_completion_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_workflow_body$
DECLARE bound boolean;queued boolean;prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);prior_queue_org text:=current_setting('ue.hsworkflow.org',true);prior_queue_incident text:=current_setting('ue.hsworkflow.incident',true);
BEGIN
 PERFORM set_config('ue.hs.org',NEW.organization_id::text,true);PERFORM set_config('ue.hs.incident',NEW.id::text,true);
 PERFORM set_config('ue.hsworkflow.org',NEW.organization_id::text,true);PERFORM set_config('ue.hsworkflow.incident',NEW.id::text,true);
 SELECT EXISTS(SELECT FROM public.ue_health_safety_incident_bindings WHERE organization_id=NEW.organization_id AND incident_id=NEW.id) INTO bound;
 SELECT EXISTS(SELECT FROM public.ue_hs_intake_followups WHERE organization_id=NEW.organization_id AND incident_id=NEW.id AND public.ue_case_domain_row_current(xmin)) INTO queued;
 IF bound=queued THEN RAISE EXCEPTION 'HS_EXACTLY_ONE_HANDLING_OR_FOLLOWUP_REQUIRED' USING ERRCODE='23514';END IF;
 PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); PERFORM set_config('ue.hsworkflow.org',COALESCE(prior_queue_org,''),true);PERFORM set_config('ue.hsworkflow.incident',COALESCE(prior_queue_incident,''),true);RETURN NULL;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); PERFORM set_config('ue.hsworkflow.org',COALESCE(prior_queue_org,''),true);PERFORM set_config('ue.hsworkflow.incident',COALESCE(prior_queue_incident,''),true);RAISE;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_intake_completion_guard() OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_intake_completion_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_intake_completion_guard() TO ue_v2_owner;
 
CREATE FUNCTION public.ue_hs_workflow_audit_guard() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_workflow_body$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');expected_action text;anonymous boolean:=false;prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_TABLE_NAME='ue_hs_committee_case_contexts' THEN
  IF (public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:read_third_party_restricted',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:write_notes',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)) IS NOT TRUE THEN RAISE EXCEPTION 'CURRENT_RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501';END IF;
  expected_action:='health_safety.committee_context.'||NEW.status;
  IF (TG_OP='INSERT' AND NEW.proposed_by IS DISTINCT FROM actor) OR (TG_OP='UPDATE' AND NEW.status='reviewed' AND NEW.reviewed_by IS DISTINCT FROM actor)
   OR (TG_OP='UPDATE' AND NEW.status='revoked' AND NEW.revoked_by IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'HS_CONTEXT_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 ELSE
  IF TG_OP='INSERT' THEN
   PERFORM set_config('ue.hs.org',NEW.organization_id::text,true);PERFORM set_config('ue.hs.incident',NEW.incident_id::text,true);
   SELECT is_anonymous INTO anonymous FROM public.workplace_incidents WHERE organization_id=NEW.organization_id AND id=NEW.incident_id;
   expected_action:='health_safety.followup.opened';
  ELSE
   IF public.ue_hs_metadata_administrator(NEW.organization_id) IS NOT TRUE OR NEW.owner_user_id IS DISTINCT FROM actor THEN RAISE EXCEPTION 'CURRENT_OPERATIONAL_OWNER_REQUIRED' USING ERRCODE='42501';END IF;
   expected_action:=CASE WHEN NEW.owner_user_id IS DISTINCT FROM OLD.owner_user_id THEN 'health_safety.followup.ownership_taken' ELSE 'health_safety.followup.acknowledged' END;
  END IF;
 END IF;
 PERFORM set_config('ue.hsworkflow.audit_org',NEW.organization_id::text,true);PERFORM set_config('ue.hsworkflow.audit_id',NEW.id::text,true);PERFORM set_config('ue.hsworkflow.audit_type',TG_TABLE_NAME,true);
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_type=TG_TABLE_NAME AND a.resource_id=NEW.id::text AND a.action=expected_action
  AND a.details->>'version'=NEW.version::text AND a.details->>'outcome' IS DISTINCT FROM 'failure' AND a.content_hash IS NOT NULL
  AND public.ue_case_domain_row_current(a.xmin) AND isfinite(a.created_at) AND a.created_at>=NEW.updated_at AND a.created_at<=clock_timestamp()
  AND (CASE WHEN anonymous THEN a.user_id IS NULL AND a.details=jsonb_build_object('version',1,'authorityState','authority_pending') ELSE a.user_id=actor END))
  THEN RAISE EXCEPTION 'HS_WORKFLOW_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); PERFORM set_config('ue.hsworkflow.audit_org','',true);PERFORM set_config('ue.hsworkflow.audit_id','',true);PERFORM set_config('ue.hsworkflow.audit_type','',true);RETURN NULL;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); PERFORM set_config('ue.hsworkflow.audit_org','',true);PERFORM set_config('ue.hsworkflow.audit_id','',true);PERFORM set_config('ue.hsworkflow.audit_type','',true);RAISE;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_workflow_audit_guard() OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_workflow_audit_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_workflow_audit_guard() TO ue_v2_owner;
 
CREATE FUNCTION public.ue_hs_workflow_audit_immutable() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $hs_workflow_body$
BEGIN
 IF OLD.resource_type IN('ue_hs_committee_case_contexts','ue_hs_intake_followups') OR (TG_OP='UPDATE' AND NEW.resource_type IN('ue_hs_committee_case_contexts','ue_hs_intake_followups'))
  THEN RAISE EXCEPTION 'HS_WORKFLOW_AUDIT_IMMUTABLE' USING ERRCODE='23000';END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END;
$hs_workflow_body$;
 ALTER FUNCTION public.ue_hs_workflow_audit_immutable() OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION public.ue_hs_workflow_audit_immutable() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 
 
 REVOKE CREATE ON SCHEMA public FROM nzila_auth_org_authority_reader;
 DO $owner_restore$ DECLARE prior jsonb:=NULLIF(current_setting('ue.hsworkflow.install_topology',true),'')::jsonb;actual jsonb;BEGIN
 IF prior IS NULL THEN RAISE EXCEPTION 'Exact installer owner context preimage required';END IF;
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ue_v2_owner';END IF;
 SELECT topology INTO actual FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
 ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') source_topology;
 IF actual IS DISTINCT FROM prior OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Installer owner/schema/expanded ACL preservation or private CREATE revocation differs';END IF;
 PERFORM set_config('ue.hsworkflow.install_topology','',true);
 END $owner_restore$;
 CREATE POLICY ue_hs_committee_case_contexts_read ON public.ue_hs_committee_case_contexts AS PERMISSIVE FOR SELECT TO union_eyes_runtime USING (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_committee_case_contexts_read_authority ON public.ue_hs_committee_case_contexts AS RESTRICTIVE FOR SELECT TO union_eyes_runtime USING (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_committee_case_contexts_insert ON public.ue_hs_committee_case_contexts AS PERMISSIVE FOR INSERT TO union_eyes_runtime WITH CHECK (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_committee_case_contexts_insert_authority ON public.ue_hs_committee_case_contexts AS RESTRICTIVE FOR INSERT TO union_eyes_runtime WITH CHECK (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_committee_case_contexts_update ON public.ue_hs_committee_case_contexts AS PERMISSIVE FOR UPDATE TO union_eyes_runtime USING (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)) WITH CHECK (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_committee_case_contexts_update_authority ON public.ue_hs_committee_case_contexts AS RESTRICTIVE FOR UPDATE TO union_eyes_runtime USING (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)) WITH CHECK (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_committee_case_contexts_no_delete ON public.ue_hs_committee_case_contexts AS RESTRICTIVE FOR DELETE TO union_eyes_runtime USING (false);
CREATE POLICY ue_hs_committee_case_contexts_no_system ON public.ue_hs_committee_case_contexts AS RESTRICTIVE FOR ALL TO union_eyes_system USING (false) WITH CHECK (false);
CREATE POLICY ue_hs_intake_followups_read ON public.ue_hs_intake_followups AS PERMISSIVE FOR SELECT TO union_eyes_runtime USING (public.ue_hs_metadata_administrator(organization_id));
CREATE POLICY ue_hs_intake_followups_read_authority ON public.ue_hs_intake_followups AS RESTRICTIVE FOR SELECT TO union_eyes_runtime USING (public.ue_hs_metadata_administrator(organization_id));
CREATE POLICY ue_hs_intake_followups_insert ON public.ue_hs_intake_followups AS PERMISSIVE FOR INSERT TO union_eyes_runtime WITH CHECK (user_management.auth_business_org_authorized(organization_id,NULL::text[]));
CREATE POLICY ue_hs_intake_followups_insert_authority ON public.ue_hs_intake_followups AS RESTRICTIVE FOR INSERT TO union_eyes_runtime WITH CHECK (user_management.auth_business_org_authorized(organization_id,NULL::text[]));
CREATE POLICY ue_hs_intake_followups_update ON public.ue_hs_intake_followups AS PERMISSIVE FOR UPDATE TO union_eyes_runtime USING (public.ue_hs_metadata_administrator(organization_id)) WITH CHECK (public.ue_hs_metadata_administrator(organization_id));
CREATE POLICY ue_hs_intake_followups_update_authority ON public.ue_hs_intake_followups AS RESTRICTIVE FOR UPDATE TO union_eyes_runtime USING (public.ue_hs_metadata_administrator(organization_id)) WITH CHECK (public.ue_hs_metadata_administrator(organization_id));
CREATE POLICY ue_hs_intake_followups_no_delete ON public.ue_hs_intake_followups AS RESTRICTIVE FOR DELETE TO union_eyes_runtime USING (false);
CREATE POLICY ue_hs_intake_followups_no_system ON public.ue_hs_intake_followups AS RESTRICTIVE FOR ALL TO union_eyes_system USING (false) WITH CHECK (false);
CREATE POLICY ue_hs_context_committee_metadata ON public.joint_hs_committees AS PERMISSIVE FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.hscommittee.org',true),'') AND (NULLIF(current_setting('ue.hscommittee.id',true),'') IS NULL OR id::text=current_setting('ue.hscommittee.id',true)));
CREATE POLICY ue_hs_followup_completion_reader ON public.ue_hs_intake_followups AS PERMISSIVE FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.hsworkflow.org',true),'') AND incident_id::text=NULLIF(current_setting('ue.hsworkflow.incident',true),''));
CREATE POLICY ue_hs_workflow_audit_reader ON public.audit_logs AS PERMISSIVE FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.hsworkflow.audit_org',true),'') AND resource_id=NULLIF(current_setting('ue.hsworkflow.audit_id',true),'') AND resource_type=NULLIF(current_setting('ue.hsworkflow.audit_type',true),'') AND resource_type IN('ue_hs_committee_case_contexts','ue_hs_intake_followups'));
 CREATE TRIGGER ue_hs_context_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_hs_committee_case_contexts FOR EACH ROW EXECUTE FUNCTION public.ue_hs_context_write_guard();
 CREATE TRIGGER ue_hs_followup_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_hs_intake_followups FOR EACH ROW EXECUTE FUNCTION public.ue_hs_followup_write_guard();
 CREATE CONSTRAINT TRIGGER ue_hs_intake_completion_guard AFTER INSERT ON public.workplace_incidents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_intake_completion_guard();
 CREATE CONSTRAINT TRIGGER ue_hs_context_audit_guard AFTER INSERT OR UPDATE ON public.ue_hs_committee_case_contexts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_workflow_audit_guard();
 CREATE CONSTRAINT TRIGGER ue_hs_followup_audit_guard AFTER INSERT OR UPDATE ON public.ue_hs_intake_followups DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_workflow_audit_guard();
 CREATE TRIGGER ue_hs_workflow_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_hs_workflow_audit_immutable();
 DO $hs_workflow_final_profiles$ DECLARE expected jsonb:='[{"schema":"public","name":"ue_hs_metadata_administrator","signature":"public.ue_hs_metadata_administrator(uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"2807556cf0e39d7bf753cabb1b05af858733b48dec70f692edd6422d807a0747","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org"],"argumentModes":null,"allArgumentTypes":["uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_committee_current","signature":"public.ue_hs_committee_current(uuid,uuid,uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"8943b6a617153604fdf1aaf1b2a5bc0032df6317a0e1abde7d0a83e3314eed77","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_committee","target_case","requested_kind"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_committee_options","signature":"public.ue_hs_committee_options(uuid,uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"a954ecf8f6dc229c4c63b77f36c828afd60ae4c4d08547952646e8c3fb66987c","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"jsonb","returnsSet":false,"argumentNames":["row_org","target_case","requested_kind"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_context_write_guard","signature":"public.ue_hs_context_write_guard()","owner":"nzila_auth_org_authority_reader","bodyDigest":"24c1feceed595657737f1ff4c8c8eb98543b4f9f3cb96f338a7664c51f554cce","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_followup_write_guard","signature":"public.ue_hs_followup_write_guard()","owner":"nzila_auth_org_authority_reader","bodyDigest":"60e1277d6ecd8e6867b525f642e59e40fbf823f1396f9439ea58d70e6ccc4ed0","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_intake_completion_guard","signature":"public.ue_hs_intake_completion_guard()","owner":"nzila_auth_org_authority_reader","bodyDigest":"1e2b7ff687b260144f5847f57cce75e01ad7fd17f8c54e464ff89f362a6f50a7","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_workflow_audit_guard","signature":"public.ue_hs_workflow_audit_guard()","owner":"nzila_auth_org_authority_reader","bodyDigest":"e7e8ad48a05952e50eb5cd9562ec7bc72f22f084d2f08f2c9e0986fa998208db","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_workflow_audit_immutable","signature":"public.ue_hs_workflow_audit_immutable()","owner":"ue_v2_owner","bodyDigest":"7873a5b5fd6ca8e7f5eee731e2ab209029ecc526e9d143ed50fff3fc9c547fd3","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN RAISE EXCEPTION 'Current exact function overload differs: %',item->>'signature';END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'Current exact source function absent: %',item->>'signature';END IF;
  observed:=jsonb_build_object('schema',item->>'schema','name',f.proname,'signature',item->>'signature','owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
   'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
   'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(t,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) t)),
   'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantable',a.is_grantable)),'[]'::jsonb) INTO acl FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF observed IS DISTINCT FROM item-'executeAcl' OR jsonb_array_length(acl)<>jsonb_array_length(item->'executeAcl') OR NOT(acl @> (item->'executeAcl') AND (item->'executeAcl') @> acl) THEN RAISE EXCEPTION 'Current exact source function body/metadata/ACL differs: %',item->>'signature';END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'Current exact source function execution header differs: %',item->>'signature';END IF;
 END LOOP;
 END $hs_workflow_final_profiles$;
 -- END HEALTH_SAFETY_WORKFLOW_PROGRAM
$hs_workflow_forward_program$;
END $hs_workflow_forward$;
