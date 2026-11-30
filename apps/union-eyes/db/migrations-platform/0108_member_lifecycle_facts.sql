-- Unregistered prospective member lifecycle family. Documentary facts confer no account, case or office authority.
CREATE TABLE public.ue_member_lifecycle_events (
 id uuid PRIMARY KEY, organization_id uuid NOT NULL CONSTRAINT ue_member_fact_org_fk REFERENCES public.organizations(id), member_user_id text NOT NULL,
 facet text NOT NULL, value text NOT NULL, revision integer NOT NULL CONSTRAINT ue_member_fact_revision_positive CHECK(revision>0),
 effective_from timestamptz NOT NULL, effective_until timestamptz,
 review_state text NOT NULL CONSTRAINT ue_member_fact_review_state CHECK(review_state IN('documented','requires_review')),
 evidence_ref text NOT NULL CONSTRAINT ue_member_fact_source CHECK(length(btrim(evidence_ref)) BETWEEN 1 AND 200), note text CONSTRAINT ue_member_fact_note CHECK(length(note)<=2000),
 recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(), operation_id uuid NOT NULL,
 CONSTRAINT ue_member_fact_effective_range CHECK(isfinite(effective_from) AND (effective_until IS NULL OR (isfinite(effective_until) AND effective_until>effective_from))),
 CONSTRAINT ue_member_fact_domain CHECK(CASE facet WHEN 'represented_worker' THEN value IN('represented','not_represented','unknown')
 WHEN 'membership_card' THEN value IN('recorded','not_recorded','withdrawn','unknown')
 WHEN 'standing' THEN value IN('in_standing','exception_recorded','not_in_standing','unknown')
 WHEN 'representation_rights' THEN value IN('recorded','restricted','requires_review','unknown')
 WHEN 'democratic_rights' THEN value IN('recorded','restricted','requires_review','unknown')
 WHEN 'membership_status' THEN value IN('pending','active','on_leave','suspended','inactive','retired','unknown') ELSE false END)
);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_member_fact_operation ON public.ue_member_lifecycle_events(organization_id,operation_id);
CREATE UNIQUE INDEX ue_member_fact_revision ON public.ue_member_lifecycle_events(organization_id,member_user_id,facet,revision);
--> statement-breakpoint
CREATE INDEX ue_member_lifecycle_history ON public.ue_member_lifecycle_events(organization_id,member_user_id,recorded_at,id);
--> statement-breakpoint
CREATE TABLE public.ue_member_transfer_events (
 id uuid PRIMARY KEY, transfer_id uuid NOT NULL, source_organization_id uuid NOT NULL CONSTRAINT ue_member_transfer_source_org_fk REFERENCES public.organizations(id),
 destination_organization_id uuid NOT NULL CONSTRAINT ue_member_transfer_destination_org_fk REFERENCES public.organizations(id), member_user_id text NOT NULL,
 revision integer NOT NULL CONSTRAINT ue_member_transfer_revision_positive CHECK(revision>0), action text NOT NULL CONSTRAINT ue_member_transfer_action CHECK(action IN('requested','destination_confirmed','source_reviewed','completed','disputed','appealed','resolved','cancelled')),
 effective_from timestamptz NOT NULL CONSTRAINT ue_member_transfer_effective CHECK(isfinite(effective_from)), evidence_ref text NOT NULL CONSTRAINT ue_member_transfer_source CHECK(length(btrim(evidence_ref)) BETWEEN 1 AND 200),
 consent_evidence_ref text NOT NULL CONSTRAINT ue_member_transfer_consent CHECK(length(btrim(consent_evidence_ref)) BETWEEN 1 AND 200), note text CONSTRAINT ue_member_transfer_note CHECK(length(note)<=2000),
 recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(), operation_id uuid NOT NULL,
 CONSTRAINT ue_member_transfer_distinct_orgs CHECK(source_organization_id<>destination_organization_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_member_transfer_revision ON public.ue_member_transfer_events(transfer_id,revision);
CREATE UNIQUE INDEX ue_member_transfer_operation ON public.ue_member_transfer_events(source_organization_id,operation_id);
--> statement-breakpoint
CREATE INDEX ue_member_transfer_scope ON public.ue_member_transfer_events(destination_organization_id,source_organization_id,transfer_id,revision);
--> statement-breakpoint
CREATE FUNCTION public.ue_member_lifecycle_guard() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $member$
DECLARE actor text; principal text; scoped_org uuid; member_id uuid; head integer;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_APPEND_ONLY' USING ERRCODE='23514'; END IF;
 actor:=nullif(current_setting('app.current_user_id',true),'');scoped_org:=nullif(current_setting('app.current_org_id',true),'')::uuid;
 IF actor IS NULL OR NEW.recorded_by IS DISTINCT FROM actor OR NEW.organization_id IS DISTINCT FROM scoped_org
  OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp() THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;
 SELECT id INTO member_id FROM public.organization_members WHERE organization_id=NEW.organization_id AND user_id=NEW.member_user_id;
 IF member_id IS NULL THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_IDENTITY_REQUIRED' USING ERRCODE='42501';END IF;
 FOR principal IN SELECT DISTINCT p FROM unnest(ARRAY[actor,NEW.member_user_id])p ORDER BY p LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0));END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||member_id::text,0));
 IF NOT coalesce(user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]),false)
 OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id)<>1
 THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_CANONICAL_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;
 SELECT max(revision) INTO head FROM public.ue_member_lifecycle_events WHERE organization_id=NEW.organization_id AND member_user_id=NEW.member_user_id AND facet=NEW.facet;
 IF NEW.revision<>coalesce(head,0)+1 THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_STALE' USING ERRCODE='23514';END IF;
 RETURN NEW;
