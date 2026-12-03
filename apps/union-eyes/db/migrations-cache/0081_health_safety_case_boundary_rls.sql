-- Scoped authority phase follows ALL platform declarations, including the117 dependency.
-- Fresh source bootstrap declares RLS first; the registered exact post-auth compiler must finish installation after canonical helpers.
ALTER TABLE public.ue_health_safety_incident_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_health_safety_incident_bindings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $hs_scoped_forward$ BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL THEN
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname LIKE 'ue_hs_%') THEN RAISE EXCEPTION 'Partial H&S installation requires reconciliation';END IF;
  -- Declaration only; no functioning capability or journal qualification is implied.
  RETURN;
 END IF;
 EXECUTE $hs_scoped_program$
-- BEGIN HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM
DO $hs_prerequisites$ BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='nzila_auth_org_authority_reader' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
   OR NOT has_schema_privilege('nzila_auth_org_authority_reader','public','USAGE') OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Bounded canonical H&S reader required'; END IF;
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL OR to_regprocedure('public.ue_case_domain_row_current(xid)') IS NULL THEN RAISE EXCEPTION 'Canonical H&S case authority prerequisites absent'; END IF;
 IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN('ue_hs_case_authorized','ue_hs_incident_authorized','ue_hs_next_incident_number','ue_hs_guard_binding','ue_hs_guard_incident','ue_hs_check_incident_audit','ue_hs_incident_audit_immutable')) THEN RAISE EXCEPTION 'Partial H&S authority programme requires reconciliation'; END IF;
 END $hs_prerequisites$;
 DO $hs_helper_profiles$
DECLARE expected jsonb:='[{"schema":"public","name":"ue_case_domain_row_current","signature":"public.ue_case_domain_row_current(xid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"4c8b95f65928162a5ddc571447f4ebd2807d613e1cb4b22ad49f8602ab8a1334","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_xmin"],"argumentModes":null,"allArgumentTypes":["xid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}]'::jsonb; item jsonb; f record; actual jsonb; observed_acl jsonb;
BEGIN
 FOR item IN SELECT value FROM jsonb_array_elements(expected) LOOP
  IF (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=item->>'schema' AND p.proname=item->>'name')<>1 THEN
   RAISE EXCEPTION 'H&S canonical helper overload source differs: %',item->>'signature'; END IF;
  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang WHERE p.oid=to_regprocedure(item->>'signature');
  IF NOT FOUND THEN RAISE EXCEPTION 'H&S canonical helper absent: %',item->>'signature'; END IF;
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
   RAISE EXCEPTION 'H&S canonical helper exact body/metadata/ACL source differs: %',item->>'signature'; END IF;
  IF f.prokind<>'f' OR f.proparallel<>'u' OR f.procost<>100 OR f.prorows<>(CASE WHEN f.proretset THEN 1000 ELSE 0 END) OR f.provariadic<>0 OR f.prosupport<>0 THEN RAISE EXCEPTION 'H&S exact source execution header differs: %',item->>'signature';END IF;
 END LOOP;
