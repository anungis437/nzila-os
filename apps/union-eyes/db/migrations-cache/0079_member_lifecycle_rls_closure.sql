-- Current canonical companion is mandatory. No legacy SYSTEM or title fallback.
DO $$ BEGIN
 IF to_regprocedure('user_management.auth_business_org_authorized(uuid,text[])') IS NULL
  OR to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NULL
  OR to_regprocedure('public.ue_case_domain_row_current(xid)') IS NULL THEN
 RAISE EXCEPTION 'Canonical membership companions required'; END IF;
END $$;
--> statement-breakpoint
ALTER TABLE public.ue_member_lifecycle_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_member_lifecycle_events FORCE ROW LEVEL SECURITY;
ALTER TABLE public.ue_member_transfer_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_member_transfer_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ue_member_lifecycle_events,public.ue_member_transfer_events FROM PUBLIC,union_eyes_runtime,union_eyes_system;
GRANT SELECT,INSERT ON public.ue_member_lifecycle_events,public.ue_member_transfer_events TO union_eyes_runtime;
CREATE POLICY ue_member_lifecycle_read ON public.ue_member_lifecycle_events FOR SELECT TO union_eyes_runtime USING(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,NULL::text[])
 AND (member_user_id=nullif(current_setting('app.current_user_id',true),'') OR user_management.auth_business_org_authorized(organization_id,ARRAY['admin']::text[])));
CREATE POLICY ue_member_lifecycle_record ON public.ue_member_lifecycle_events FOR INSERT TO union_eyes_runtime WITH CHECK(
 organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND user_management.auth_business_org_authorized(organization_id,ARRAY['admin']::text[]));
CREATE POLICY ue_member_transfer_read ON public.ue_member_transfer_events FOR SELECT TO union_eyes_runtime USING(
 nullif(current_setting('app.current_org_id',true),'')::uuid IN(source_organization_id,destination_organization_id)
 AND user_management.auth_business_org_authorized(nullif(current_setting('app.current_org_id',true),'')::uuid,NULL::text[])
 AND (member_user_id=nullif(current_setting('app.current_user_id',true),'') OR user_management.auth_business_org_authorized(nullif(current_setting('app.current_org_id',true),'')::uuid,ARRAY['admin']::text[])));
CREATE POLICY ue_member_transfer_record ON public.ue_member_transfer_events FOR INSERT TO union_eyes_runtime WITH CHECK(
 nullif(current_setting('app.current_org_id',true),'')::uuid IN(source_organization_id,destination_organization_id)
 AND user_management.auth_business_org_authorized(nullif(current_setting('app.current_org_id',true),'')::uuid,NULL::text[])
 AND (member_user_id=nullif(current_setting('app.current_user_id',true),'') OR user_management.auth_business_org_authorized(nullif(current_setting('app.current_org_id',true),'')::uuid,ARRAY['admin']::text[])));
--> statement-breakpoint
ALTER TABLE public.ue_member_identity_review_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ue_member_identity_review_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.ue_member_identity_review_events FROM PUBLIC,union_eyes_runtime,union_eyes_system;
GRANT SELECT,INSERT ON public.ue_member_identity_review_events TO union_eyes_runtime;
CREATE POLICY ue_member_identity_review_read ON public.ue_member_identity_review_events FOR SELECT TO union_eyes_runtime USING(organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND (user_management.auth_business_org_authorized(organization_id,ARRAY['admin']::text[]) OR (origin='import' AND recorded_by=nullif(current_setting('app.current_user_id',true),'') AND (user_management.auth_business_org_authorized(organization_id,NULL::text[]) AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(organization_id,ARRAY[nullif(current_setting('app.current_user_id',true),'')]) import_actor WHERE import_actor.user_id=nullif(current_setting('app.current_user_id',true),'') AND import_actor.member_active AND import_actor.user_active AND import_actor.lifecycle_state='active' AND lower(import_actor.role)=ANY(ARRAY['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance']::text[]))))));
CREATE POLICY ue_member_identity_review_record ON public.ue_member_identity_review_events FOR INSERT TO union_eyes_runtime WITH CHECK(organization_id=nullif(current_setting('app.current_org_id',true),'')::uuid AND (user_management.auth_business_org_authorized(organization_id,ARRAY['admin']::text[]) OR (origin='import' AND status='opened' AND revision=1 AND recorded_by=nullif(current_setting('app.current_user_id',true),'') AND (user_management.auth_business_org_authorized(organization_id,NULL::text[]) AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(organization_id,ARRAY[nullif(current_setting('app.current_user_id',true),'')]) import_actor WHERE import_actor.user_id=nullif(current_setting('app.current_user_id',true),'') AND import_actor.member_active AND import_actor.user_active AND import_actor.lifecycle_state='active' AND lower(import_actor.role)=ANY(ARRAY['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance']::text[]))))));
