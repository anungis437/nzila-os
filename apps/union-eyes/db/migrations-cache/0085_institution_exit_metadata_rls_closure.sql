ALTER TABLE public.ue_institution_exit_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_institution_exit_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ue_institution_exit_requests FROM PUBLIC,union_eyes_runtime,union_eyes_system;
GRANT SELECT,INSERT,UPDATE ON public.ue_institution_exit_requests TO union_eyes_runtime;
CREATE POLICY ue_institution_exit_requests_boundary ON public.ue_institution_exit_requests AS RESTRICTIVE FOR ALL TO union_eyes_runtime USING(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND 
 current_setting('transaction_isolation')='read committed' AND coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,NULL::text[]),false) AND (
 (ue_institution_exit_requests.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND ue_institution_exit_requests.target_organization_id=ue_institution_exit_requests.organization_id) OR
 (ue_institution_exit_requests.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND (
  coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,ARRAY['executive']::text[]),false) OR
  EXISTS(SELECT FROM public.ue_authority_mandates metadata_mandate WHERE metadata_mandate.organization_id=ue_institution_exit_requests.organization_id AND metadata_mandate.principal_user_id=ue_institution_exit_requests.user_id
   AND metadata_mandate.kind='platform_staff' AND metadata_mandate.status='active' AND metadata_mandate.revoked_at IS NULL
   AND isfinite(metadata_mandate.effective_at) AND isfinite(metadata_mandate.expires_at) AND metadata_mandate.effective_at<=clock_timestamp() AND metadata_mandate.expires_at>clock_timestamp()
   AND 'platform.organization.manage'=ANY(metadata_mandate.powers)
   AND (NOT metadata_mandate.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances metadata_acceptance
    WHERE metadata_acceptance.organization_id=ue_institution_exit_requests.organization_id AND metadata_acceptance.instrument_type='mandate' AND metadata_acceptance.instrument_id=metadata_mandate.id
     AND metadata_acceptance.accepted_by=ue_institution_exit_requests.user_id AND isfinite(metadata_acceptance.accepted_at) AND metadata_acceptance.accepted_at<=clock_timestamp()))))))) WITH CHECK(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND 
 current_setting('transaction_isolation')='read committed' AND coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,NULL::text[]),false) AND (
 (ue_institution_exit_requests.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND ue_institution_exit_requests.target_organization_id=ue_institution_exit_requests.organization_id) OR
 (ue_institution_exit_requests.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND (
  coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,ARRAY['executive']::text[]),false) OR
  EXISTS(SELECT FROM public.ue_authority_mandates metadata_mandate WHERE metadata_mandate.organization_id=ue_institution_exit_requests.organization_id AND metadata_mandate.principal_user_id=ue_institution_exit_requests.user_id
   AND metadata_mandate.kind='platform_staff' AND metadata_mandate.status='active' AND metadata_mandate.revoked_at IS NULL
   AND isfinite(metadata_mandate.effective_at) AND isfinite(metadata_mandate.expires_at) AND metadata_mandate.effective_at<=clock_timestamp() AND metadata_mandate.expires_at>clock_timestamp()
   AND 'platform.organization.manage'=ANY(metadata_mandate.powers)
   AND (NOT metadata_mandate.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances metadata_acceptance
    WHERE metadata_acceptance.organization_id=ue_institution_exit_requests.organization_id AND metadata_acceptance.instrument_type='mandate' AND metadata_acceptance.instrument_id=metadata_mandate.id
     AND metadata_acceptance.accepted_by=ue_institution_exit_requests.user_id AND isfinite(metadata_acceptance.accepted_at) AND metadata_acceptance.accepted_at<=clock_timestamp())))))));