END $hs_helper_profiles$;
 DO $owner_prepare$ DECLARE prior jsonb;BEGIN
 IF current_user<>'ue_v2_owner' AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolsuper) THEN RAISE EXCEPTION 'Protected programme installer required';END IF;
 IF has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Protected reader must initially have no CREATE';END IF;
 SELECT topology INTO prior FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
 ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') source_topology;
 IF prior IS NULL THEN RAISE EXCEPTION 'Complete installer database/schema context required';END IF;
 PERFORM set_config('ue.hs.install_topology',prior::text,true);
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'GRANT CREATE ON SCHEMA public TO ue_v2_owner';END IF;
 END $owner_prepare$;
 GRANT CREATE ON SCHEMA public TO nzila_auth_org_authority_reader;
 GRANT SELECT(id,organization_id,incident_number,is_anonymous,created_by,created_at,xmin) ON public.workplace_incidents TO nzila_auth_org_authority_reader;
 GRANT SELECT(organization_id,incident_id,claim_id,grievance_id,bound_by,bound_at) ON public.ue_health_safety_incident_bindings TO nzila_auth_org_authority_reader;
 GRANT SELECT(organization_id,user_id,action,resource_type,resource_id,details,created_at,content_hash,xmin) ON public.audit_logs TO nzila_auth_org_authority_reader;
 CREATE FUNCTION public.ue_hs_case_authorized(row_org uuid, target_case_id uuid, requested_action text, requested_kind text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_body$
#variable_conflict use_variable
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),''); member_role text; checked_at timestamptz;
  delegated uuid; delegator text; s record; c record; g record; has_claim boolean; has_grievance boolean;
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
  IF (SELECT count(*) FROM public.case_authority_scopes WHERE organization_id=row_org AND case_id=target_case_id)>1 THEN EXIT decision; END IF;
  IF has_claim AND has_grievance THEN
    IF s.id IS NULL OR s.claim_id IS DISTINCT FROM target_case_id OR s.grievance_id IS NOT NULL
      OR s.grievance_mirror_id IS DISTINCT FROM target_case_id OR s.mirror_recorded_at IS NULL OR NOT isfinite(s.mirror_recorded_at)
      OR s.mirror_recorded_at>checked_at OR s.mirror_recorded_by IS NULL OR length(s.mirror_recorded_by) NOT BETWEEN 1 AND 255 OR s.mirror_recorded_by<>btrim(s.mirror_recorded_by) OR s.mirror_recorded_by ~ '[[:cntrl:]]'
      OR g.represented_member_user_id IS DISTINCT FROM c.member_id THEN EXIT decision; END IF;
  ELSIF s.id IS NOT NULL AND ((has_claim AND s.claim_id IS DISTINCT FROM target_case_id) OR (has_grievance AND s.grievance_id IS DISTINCT FROM target_case_id)) THEN EXIT decision; END IF;
  IF (s.unit_id IS NOT NULL AND s.unit_org IS DISTINCT FROM row_org) OR (s.territory_id IS NOT NULL AND s.territory_org IS DISTINCT FROM row_org) THEN EXIT decision; END IF;
  IF has_grievance AND g.represented_member_user_id IS NOT NULL AND g.grievant_id IS NOT NULL AND g.represented_member_user_id<>g.grievant_id::text THEN EXIT decision; END IF;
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
    ((has_claim AND c.member_id=actor) OR (NOT has_claim AND (g.created_by=actor OR COALESCE(g.represented_member_user_id,g.grievant_id::text)=actor))) THEN allowed:=true; END IF;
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
 ALTER FUNCTION public.ue_hs_case_authorized(row_org uuid, target_case_id uuid, requested_action text, requested_kind text) OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_case_authorized(row_org uuid, target_case_id uuid, requested_action text, requested_kind text) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_case_authorized(row_org uuid, target_case_id uuid, requested_action text, requested_kind text) TO ue_v2_owner;
 GRANT EXECUTE ON FUNCTION public.ue_hs_case_authorized(row_org uuid, target_case_id uuid, requested_action text, requested_kind text) TO union_eyes_runtime;