END $member$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_member_lifecycle_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER ue_member_lifecycle_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_member_lifecycle_events FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_guard();
--> statement-breakpoint
CREATE FUNCTION public.ue_member_transfer_guard() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $transfer$
DECLARE actor text; scoped_org uuid; prior public.ue_member_transfer_events%ROWTYPE; root public.ue_member_transfer_events%ROWTYPE; last_dispute integer; principal text; allowed boolean;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_TRANSFER_APPEND_ONLY' USING ERRCODE='23514';END IF;
 actor:=nullif(current_setting('app.current_user_id',true),'');scoped_org:=nullif(current_setting('app.current_org_id',true),'')::uuid;
 IF actor IS NULL OR NEW.recorded_by IS DISTINCT FROM actor OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp()
 OR scoped_org NOT IN(NEW.source_organization_id,NEW.destination_organization_id) THEN RAISE EXCEPTION 'MEMBER_TRANSFER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;
 FOR principal IN SELECT DISTINCT p FROM unnest(ARRAY[actor,NEW.member_user_id])p ORDER BY p LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0));END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||NEW.transfer_id::text,0));
 allowed:=coalesce(user_management.auth_business_org_authorized(scoped_org,ARRAY['admin']::text[]),false);
 IF NOT allowed AND NOT(NEW.action IN('disputed','appealed') AND actor=NEW.member_user_id AND user_management.auth_business_org_authorized(scoped_org,NULL::text[])) THEN RAISE EXCEPTION 'MEMBER_TRANSFER_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;
 SELECT * INTO prior FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND THEN
  IF NEW.action<>'requested' OR NEW.revision<>1 OR scoped_org<>NEW.source_organization_id
   OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(scoped_org,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id)<>1
  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_SOURCE_REQUIRED' USING ERRCODE='42501';END IF;
 ELSE
  SELECT * INTO root FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND revision=1;
  IF NEW.source_organization_id<>root.source_organization_id OR NEW.destination_organization_id<>root.destination_organization_id
   OR NEW.member_user_id<>root.member_user_id OR NEW.effective_from<>root.effective_from OR NEW.consent_evidence_ref<>root.consent_evidence_ref
   OR NEW.revision<>prior.revision+1 OR (prior.action IN('completed','cancelled') AND NEW.action NOT IN('disputed','appealed')) OR NEW.action='requested'
  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_STALE_OR_IMMUTABLE' USING ERRCODE='23514';END IF;
  IF NEW.action IN('destination_confirmed','completed') THEN
   IF scoped_org<>root.destination_organization_id OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(scoped_org,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id AND m.member_active AND m.user_active AND m.lifecycle_state='active')<>1
   THEN RAISE EXCEPTION 'MEMBER_TRANSFER_DESTINATION_ONBOARDING_REQUIRED' USING ERRCODE='42501';END IF;
  END IF;
  IF NEW.action IN('source_reviewed','resolved','cancelled') AND scoped_org<>root.source_organization_id THEN RAISE EXCEPTION 'MEMBER_TRANSFER_SOURCE_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;
  IF NEW.action='source_reviewed' THEN
   IF NOT EXISTS(SELECT FROM user_management.ue_authority_membership_rows(scoped_org,ARRAY[NEW.member_user_id])m WHERE m.user_id=NEW.member_user_id AND m.role='member')
    OR EXISTS(SELECT FROM public.ue_authority_resource_relationships r WHERE r.organization_id=scoped_org AND r.principal_user_id=NEW.member_user_id AND r.status='active' AND r.revoked_at IS NULL AND (r.expires_at IS NULL OR r.expires_at>transaction_timestamp()) AND r.relation IN('owner','assignee','collaborator'))
    OR EXISTS(SELECT FROM public.ue_authority_mandates m WHERE m.organization_id=scoped_org AND m.principal_user_id=NEW.member_user_id AND m.status='active' AND m.revoked_at IS NULL AND (m.expires_at IS NULL OR m.expires_at>transaction_timestamp()))
   THEN RAISE EXCEPTION 'MEMBER_TRANSFER_SOURCE_AUTHORITY_REVIEW_PENDING' USING ERRCODE='23514';END IF;
  END IF;
  SELECT max(revision) INTO last_dispute FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action IN('disputed','appealed');
  IF NEW.action IN('source_reviewed','destination_confirmed','completed') AND last_dispute IS NOT NULL
   AND NOT EXISTS(SELECT FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action='resolved' AND revision>last_dispute)
  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_DISPUTE_REVIEW_REQUIRED' USING ERRCODE='23514';END IF;
  IF NEW.action='completed' AND (NOT EXISTS(SELECT FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action='source_reviewed' AND revision>coalesce(last_dispute,0))
    OR NOT EXISTS(SELECT FROM public.ue_member_transfer_events WHERE transfer_id=NEW.transfer_id AND action='destination_confirmed' AND revision>coalesce(last_dispute,0)))
  THEN RAISE EXCEPTION 'MEMBER_TRANSFER_APPROVALS_REQUIRED' USING ERRCODE='23514';END IF;
 END IF;
 RETURN NEW;