CREATE POLICY ue_institution_exit_requests_select ON public.ue_institution_exit_requests AS PERMISSIVE FOR SELECT TO union_eyes_runtime USING(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND 
 current_setting('transaction_isolation')='read committed' AND coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,NULL::text[]),false) AND (
 (ue_institution_exit_requests.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND ue_institution_exit_requests.target_organization_id=ue_institution_exit_requests.organization_id) OR
 (ue_institution_exit_requests.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND (
  coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,ARRAY['executive']::text[]),false) OR
  EXISTS(SELECT FROM public.ue_authority_mandates metadata_mandate WHERE metadata_mandate.organization_id=ue_institution_exit_requests.organization_id AND metadata_mandate.principal_user_id=ue_institution_exit_requests.user_id
   AND metadata_mandate.kind='platform_staff' AND metadata_mandate.status='active' AND metadata_mandate.revoked_at IS NULL
   AND isfinite(metadata_mandate.effective_at) AND isfinite(metadata_mandate.expires_at) AND metadata_mandate.effective_at<=clock_timestamp() AND metadata_mandate.expires_at>clock_timestamp()
   AND 'platform.organization.manage'=ANY(metadata_mandate.powers)
   AND (NOT metadata_mandate.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances metadata_acceptance
    WHERE metadata_acceptance.organization_id=ue_institution_exit_requests.organization_id AND metadata_acceptance.instrument_type='mandate' AND metadata_acceptance.instrument_id=metadata_mandate.id
     AND metadata_acceptance.accepted_by=ue_institution_exit_requests.user_id AND isfinite(metadata_acceptance.accepted_at) AND metadata_acceptance.accepted_at<=clock_timestamp())))))));
CREATE POLICY ue_institution_exit_requests_insert ON public.ue_institution_exit_requests AS PERMISSIVE FOR INSERT TO union_eyes_runtime WITH CHECK(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND 
 current_setting('transaction_isolation')='read committed' AND coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,NULL::text[]),false) AND (
 (ue_institution_exit_requests.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND ue_institution_exit_requests.target_organization_id=ue_institution_exit_requests.organization_id) OR
 (ue_institution_exit_requests.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND (
  coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,ARRAY['executive']::text[]),false) OR
  EXISTS(SELECT FROM public.ue_authority_mandates metadata_mandate WHERE metadata_mandate.organization_id=ue_institution_exit_requests.organization_id AND metadata_mandate.principal_user_id=ue_institution_exit_requests.user_id
   AND metadata_mandate.kind='platform_staff' AND metadata_mandate.status='active' AND metadata_mandate.revoked_at IS NULL
   AND isfinite(metadata_mandate.effective_at) AND isfinite(metadata_mandate.expires_at) AND metadata_mandate.effective_at<=clock_timestamp() AND metadata_mandate.expires_at>clock_timestamp()
   AND 'platform.organization.manage'=ANY(metadata_mandate.powers)
   AND (NOT metadata_mandate.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances metadata_acceptance
    WHERE metadata_acceptance.organization_id=ue_institution_exit_requests.organization_id AND metadata_acceptance.instrument_type='mandate' AND metadata_acceptance.instrument_id=metadata_mandate.id
     AND metadata_acceptance.accepted_by=ue_institution_exit_requests.user_id AND isfinite(metadata_acceptance.accepted_at) AND metadata_acceptance.accepted_at<=clock_timestamp())))))));