CREATE FUNCTION public.ue_hs_incident_authorized(row_org uuid, target_incident_id uuid, requested_action text) RETURNS boolean LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_body$
DECLARE binding record; allowed boolean:=false; prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF requested_action NOT IN('case:read_third_party_restricted','case:write_notes','case:transition')
   OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RETURN false; END IF;
 PERFORM set_config('ue.hs.org',row_org::text,true);PERFORM set_config('ue.hs.incident',target_incident_id::text,true);
 SELECT claim_id,grievance_id INTO binding FROM public.ue_health_safety_incident_bindings WHERE organization_id=row_org AND incident_id=target_incident_id;
 IF FOUND THEN
  allowed:=public.ue_hs_case_authorized(row_org,COALESCE(binding.claim_id,binding.grievance_id),'case:read_third_party_restricted',CASE WHEN binding.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)
    AND (requested_action='case:read_third_party_restricted' OR public.ue_hs_case_authorized(row_org,COALESCE(binding.claim_id,binding.grievance_id),requested_action,CASE WHEN binding.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
 END IF;
 PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RETURN allowed;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RAISE;
END;
$hs_body$;
 ALTER FUNCTION public.ue_hs_incident_authorized(row_org uuid, target_incident_id uuid, requested_action text) OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_incident_authorized(row_org uuid, target_incident_id uuid, requested_action text) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_incident_authorized(row_org uuid, target_incident_id uuid, requested_action text) TO ue_v2_owner;
 GRANT EXECUTE ON FUNCTION public.ue_hs_incident_authorized(row_org uuid, target_incident_id uuid, requested_action text) TO union_eyes_runtime;
CREATE FUNCTION public.ue_hs_next_incident_number(row_org uuid) RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_body$
DECLARE prefix text:='INC-'||to_char(clock_timestamp() AT TIME ZONE 'UTC','YYYY')||'-';last_sequence bigint;answer text;
 prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 IF current_setting('transaction_isolation')<>'read committed' THEN RAISE EXCEPTION 'Incident allocation requires READ COMMITTED' USING ERRCODE='25001'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('record_number:workplace_incidents:'||row_org::text||':'||prefix,0));
 IF user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ue.hs.org',row_org::text,true);PERFORM set_config('ue.hs.incident','',true);
 SELECT COALESCE(MAX(CAST(substring(incident_number FROM length(prefix)+1) AS bigint)),0) INTO last_sequence
   FROM public.workplace_incidents WHERE organization_id=row_org AND incident_number ~ ('^'||prefix||'[0-9]{1,18}$');
 answer:=prefix||CASE WHEN length((last_sequence+1)::text)<4 THEN lpad((last_sequence+1)::text,4,'0') ELSE (last_sequence+1)::text END;
 PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RETURN answer;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RAISE;
END;
$hs_body$;
 ALTER FUNCTION public.ue_hs_next_incident_number(row_org uuid) OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_next_incident_number(row_org uuid) FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_next_incident_number(row_org uuid) TO ue_v2_owner;
 GRANT EXECUTE ON FUNCTION public.ue_hs_next_incident_number(row_org uuid) TO union_eyes_runtime;
CREATE FUNCTION public.ue_hs_guard_binding() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_body$
DECLARE report record; actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'HS_BINDING_IMMUTABLE' USING ERRCODE='42501'; END IF;
 IF actor IS NULL OR NEW.bound_by IS DISTINCT FROM actor OR num_nonnulls(NEW.claim_id,NEW.grievance_id)<>1
   OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_BINDER_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NOT public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:read_third_party_restricted',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END)
   OR NOT public.ue_hs_case_authorized(NEW.organization_id,COALESCE(NEW.claim_id,NEW.grievance_id),'case:write_notes',CASE WHEN NEW.claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) THEN RAISE EXCEPTION 'RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501'; END IF;
 PERFORM set_config('ue.hs.org',NEW.organization_id::text,true);PERFORM set_config('ue.hs.incident',NEW.incident_id::text,true);
 SELECT organization_id,is_anonymous,created_by,created_at,xmin INTO report FROM public.workplace_incidents WHERE id=NEW.incident_id;
 IF NOT FOUND OR report.organization_id IS DISTINCT FROM NEW.organization_id OR report.is_anonymous IS DISTINCT FROM false
   OR report.created_by IS DISTINCT FROM actor OR NOT public.ue_case_domain_row_current(report.xmin)
   OR report.created_at<transaction_timestamp() THEN RAISE EXCEPTION 'NEW_ATTRIBUTED_HS_INTAKE_REQUIRED: historical or anonymous reports cannot be linked' USING ERRCODE='42501'; END IF;
 NEW.bound_at:=clock_timestamp();PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RETURN NEW;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RAISE;
END;
$hs_body$;
 ALTER FUNCTION public.ue_hs_guard_binding() OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_guard_binding() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_guard_binding() TO ue_v2_owner;
 
CREATE FUNCTION public.ue_hs_guard_incident() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $hs_body$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'HS_REPORT_RETAINED: archive through governed handling' USING ERRCODE='42501'; END IF;
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.status IS DISTINCT FROM 'reported' OR NEW.closed_date IS NOT NULL OR NEW.claim_id IS NOT NULL
    OR NEW.investigator_id IS NOT NULL OR NEW.investigation_completed_date IS NOT NULL OR NEW.reported_by_id IS NOT NULL OR NEW.injured_person_id IS NOT NULL
    OR (NEW.is_anonymous IS TRUE AND (NEW.created_by IS DISTINCT FROM 'anonymous' OR NEW.reported_by_id IS NOT NULL OR NEW.reported_by_name IS NOT NULL))
    OR (NEW.is_anonymous IS DISTINCT FROM true AND NEW.created_by IS DISTINCT FROM actor)
    THEN RAISE EXCEPTION 'HS_INTAKE_PROVENANCE_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NEW.incident_number IS DISTINCT FROM public.ue_hs_next_incident_number(NEW.organization_id) THEN RAISE EXCEPTION 'SERVER_HS_INCIDENT_NUMBER_REQUIRED' USING ERRCODE='42501'; END IF;
  NEW.is_anonymous:=COALESCE(NEW.is_anonymous,false);NEW.updated_by:=CASE WHEN NEW.is_anonymous THEN NULL ELSE actor END;
  NEW.created_at:=clock_timestamp();NEW.reported_date:=NEW.created_at;NEW.updated_at:=NEW.created_at;
  RETURN NEW;
 END IF;
 IF (to_jsonb(NEW)-ARRAY['incident_type','severity','incident_date','location_description','description','department_name','what_happened','task_being_performed','equipment_involved','materials_involved','witnesses_present','witness_names','witness_statements','injured_person_name','body_part_affected','injury_nature','treatment_provided','root_cause_analysis','corrective_actions_summary','immediate_actions_taken','status','closed_date','investigation_completed_date','updated_at','updated_by']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['incident_type','severity','incident_date','location_description','description','department_name','what_happened','task_being_performed','equipment_involved','materials_involved','witnesses_present','witness_names','witness_statements','injured_person_name','body_part_affected','injury_nature','treatment_provided','root_cause_analysis','corrective_actions_summary','immediate_actions_taken','status','closed_date','investigation_completed_date','updated_at','updated_by'])
   THEN RAISE EXCEPTION 'HS_IDENTITY_AND_PROVENANCE_IMMUTABLE' USING ERRCODE='42501'; END IF;
 IF OLD.status='archived' OR NOT public.ue_hs_incident_authorized(NEW.organization_id,NEW.id,'case:write_notes') THEN RAISE EXCEPTION 'RESTRICTED_CASE_HANDLING_REQUIRED' USING ERRCODE='42501'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status THEN
  IF NOT public.ue_hs_incident_authorized(NEW.organization_id,NEW.id,'case:transition')
    OR NOT ((OLD.status IN('reported','investigating') AND NEW.status='closed') OR NEW.status='archived') THEN RAISE EXCEPTION 'HS_TRANSITION_AUTHORITY_REQUIRED' USING ERRCODE='42501'; END IF;
  IF NEW.status='closed' THEN NEW.closed_date:=clock_timestamp();NEW.investigation_completed_date:=COALESCE(OLD.investigation_completed_date,NEW.closed_date); END IF;
 ELSIF NEW.closed_date IS DISTINCT FROM OLD.closed_date OR NEW.investigation_completed_date IS DISTINCT FROM OLD.investigation_completed_date THEN RAISE EXCEPTION 'HS_CLOSURE_CLOCK_IMMUTABLE' USING ERRCODE='42501'; END IF;
 NEW.updated_at:=clock_timestamp();NEW.updated_by:=actor;RETURN NEW;
END;
$hs_body$;
 ALTER FUNCTION public.ue_hs_guard_incident() OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION public.ue_hs_guard_incident() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 
 
CREATE FUNCTION public.ue_hs_check_incident_audit() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $hs_body$
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');expected_action text;
 prior_org text:=current_setting('ue.hs.org',true);prior_incident text:=current_setting('ue.hs.incident',true);
BEGIN
 IF actor IS NULL OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE THEN RAISE EXCEPTION 'LIVE_HS_AUDIT_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 IF (TG_OP='INSERT' AND NEW.is_anonymous IS DISTINCT FROM true AND NEW.created_by IS DISTINCT FROM actor)
  OR (TG_OP='UPDATE' AND NEW.updated_by IS DISTINCT FROM actor) THEN RAISE EXCEPTION 'HS_AUDIT_ACTOR_BOUNDARY_REQUIRED' USING ERRCODE='42501';END IF;
 expected_action:=CASE WHEN TG_OP='INSERT' THEN 'health_safety.incident.submitted' WHEN NEW.status IS DISTINCT FROM OLD.status THEN 'health_safety.incident.'||NEW.status ELSE 'health_safety.incident.corrected' END;
 PERFORM set_config('ue.hs.org',NEW.organization_id::text,true);PERFORM set_config('ue.hs.incident',NEW.id::text,true);
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_type='workplace_incidents' AND a.resource_id=NEW.id::text
   AND a.action=expected_action AND public.ue_case_domain_row_current(a.xmin) AND isfinite(a.created_at) AND a.created_at>=NEW.updated_at AND a.created_at<=clock_timestamp()
   AND a.content_hash IS NOT NULL AND a.details->>'outcome' IS DISTINCT FROM 'failure'
   AND (CASE WHEN TG_OP='INSERT' AND NEW.is_anonymous THEN a.user_id IS NULL
      AND a.details='{"reportingMode":"anonymous","caseBound":false}'::jsonb
     ELSE a.user_id=actor END)
   AND (TG_OP<>'INSERT' OR (a.details->>'reportingMode'=CASE WHEN NEW.is_anonymous THEN 'anonymous' ELSE 'attributed' END
    AND a.details->'caseBound'=to_jsonb(EXISTS(SELECT FROM public.ue_health_safety_incident_bindings b WHERE b.incident_id=NEW.id AND b.organization_id=NEW.organization_id))))) THEN
  RAISE EXCEPTION 'HS_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RETURN NULL;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.hs.org',COALESCE(prior_org,''),true);PERFORM set_config('ue.hs.incident',COALESCE(prior_incident,''),true); RAISE;