END $transfer$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_member_transfer_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER ue_member_transfer_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_member_transfer_events FOR EACH ROW EXECUTE FUNCTION public.ue_member_transfer_guard();
--> statement-breakpoint
CREATE TABLE public.ue_member_identity_review_events(
 id uuid PRIMARY KEY,review_id uuid NOT NULL,organization_id uuid NOT NULL CONSTRAINT ue_member_identity_org_fk REFERENCES public.organizations(id),revision integer NOT NULL CONSTRAINT ue_member_identity_revision_positive CHECK(revision>0),
 status text NOT NULL CONSTRAINT ue_member_identity_status CHECK(status IN('opened','resolved','rejected')),origin text NOT NULL CONSTRAINT ue_member_identity_origin CHECK(origin IN('manual','import')),source_system text NOT NULL CONSTRAINT ue_member_identity_source CHECK(length(btrim(source_system)) BETWEEN 1 AND 100),
 external_member_id text NOT NULL CONSTRAINT ue_member_identity_external CHECK(length(btrim(external_member_id)) BETWEEN 1 AND 255),review_digest text NOT NULL CONSTRAINT ue_member_identity_digest CHECK(review_digest~'^[a-f0-9]{64}$'),
 candidate_member_ids uuid[] NOT NULL CONSTRAINT ue_member_identity_candidates CHECK(cardinality(candidate_member_ids) BETWEEN 0 AND 20),selected_member_id uuid,
 evidence_ref text NOT NULL CONSTRAINT ue_member_identity_evidence CHECK(length(btrim(evidence_ref)) BETWEEN 1 AND 200),note text CONSTRAINT ue_member_identity_note CHECK(length(note)<=2000),recorded_by text NOT NULL,
 recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(),operation_id uuid NOT NULL,
 CONSTRAINT ue_member_identity_selected CHECK((status='resolved')=(selected_member_id IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_member_identity_revision ON public.ue_member_identity_review_events(review_id,revision);
CREATE UNIQUE INDEX ue_member_identity_operation ON public.ue_member_identity_review_events(organization_id,operation_id);
--> statement-breakpoint
CREATE INDEX ue_member_identity_review_scope ON public.ue_member_identity_review_events(organization_id,source_system,external_member_id,review_id,revision);
--> statement-breakpoint
CREATE FUNCTION public.ue_member_identity_review_guard() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $identity$
DECLARE actor text;prior public.ue_member_identity_review_events%ROWTYPE;target text;candidate uuid;principal text;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_APPEND_ONLY' USING ERRCODE='23514';END IF;
 actor:=nullif(current_setting('app.current_user_id',true),'');
 IF NEW.recorded_by IS DISTINCT FROM actor OR NEW.organization_id IS DISTINCT FROM nullif(current_setting('app.current_org_id',true),'')::uuid
 OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp() OR NOT (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]),false) OR (NEW.origin='import' AND NEW.status='opened' AND NEW.revision=1 AND (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]),false) AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) import_actor WHERE import_actor.user_id=actor AND import_actor.organization_id=NEW.organization_id AND import_actor.member_active AND import_actor.user_active AND import_actor.lifecycle_state='active' AND lower(import_actor.role)=ANY(ARRAY['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance']::text[])))))
 THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;
 -- Candidate IDs are real tenant roster rows, never minted identities. Resolution revalidates its canonical subject separately.
 IF (SELECT count(DISTINCT x) FROM unnest(NEW.candidate_member_ids)x)<>cardinality(NEW.candidate_member_ids)
 OR (SELECT count(*) FROM public.organization_members WHERE organization_id=NEW.organization_id AND id=ANY(NEW.candidate_member_ids))<>cardinality(NEW.candidate_member_ids)
 THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_CANDIDATES_REQUIRED' USING ERRCODE='23514';END IF;
 IF NEW.selected_member_id IS NOT NULL THEN
  IF NOT NEW.selected_member_id=ANY(NEW.candidate_member_ids) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_SELECTED_CANDIDATE_REQUIRED' USING ERRCODE='23514';END IF;
  SELECT user_id INTO target FROM public.organization_members WHERE organization_id=NEW.organization_id AND id=NEW.selected_member_id;
 END IF;
 FOR principal IN SELECT DISTINCT p FROM unnest(array_remove(ARRAY[actor,target],NULL))p ORDER BY p LOOP PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0));END LOOP;
 FOR candidate IN SELECT x FROM unnest(NEW.candidate_member_ids)x ORDER BY x LOOP PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||candidate::text,0));END LOOP;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue-member-identity:'||NEW.organization_id::text||':'||NEW.source_system||':'||NEW.external_member_id,0));
 IF NOT (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]),false) OR (NEW.origin='import' AND NEW.status='opened' AND NEW.revision=1 AND (coalesce(user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]),false) AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[actor]) import_actor WHERE import_actor.user_id=actor AND import_actor.organization_id=NEW.organization_id AND import_actor.member_active AND import_actor.user_active AND import_actor.lifecycle_state='active' AND lower(import_actor.role)=ANY(ARRAY['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance']::text[]))))) THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_ADMIN_REQUIRED' USING ERRCODE='42501';END IF;
 SELECT * INTO prior FROM public.ue_member_identity_review_events WHERE review_id=NEW.review_id ORDER BY revision DESC LIMIT 1;
 IF NOT FOUND THEN
  IF NEW.status<>'opened' OR NEW.revision<>1 THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_OPEN_REQUIRED' USING ERRCODE='23514';END IF;
 ELSE
  IF prior.status<>'opened' OR NEW.revision<>prior.revision+1 OR NEW.organization_id<>prior.organization_id
   OR NEW.origin<>prior.origin OR NEW.source_system<>prior.source_system OR NEW.external_member_id<>prior.external_member_id OR (NEW.status<>'opened' AND (NEW.review_digest<>prior.review_digest OR NEW.candidate_member_ids<>prior.candidate_member_ids)) OR (NEW.status='opened' AND (cardinality(NEW.candidate_member_ids)=0 OR NEW.candidate_member_ids=prior.candidate_member_ids))
  THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_STALE_OR_IMMUTABLE' USING ERRCODE='23514';END IF;
 END IF;
 IF NEW.status='resolved' AND (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[target])m WHERE m.user_id=target)<>1
 THEN RAISE EXCEPTION 'MEMBER_IDENTITY_REVIEW_CANONICAL_TARGET_REQUIRED' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $identity$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_member_identity_review_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER ue_member_identity_review_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_member_identity_review_events FOR EACH ROW EXECUTE FUNCTION public.ue_member_identity_review_guard();
