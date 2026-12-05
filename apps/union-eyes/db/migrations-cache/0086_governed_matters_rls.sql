-- Governed matters are visible only to their live parties (and a matter to its opener while the roster opens). The party
-- register is read by each principal for their own rows only, so no policy reads its own relation.
DO $$ BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL
  OR to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NULL
  OR to_regprocedure('public.ue_case_domain_row_current(xid)') IS NULL THEN
 RAISE EXCEPTION 'Canonical membership companions required'; END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.ue_governed_matters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_governed_matters FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ue_governed_matter_acts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_governed_matter_acts FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ue_governed_matter_parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_governed_matter_parties FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ue_governed_matters,public.ue_governed_matter_acts,public.ue_governed_matter_parties FROM PUBLIC,union_eyes_runtime,union_eyes_system;
GRANT SELECT,INSERT ON public.ue_governed_matters,public.ue_governed_matter_acts,public.ue_governed_matter_parties TO union_eyes_runtime;
CREATE POLICY ue_governed_party_read ON public.ue_governed_matter_parties FOR SELECT TO union_eyes_runtime USING(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,NULL::text[])
 AND principal_user_id=nullif(current_setting('app.current_user_id',true),''));
CREATE POLICY ue_governed_party_record ON public.ue_governed_matter_parties FOR INSERT TO union_eyes_runtime WITH CHECK(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,NULL::text[])
 AND recorded_by=nullif(current_setting('app.current_user_id',true),''));
CREATE POLICY ue_governed_matter_read ON public.ue_governed_matters FOR SELECT TO union_eyes_runtime USING(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,NULL::text[])
 AND (opened_by=nullif(current_setting('app.current_user_id',true),'') OR EXISTS(SELECT FROM public.ue_governed_matter_parties p
  WHERE p.matter_id=ue_governed_matters.id AND p.principal_user_id=nullif(current_setting('app.current_user_id',true),'') AND p.action='granted'
   AND NOT EXISTS(SELECT FROM public.ue_governed_matter_parties q WHERE q.matter_id=p.matter_id AND q.principal_user_id=p.principal_user_id AND q.revision>p.revision))));
CREATE POLICY ue_governed_matter_record ON public.ue_governed_matters FOR INSERT TO union_eyes_runtime WITH CHECK(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,NULL::text[])
 AND opened_by=nullif(current_setting('app.current_user_id',true),''));
CREATE POLICY ue_governed_act_read ON public.ue_governed_matter_acts FOR SELECT TO union_eyes_runtime USING(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,NULL::text[])
 AND EXISTS(SELECT FROM public.ue_governed_matter_parties p
  WHERE p.matter_id=ue_governed_matter_acts.matter_id AND p.principal_user_id=nullif(current_setting('app.current_user_id',true),'') AND p.action='granted'
   AND NOT EXISTS(SELECT FROM public.ue_governed_matter_parties q WHERE q.matter_id=p.matter_id AND q.principal_user_id=p.principal_user_id AND q.revision>p.revision)));
CREATE POLICY ue_governed_act_record ON public.ue_governed_matter_acts FOR INSERT TO union_eyes_runtime WITH CHECK(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,NULL::text[])
 AND recorded_by=nullif(current_setting('app.current_user_id',true),''));