END;
$hs_body$;
 ALTER FUNCTION public.ue_hs_check_incident_audit() OWNER TO nzila_auth_org_authority_reader;
 REVOKE ALL ON FUNCTION public.ue_hs_check_incident_audit() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION public.ue_hs_check_incident_audit() TO ue_v2_owner;
 
CREATE FUNCTION public.ue_hs_incident_audit_immutable() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $hs_body$
BEGIN
 IF OLD.resource_type='workplace_incidents' OR (TG_OP='UPDATE' AND NEW.resource_type='workplace_incidents')
  THEN RAISE EXCEPTION 'HS_INCIDENT_AUDIT_IMMUTABLE' USING ERRCODE='23000';END IF;
 IF TG_OP='DELETE' THEN RETURN OLD;END IF;RETURN NEW;
END;
$hs_body$;
 ALTER FUNCTION public.ue_hs_incident_audit_immutable() OWNER TO ue_v2_owner;
 REVOKE ALL ON FUNCTION public.ue_hs_incident_audit_immutable() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 
 
 REVOKE CREATE ON SCHEMA public FROM nzila_auth_org_authority_reader;
 DO $owner_restore$ DECLARE prior jsonb:=NULLIF(current_setting('ue.hs.install_topology',true),'')::jsonb;actual jsonb;BEGIN
 IF prior IS NULL THEN RAISE EXCEPTION 'Exact installer owner context preimage required';END IF;
 IF NOT (prior->>'ownerPublicCreate')::boolean THEN EXECUTE 'REVOKE CREATE ON SCHEMA public FROM ue_v2_owner';END IF;
 SELECT topology INTO actual FROM (SELECT jsonb_build_object('databaseOwner',pg_get_userbyid(d.datdba),'schemaOwner',pg_get_userbyid(n.nspowner),
 'ownerPublicCreate',has_schema_privilege('ue_v2_owner',n.oid,'CREATE'),
 'acl',(SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,'grantor',pg_get_userbyid(a.grantor),'privilege',a.privilege_type,'grantable',a.is_grantable)
 ORDER BY CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,pg_get_userbyid(a.grantor),a.privilege_type),'[]'::jsonb) FROM aclexplode(COALESCE(n.nspacl,acldefault('n',n.nspowner))) a)) AS topology
 FROM pg_database d CROSS JOIN pg_namespace n WHERE d.datname=current_database() AND n.nspname='public') source_topology;
 IF actual IS DISTINCT FROM prior OR has_schema_privilege('nzila_auth_org_authority_reader','public','CREATE') THEN RAISE EXCEPTION 'Installer owner/schema/expanded ACL preservation or private CREATE revocation differs';END IF;
 PERFORM set_config('ue.hs.install_topology','',true);
 END $owner_restore$;
 CREATE POLICY ue_hs_restricted_read ON public.workplace_incidents AS RESTRICTIVE FOR SELECT TO union_eyes_runtime USING (public.ue_hs_incident_authorized(organization_id,id,'case:read_third_party_restricted'));