--> statement-breakpoint
-- A permitted direct runtime INSERT is not a way to omit the mandatory same-transaction audit.
CREATE FUNCTION public.ue_member_lifecycle_audit_guard() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $audit$
DECLARE expected_action text;org uuid;
BEGIN
 IF TG_TABLE_NAME='ue_member_lifecycle_events' THEN expected_action:='member.lifecycle.fact_recorded';org:=NEW.organization_id;
 ELSIF TG_TABLE_NAME='ue_member_transfer_events' THEN expected_action:='member.transfer.'||NEW.action;org:=nullif(current_setting('app.current_org_id',true),'')::uuid;
 ELSE expected_action:='member.identity_review.'||NEW.status;org:=NEW.organization_id;END IF;
 -- Existing canonical MVCC predicate retains xid epochs and legitimate savepoint children; restored identifiers confer no proof.
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=org AND a.resource_id::text=NEW.id::text
  AND a.user_id::text=NEW.recorded_by AND a.action=expected_action AND a.details->>'operationId'=NEW.operation_id::text
  AND public.ue_case_domain_row_current(a.xmin))
 THEN RAISE EXCEPTION 'MEMBER_LIFECYCLE_MANDATORY_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 RETURN NULL;
END $audit$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_member_lifecycle_audit_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_member_fact_audit AFTER INSERT ON public.ue_member_lifecycle_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_audit_guard();
CREATE CONSTRAINT TRIGGER ue_member_transfer_audit AFTER INSERT ON public.ue_member_transfer_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_audit_guard();
CREATE CONSTRAINT TRIGGER ue_member_identity_audit AFTER INSERT ON public.ue_member_identity_review_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_member_lifecycle_audit_guard();