CREATE POLICY ue_institution_exit_requests_update ON public.ue_institution_exit_requests AS PERMISSIVE FOR UPDATE TO union_eyes_runtime USING(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND 
 current_setting('transaction_isolation')='read committed' AND coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,NULL::text[]),false) AND (
 (ue_institution_exit_requests.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND ue_institution_exit_requests.target_organization_id=ue_institution_exit_requests.organization_id) OR
 (ue_institution_exit_requests.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND (
  coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,ARRAY['executive']::text[]),false) OR
  EXISTS(SELECT FROM public.ue_authority_mandates metadata_mandate WHERE metadata_mandate.organization_id=ue_institution_exit_requests.organization_id AND metadata_mandate.principal_user_id=ue_institution_exit_requests.user_id
   AND metadata_mandate.kind='platform_staff' AND metadata_mandate.status='active' AND metadata_mandate.revoked_at IS NULL
   AND isfinite(metadata_mandate.effective_at) AND isfinite(metadata_mandate.expires_at) AND metadata_mandate.effective_at<=clock_timestamp() AND metadata_mandate.expires_at>clock_timestamp()
   AND 'platform.organization.manage'=ANY(metadata_mandate.powers)
   AND (NOT metadata_mandate.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances metadata_acceptance
    WHERE metadata_acceptance.organization_id=ue_institution_exit_requests.organization_id AND metadata_acceptance.instrument_type='mandate' AND metadata_acceptance.instrument_id=metadata_mandate.id
     AND metadata_acceptance.accepted_by=ue_institution_exit_requests.user_id AND isfinite(metadata_acceptance.accepted_at) AND metadata_acceptance.accepted_at<=clock_timestamp()))))))) WITH CHECK(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND 
 current_setting('transaction_isolation')='read committed' AND coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,NULL::text[]),false) AND (
 (ue_institution_exit_requests.organization_id<>'00000000-0000-0000-0000-000000000000'::uuid AND ue_institution_exit_requests.target_organization_id=ue_institution_exit_requests.organization_id) OR
 (ue_institution_exit_requests.organization_id='00000000-0000-0000-0000-000000000000'::uuid AND (
  coalesce(user_management.auth_business_org_authorized(ue_institution_exit_requests.organization_id,ARRAY['executive']::text[]),false) OR
  EXISTS(SELECT FROM public.ue_authority_mandates metadata_mandate WHERE metadata_mandate.organization_id=ue_institution_exit_requests.organization_id AND metadata_mandate.principal_user_id=ue_institution_exit_requests.user_id
   AND metadata_mandate.kind='platform_staff' AND metadata_mandate.status='active' AND metadata_mandate.revoked_at IS NULL
   AND isfinite(metadata_mandate.effective_at) AND isfinite(metadata_mandate.expires_at) AND metadata_mandate.effective_at<=clock_timestamp() AND metadata_mandate.expires_at>clock_timestamp()
   AND 'platform.organization.manage'=ANY(metadata_mandate.powers)
   AND (NOT metadata_mandate.requires_acceptance OR EXISTS(SELECT FROM public.ue_authority_acceptances metadata_acceptance
    WHERE metadata_acceptance.organization_id=ue_institution_exit_requests.organization_id AND metadata_acceptance.instrument_type='mandate' AND metadata_acceptance.instrument_id=metadata_mandate.id
     AND metadata_acceptance.accepted_by=ue_institution_exit_requests.user_id AND isfinite(metadata_acceptance.accepted_at) AND metadata_acceptance.accepted_at<=clock_timestamp())))))));
ALTER TABLE public.ue_institution_exit_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_institution_exit_receipts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ue_institution_exit_receipts FROM PUBLIC,union_eyes_runtime,union_eyes_system;
GRANT SELECT,INSERT ON public.ue_institution_exit_receipts TO union_eyes_runtime;
CREATE POLICY ue_institution_exit_receipts_boundary ON public.ue_institution_exit_receipts AS RESTRICTIVE FOR ALL TO union_eyes_runtime USING(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND EXISTS(SELECT FROM public.ue_institution_exit_requests own_parent WHERE own_parent.id=ue_institution_exit_receipts.request_id AND own_parent.organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND own_parent.user_id=NULLIF(current_setting('app.current_user_id',true),''))) WITH CHECK(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND EXISTS(SELECT FROM public.ue_institution_exit_requests own_parent WHERE own_parent.id=ue_institution_exit_receipts.request_id AND own_parent.organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND own_parent.user_id=NULLIF(current_setting('app.current_user_id',true),'')));
CREATE POLICY ue_institution_exit_receipts_select ON public.ue_institution_exit_receipts AS PERMISSIVE FOR SELECT TO union_eyes_runtime USING(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND EXISTS(SELECT FROM public.ue_institution_exit_requests own_parent WHERE own_parent.id=ue_institution_exit_receipts.request_id AND own_parent.organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND own_parent.user_id=NULLIF(current_setting('app.current_user_id',true),'')));
CREATE POLICY ue_institution_exit_receipts_insert ON public.ue_institution_exit_receipts AS PERMISSIVE FOR INSERT TO union_eyes_runtime WITH CHECK(organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND EXISTS(SELECT FROM public.ue_institution_exit_requests own_parent WHERE own_parent.id=ue_institution_exit_receipts.request_id AND own_parent.organization_id=NULLIF(current_setting('app.current_org_id',true),'')::uuid AND own_parent.user_id=NULLIF(current_setting('app.current_user_id',true),'')));