CREATE POLICY ue_hs_restricted_update ON public.workplace_incidents AS RESTRICTIVE FOR UPDATE TO union_eyes_runtime USING (public.ue_hs_incident_authorized(organization_id,id,'case:write_notes')) WITH CHECK (public.ue_hs_incident_authorized(organization_id,id,'case:write_notes'));
CREATE POLICY ue_hs_no_hard_delete ON public.workplace_incidents AS RESTRICTIVE FOR DELETE TO union_eyes_runtime USING (false);
CREATE POLICY ue_hs_no_system ON public.workplace_incidents AS RESTRICTIVE FOR ALL TO union_eyes_system USING (false) WITH CHECK (false);
CREATE POLICY ue_hs_metadata_reader ON public.workplace_incidents AS PERMISSIVE FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.hs.org',true),''));
CREATE POLICY ue_hs_binding_reader ON public.ue_health_safety_incident_bindings AS PERMISSIVE FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.hs.org',true),'') AND incident_id::text=NULLIF(current_setting('ue.hs.incident',true),''));
CREATE POLICY ue_hs_binding_read ON public.ue_health_safety_incident_bindings AS PERMISSIVE FOR SELECT TO union_eyes_runtime USING (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_binding_insert ON public.ue_health_safety_incident_bindings AS PERMISSIVE FOR INSERT TO union_eyes_runtime WITH CHECK (bound_by=NULLIF(current_setting('app.current_user_id',true),'') AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_binding_no_system ON public.ue_health_safety_incident_bindings AS RESTRICTIVE FOR ALL TO union_eyes_system USING (false) WITH CHECK (false);
CREATE POLICY ue_hs_audit_reader ON public.audit_logs AS PERMISSIVE FOR SELECT TO nzila_auth_org_authority_reader USING (organization_id::text=NULLIF(current_setting('ue.hs.org',true),'') AND resource_type='workplace_incidents' AND resource_id=NULLIF(current_setting('ue.hs.incident',true),''));
CREATE POLICY ue_hs_binding_read_authority ON public.ue_health_safety_incident_bindings AS RESTRICTIVE FOR SELECT TO union_eyes_runtime USING (public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
CREATE POLICY ue_hs_binding_intake_authority ON public.ue_health_safety_incident_bindings AS RESTRICTIVE FOR INSERT TO union_eyes_runtime WITH CHECK (bound_by=NULLIF(current_setting('app.current_user_id',true),'') AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:write_notes',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END) AND public.ue_hs_case_authorized(organization_id,COALESCE(claim_id,grievance_id),'case:read_third_party_restricted',CASE WHEN claim_id IS NOT NULL THEN 'claim' ELSE 'grievance' END));
 CREATE TRIGGER ue_hs_binding_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_health_safety_incident_bindings FOR EACH ROW EXECUTE FUNCTION public.ue_hs_guard_binding();
 CREATE TRIGGER ue_hs_incident_guard BEFORE INSERT OR UPDATE OR DELETE ON public.workplace_incidents FOR EACH ROW EXECUTE FUNCTION public.ue_hs_guard_incident();
 CREATE CONSTRAINT TRIGGER ue_hs_incident_audit AFTER INSERT OR UPDATE ON public.workplace_incidents DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_hs_check_incident_audit();
 CREATE TRIGGER ue_hs_incident_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_hs_incident_audit_immutable();
 DO $hs_final_profiles$ DECLARE expected jsonb:='[{"schema":"public","name":"ue_hs_case_authorized","signature":"public.ue_hs_case_authorized(uuid,uuid,text,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"b8d1a8ef93001b9001607552d3bbd40a077b71b4e79d4799f169c90faf786a37","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_case_id","requested_action","requested_kind"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_incident_authorized","signature":"public.ue_hs_incident_authorized(uuid,uuid,text)","owner":"nzila_auth_org_authority_reader","bodyDigest":"0f115f64e4c9e9480d59c7611942dcebe45250344303771acc6199346de14054","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","target_incident_id","requested_action"],"argumentModes":null,"allArgumentTypes":["uuid","uuid","text"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_next_incident_number","signature":"public.ue_hs_next_incident_number(uuid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"90800f15331b18a6f7f269dfe69169a591e9cbec6c0bacc3e60411df7a0ce5d3","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"text","returnsSet":false,"argumentNames":["row_org"],"argumentModes":null,"allArgumentTypes":["uuid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"public","name":"ue_hs_guard_binding","signature":"public.ue_hs_guard_binding()","owner":"nzila_auth_org_authority_reader","bodyDigest":"3131409eb674d632fa88748ec274d0284012463b4c71778f0c29f8aa64b70066","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_guard_incident","signature":"public.ue_hs_guard_incident()","owner":"ue_v2_owner","bodyDigest":"8fe7e79ab0e6beeef6e9916fae79fac1ebb6cb12f46c3e960703ca0ec0efa9d7","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_check_incident_audit","signature":"public.ue_hs_check_incident_audit()","owner":"nzila_auth_org_authority_reader","bodyDigest":"27f811758fda0347b0e3d87f2fa73856789826538d5f5f10f1a8fb66b09eec96","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_hs_incident_audit_immutable","signature":"public.ue_hs_incident_audit_immutable()","owner":"ue_v2_owner","bodyDigest":"55d092bbd875e8e0211b8d801d3c92f781ac21046c0d97e044f274817942c7a9","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}]},{"schema":"public","name":"ue_case_domain_row_current","signature":"public.ue_case_domain_row_current(xid)","owner":"nzila_auth_org_authority_reader","bodyDigest":"4c8b95f65928162a5ddc571447f4ebd2807d613e1cb4b22ad49f8602ab8a1334","language":"plpgsql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_xmin"],"argumentModes":null,"allArgumentTypes":["xid"],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_v2_owner","grantable":false},{"role":"union_eyes_runtime","grantable":false}]},{"schema":"user_management","name":"auth_business_org_authorized","signature":"user_management.auth_business_org_authorized(uuid,text[])","owner":"nzila_auth_org_authority_reader","bodyDigest":"67a8eb4ad6807424d80a3d48db30243c7e4e89a08a94a6b3bd92e194694c2f14","language":"sql","volatility":"v","definer":true,"strict":false,"leakproof":false,"returns":"boolean","returnsSet":false,"argumentNames":["row_org","required_roles"],"argumentModes":null,"allArgumentTypes":["uuid","text[]"],"defaultCount":1,"defaults":"NULL::text[]","config":["search_path=pg_catalog"],"executeAcl":[{"role":"nzila_auth_org_authority_reader","grantable":false},{"role":"ue_external_read_reader","grantable":false},{"role":"union_eyes_runtime","grantable":false}]}]'::jsonb;item jsonb;f record;observed jsonb;acl jsonb;BEGIN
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
 END $hs_final_profiles$;
-- END HEALTH_SAFETY_CASE_AUTHORITY_PROGRAM
$hs_scoped_program$;
END $hs_scoped_forward$;
