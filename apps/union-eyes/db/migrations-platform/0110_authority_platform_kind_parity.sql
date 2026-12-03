-- PLATFORM_SQL 0110_authority_platform_kind_parity
-- Preserving forward repair of canonical organization capacities and mandate-kind parity.
-- No rule adoption, mandate creation, acceptance, approval or financial/emergency-policy change.
-- Existing rows, trigger OIDs, function owner and EXECUTE grants are retained.
DO $platform_kind_upgrade$
DECLARE f record; t record; relation text; observed jsonb; observed_acl jsonb;
  profiles jsonb:='[{"schema":"public","name":"ue_authority_guard_issuer","signature":"public.ue_authority_guard_issuer()","owner":"ue_v2_owner","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}],"bodyDigest":"df8448f85419ea7908c87e28805e77e73b6b4eeaed82dedcaf7ecfe3a98a02bc"},{"schema":"public","name":"ue_authority_guard_issuer","signature":"public.ue_authority_guard_issuer()","owner":"ue_v2_owner","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}],"bodyDigest":"9ec2d542afd04568f74df2a456789ecddeef53980317c47cd1f73138a377b563"}]'::jsonb;
BEGIN
  IF current_user IN ('union_eyes_runtime','union_eyes_system','nzila_auth_gateway','nzila_auth_system_gateway','nzila_auth_org_authority_reader') THEN
    RAISE EXCEPTION 'Platform kind migration requires a protected migration executor'; END IF;
  IF to_regprocedure('public.ue_authority_guard_issuer()') IS NULL THEN
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_authority_guard_issuer')
      OR to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NOT NULL
      OR to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NOT NULL
      OR EXISTS(SELECT FROM pg_trigger WHERE tgname='ue_authority_guard_issuer') THEN
      RAISE EXCEPTION 'Platform kind partial canonical installation is unsupported'; END IF;
    -- Fresh source installation has no canonical auth/physical-guard programme yet.
    -- Its current physical-guard compiler installs the repaired body later; this is not an upgrade success receipt.
    RETURN;
  END IF;
  LOCK TABLE public.ue_authority_mandates,public.ue_authority_delegations,public.ue_authority_resource_relationships IN SHARE ROW EXCLUSIVE MODE;

  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure('public.ue_authority_guard_issuer()');
  IF NOT FOUND OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='ue_authority_guard_issuer')<>1 THEN
    RAISE EXCEPTION 'Platform kind exact issuer function/overload differs'; END IF;
  observed:=jsonb_build_object('schema','public','name',f.proname,'signature','public.ue_authority_guard_issuer()',
    'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
    'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
    'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
    'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
    'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(a.type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) a(type_oid))),
    'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
    'grantable',a.is_grantable)),'[]'::jsonb) INTO observed_acl
    FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(profiles) candidate
    WHERE observed=(candidate-'executeAcl') AND observed_acl @> (candidate->'executeAcl')
      AND (candidate->'executeAcl') @> observed_acl AND jsonb_array_length(observed_acl)=jsonb_array_length(candidate->'executeAcl')) THEN
    RAISE EXCEPTION 'Platform kind exact issuer body/metadata/ACL differs'; END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE tgfoid=to_regprocedure('public.ue_authority_guard_issuer()'))<>3 THEN
    RAISE EXCEPTION 'Platform kind exact issuer trigger set differs'; END IF;
  FOREACH relation IN ARRAY ARRAY['ue_authority_mandates','ue_authority_delegations','ue_authority_resource_relationships'] LOOP
    SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
      FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE x.tgrelid=to_regclass('public.'||relation) AND x.tgname='ue_authority_guard_issuer';
    IF NOT FOUND THEN RAISE EXCEPTION 'Platform kind required issuer trigger absent: %',relation; END IF;
    IF t.function_schema<>'public' OR t.proname<>'ue_authority_guard_issuer' OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype
      OR t.tgtype<>23 OR t.tgenabled<>'O' OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred
      OR t.tgqual IS NOT NULL OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Platform kind exact issuer trigger metadata differs: %',relation; END IF;
    IF NOT EXISTS(SELECT FROM pg_class c WHERE c.oid=t.tgrelid AND c.relkind='r'
      AND pg_get_userbyid(c.relowner)='ue_v2_owner' AND c.relrowsecurity AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION 'Platform kind protected issuer table owner/RLS differs: %',relation; END IF;
  END LOOP;

  EXECUTE $platform_kind_function$CREATE OR REPLACE FUNCTION public.ue_authority_guard_issuer() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public,pg_temp AS $issuer_body$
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
  issuer_caps:=CASE WHEN NEW.organization_id='00000000-0000-0000-0000-000000000000'::uuid THEN CASE lower(issuer_role) WHEN 'executive' THEN ARRAY['member','executive']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] ELSE '{}'::text[] END ELSE CASE lower(issuer_role) WHEN 'member' THEN ARRAY['member']::text[] WHEN 'health_safety_rep' THEN ARRAY['member','steward']::text[] WHEN 'bargaining_committee' THEN ARRAY['member','steward']::text[] WHEN 'steward' THEN ARRAY['member','steward']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] WHEN 'chief_steward' THEN ARRAY['member','steward','chief_steward']::text[] WHEN 'secretary_treasurer' THEN ARRAY['member','officer','executive','financial_officer']::text[] WHEN 'vice_president' THEN ARRAY['member','officer','executive']::text[] WHEN 'president' THEN ARRAY['member','officer','executive']::text[] WHEN 'admin' THEN ARRAY['member']::text[] ELSE '{}'::text[] END END;holder_caps:=CASE WHEN NEW.organization_id='00000000-0000-0000-0000-000000000000'::uuid THEN CASE lower(holder_role) WHEN 'executive' THEN ARRAY['member','executive']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] ELSE '{}'::text[] END ELSE CASE lower(holder_role) WHEN 'member' THEN ARRAY['member']::text[] WHEN 'health_safety_rep' THEN ARRAY['member','steward']::text[] WHEN 'bargaining_committee' THEN ARRAY['member','steward']::text[] WHEN 'steward' THEN ARRAY['member','steward']::text[] WHEN 'officer' THEN ARRAY['member','officer']::text[] WHEN 'chief_steward' THEN ARRAY['member','steward','chief_steward']::text[] WHEN 'secretary_treasurer' THEN ARRAY['member','officer','executive','financial_officer']::text[] WHEN 'vice_president' THEN ARRAY['member','officer','executive']::text[] WHEN 'president' THEN ARRAY['member','officer','executive']::text[] WHEN 'admin' THEN ARRAY['member']::text[] ELSE '{}'::text[] END END;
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
$issuer_body$$platform_kind_function$;
  profiles:='[{"schema":"public","name":"ue_authority_guard_issuer","signature":"public.ue_authority_guard_issuer()","owner":"ue_v2_owner","language":"plpgsql","volatility":"v","definer":false,"strict":false,"leakproof":false,"returns":"trigger","returnsSet":false,"argumentNames":null,"argumentModes":null,"allArgumentTypes":[],"defaultCount":0,"defaults":null,"config":["search_path=pg_catalog, public, pg_temp"],"executeAcl":[{"role":"ue_v2_owner","grantable":false}],"bodyDigest":"9ec2d542afd04568f74df2a456789ecddeef53980317c47cd1f73138a377b563"}]'::jsonb;

  SELECT p.*,l.lanname AS language INTO f FROM pg_proc p JOIN pg_language l ON l.oid=p.prolang
    WHERE p.oid=to_regprocedure('public.ue_authority_guard_issuer()');
  IF NOT FOUND OR (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public' AND p.proname='ue_authority_guard_issuer')<>1 THEN
    RAISE EXCEPTION 'Platform kind exact issuer function/overload differs'; END IF;
  observed:=jsonb_build_object('schema','public','name',f.proname,'signature','public.ue_authority_guard_issuer()',
    'owner',pg_get_userbyid(f.proowner),'bodyDigest',encode(sha256(convert_to(f.prosrc,'UTF8')),'hex'),
    'language',f.language,'volatility',f.provolatile::text,'definer',f.prosecdef,'strict',f.proisstrict,
    'leakproof',f.proleakproof,'returns',f.prorettype::regtype::text,'returnsSet',f.proretset,
    'argumentNames',to_jsonb(f.proargnames),'argumentModes',to_jsonb(f.proargmodes::text[]),
    'allArgumentTypes',to_jsonb(ARRAY(SELECT format_type(a.type_oid,NULL) FROM unnest(COALESCE(f.proallargtypes,f.proargtypes::oid[])) a(type_oid))),
    'defaultCount',f.pronargdefaults,'defaults',pg_get_expr(f.proargdefaults,0),'config',to_jsonb(f.proconfig));
  SELECT COALESCE(jsonb_agg(jsonb_build_object('role',CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END,
    'grantable',a.is_grantable)),'[]'::jsonb) INTO observed_acl
    FROM aclexplode(COALESCE(f.proacl,acldefault('f',f.proowner))) a WHERE a.privilege_type='EXECUTE';
  IF NOT EXISTS(SELECT FROM jsonb_array_elements(profiles) candidate
    WHERE observed=(candidate-'executeAcl') AND observed_acl @> (candidate->'executeAcl')
      AND (candidate->'executeAcl') @> observed_acl AND jsonb_array_length(observed_acl)=jsonb_array_length(candidate->'executeAcl')) THEN
    RAISE EXCEPTION 'Platform kind exact issuer body/metadata/ACL differs'; END IF;

  IF (SELECT count(*) FROM pg_trigger WHERE tgfoid=to_regprocedure('public.ue_authority_guard_issuer()'))<>3 THEN
    RAISE EXCEPTION 'Platform kind exact issuer trigger set differs'; END IF;
  FOREACH relation IN ARRAY ARRAY['ue_authority_mandates','ue_authority_delegations','ue_authority_resource_relationships'] LOOP
    SELECT x.*,p.proname,p.pronargs,p.prorettype,n.nspname AS function_schema INTO t
      FROM pg_trigger x JOIN pg_proc p ON p.oid=x.tgfoid JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE x.tgrelid=to_regclass('public.'||relation) AND x.tgname='ue_authority_guard_issuer';
    IF NOT FOUND THEN RAISE EXCEPTION 'Platform kind required issuer trigger absent: %',relation; END IF;
    IF t.function_schema<>'public' OR t.proname<>'ue_authority_guard_issuer' OR t.pronargs<>0 OR t.prorettype<>'trigger'::regtype
      OR t.tgtype<>23 OR t.tgenabled<>'O' OR t.tgisinternal OR t.tgconstraint<>0 OR t.tgdeferrable OR t.tginitdeferred
      OR t.tgqual IS NOT NULL OR t.tgattr::text<>'' OR octet_length(t.tgargs)<>0 OR t.tgoldtable IS NOT NULL OR t.tgnewtable IS NOT NULL THEN
      RAISE EXCEPTION 'Platform kind exact issuer trigger metadata differs: %',relation; END IF;
    IF NOT EXISTS(SELECT FROM pg_class c WHERE c.oid=t.tgrelid AND c.relkind='r'
      AND pg_get_userbyid(c.relowner)='ue_v2_owner' AND c.relrowsecurity AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION 'Platform kind protected issuer table owner/RLS differs: %',relation; END IF;
  END LOOP;
END $platform_kind_upgrade$;
