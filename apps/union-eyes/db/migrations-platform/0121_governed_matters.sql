-- Governed matters: the shared storage of the specialized governed workflows (Step 2 G16 and the remaining democratic
-- workflows). A matter is a typed, confidential record kept apart from employer grievances; its history is an
-- append-only act log; who may see it is an append-only party register. Matter types, their acts and who may decide
-- are application- and adopted-instrument-defined; storage enforces actor/tenant context, append-only history,
-- per-matter sequencing, party-only visibility, roster changes recorded as acts, and mandatory same-transaction audit.
-- Confers no account, case, office, voting or finance authority.
CREATE TABLE public.ue_governed_matters (
 id uuid PRIMARY KEY, organization_id uuid NOT NULL CONSTRAINT ue_governed_matter_org_fk REFERENCES public.organizations(id),
 matter_type text NOT NULL CONSTRAINT ue_governed_matter_type CHECK(matter_type ~ '^[a-z][a-z0-9_]{2,62}$'),
 subject_member_user_id text CONSTRAINT ue_governed_matter_subject CHECK(subject_member_user_id IS NULL OR length(btrim(subject_member_user_id)) BETWEEN 1 AND 255),
 title text NOT NULL CONSTRAINT ue_governed_matter_title CHECK(length(btrim(title)) BETWEEN 3 AND 200),
 opened_by text NOT NULL, opened_at timestamptz NOT NULL DEFAULT transaction_timestamp(), operation_id uuid NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_governed_matter_operation ON public.ue_governed_matters(organization_id,operation_id);
--> statement-breakpoint
CREATE INDEX ue_governed_matter_type_scope ON public.ue_governed_matters(organization_id,matter_type,opened_at);
--> statement-breakpoint
CREATE TABLE public.ue_governed_matter_acts (
 id uuid PRIMARY KEY, organization_id uuid NOT NULL CONSTRAINT ue_governed_act_org_fk REFERENCES public.organizations(id),
 matter_id uuid NOT NULL, revision integer NOT NULL CONSTRAINT ue_governed_act_revision_positive CHECK(revision>0),
 act text NOT NULL CONSTRAINT ue_governed_act_name CHECK(act ~ '^[a-z][a-z0-9_]{2,62}$'),
 payload jsonb NOT NULL CONSTRAINT ue_governed_act_payload CHECK(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=32768),
 evidence_ref text CONSTRAINT ue_governed_act_evidence CHECK(evidence_ref IS NULL OR length(btrim(evidence_ref)) BETWEEN 1 AND 200),
 decision_mandate_id uuid,
 recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(), operation_id uuid NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_governed_act_revision ON public.ue_governed_matter_acts(matter_id,revision);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_governed_act_operation ON public.ue_governed_matter_acts(organization_id,operation_id);
--> statement-breakpoint
CREATE TABLE public.ue_governed_matter_parties (
 id uuid PRIMARY KEY, organization_id uuid NOT NULL CONSTRAINT ue_governed_party_org_fk REFERENCES public.organizations(id),
 matter_id uuid NOT NULL, revision integer NOT NULL CONSTRAINT ue_governed_party_revision_positive CHECK(revision>0),
 principal_user_id text NOT NULL CONSTRAINT ue_governed_party_principal CHECK(length(btrim(principal_user_id)) BETWEEN 1 AND 255),
 party_role text NOT NULL CONSTRAINT ue_governed_party_role CHECK(party_role IN('handler','body_member','subject','representative','observer')),
 action text NOT NULL CONSTRAINT ue_governed_party_action CHECK(action IN('granted','revoked')),
 recorded_by text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT transaction_timestamp(), operation_id uuid NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_governed_party_revision ON public.ue_governed_matter_parties(matter_id,revision);
--> statement-breakpoint
CREATE UNIQUE INDEX ue_governed_party_operation ON public.ue_governed_matter_parties(organization_id,operation_id);
--> statement-breakpoint
CREATE INDEX ue_governed_party_scope ON public.ue_governed_matter_parties(organization_id,principal_user_id,matter_id,revision);
--> statement-breakpoint
CREATE FUNCTION public.ue_governed_matter_guard() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $matter$
DECLARE actor text; scoped_org uuid; opener text; head integer; own_role text; own_action text; prior_action text; granted jsonb;
BEGIN
 IF TG_OP<>'INSERT' THEN RAISE EXCEPTION 'GOVERNED_MATTER_APPEND_ONLY' USING ERRCODE='23514'; END IF;
 actor:=nullif(current_setting('app.current_user_id',true),'');scoped_org:=nullif(current_setting('app.current_org_id',true),'')::uuid;
 IF actor IS NULL OR NEW.organization_id IS DISTINCT FROM scoped_org
  OR NOT coalesce(user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]),false)
 THEN RAISE EXCEPTION 'GOVERNED_MATTER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_TABLE_NAME='ue_governed_matters' THEN
  IF NEW.opened_by IS DISTINCT FROM actor OR NEW.opened_at IS DISTINCT FROM transaction_timestamp() THEN
   RAISE EXCEPTION 'GOVERNED_MATTER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;
  IF NEW.subject_member_user_id IS NOT NULL AND (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[NEW.subject_member_user_id])m
   WHERE m.user_id=NEW.subject_member_user_id)<>1 THEN RAISE EXCEPTION 'GOVERNED_MATTER_SUBJECT_REQUIRED' USING ERRCODE='42501';END IF;
  RETURN NEW;
 END IF;
 IF NEW.recorded_by IS DISTINCT FROM actor OR NEW.recorded_at IS DISTINCT FROM transaction_timestamp() THEN
  RAISE EXCEPTION 'GOVERNED_MATTER_CONTEXT_REQUIRED' USING ERRCODE='42501';END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.governed-matter:'||NEW.matter_id::text,0));
 SELECT m.opened_by INTO opener FROM public.ue_governed_matters m WHERE m.organization_id=NEW.organization_id AND m.id=NEW.matter_id;
 IF opener IS NULL THEN RAISE EXCEPTION 'GOVERNED_MATTER_NOT_FOUND' USING ERRCODE='42501';END IF;
 SELECT p.party_role,p.action INTO own_role,own_action FROM public.ue_governed_matter_parties p
  WHERE p.matter_id=NEW.matter_id AND p.principal_user_id=actor ORDER BY p.revision DESC LIMIT 1;
 SELECT max(a.revision) INTO head FROM public.ue_governed_matter_acts a WHERE a.matter_id=NEW.matter_id;
 IF TG_TABLE_NAME='ue_governed_matter_acts' THEN
  IF own_action IS DISTINCT FROM 'granted' THEN RAISE EXCEPTION 'GOVERNED_MATTER_PARTY_REQUIRED' USING ERRCODE='42501';END IF;
  IF NEW.revision<>coalesce(head,0)+1 THEN RAISE EXCEPTION 'GOVERNED_MATTER_STALE' USING ERRCODE='23514';END IF;
  IF (NEW.revision=1)<>(NEW.act='opened') THEN RAISE EXCEPTION 'GOVERNED_MATTER_OPENING_REQUIRED' USING ERRCODE='23514';END IF;
  IF NEW.act IN('party_granted','party_revoked') AND own_role IS DISTINCT FROM 'handler' AND actor IS DISTINCT FROM opener THEN
   RAISE EXCEPTION 'GOVERNED_MATTER_HANDLER_REQUIRED' USING ERRCODE='42501';END IF;
  RETURN NEW;
 END IF;
 -- The party register: the opener's own first grant opens the roster; every later change is a recorded act of this revision.
 IF coalesce(head,0)=0 AND NOT EXISTS(SELECT FROM public.ue_governed_matter_parties p WHERE p.matter_id=NEW.matter_id) THEN
  IF NEW.revision<>1 OR NEW.action<>'granted' OR NEW.principal_user_id IS DISTINCT FROM actor OR actor IS DISTINCT FROM opener
   OR NEW.party_role NOT IN('handler','subject') THEN RAISE EXCEPTION 'GOVERNED_MATTER_OPENING_REQUIRED' USING ERRCODE='23514';END IF;
  RETURN NEW;
 END IF;
 SELECT a.payload INTO granted FROM public.ue_governed_matter_acts a WHERE a.matter_id=NEW.matter_id AND a.revision=NEW.revision
  AND a.recorded_by=actor AND a.act=CASE NEW.action WHEN 'granted' THEN 'party_granted' ELSE 'party_revoked' END;
 IF granted IS NULL OR granted->>'principalUserId' IS DISTINCT FROM NEW.principal_user_id OR granted->>'role' IS DISTINCT FROM NEW.party_role
 THEN RAISE EXCEPTION 'GOVERNED_MATTER_ROSTER_ACT_REQUIRED' USING ERRCODE='23514';END IF;
 SELECT CASE WHEN a.act='party_granted' THEN 'granted' ELSE 'revoked' END INTO prior_action FROM public.ue_governed_matter_acts a
  WHERE a.matter_id=NEW.matter_id AND a.revision<NEW.revision AND a.act IN('party_granted','party_revoked') AND a.payload->>'principalUserId'=NEW.principal_user_id
  ORDER BY a.revision DESC LIMIT 1;
 IF NEW.principal_user_id=opener AND prior_action IS NULL THEN prior_action:='granted';END IF;
 IF (NEW.action='granted' AND prior_action='granted') OR (NEW.action='revoked' AND prior_action IS DISTINCT FROM 'granted') THEN
  RAISE EXCEPTION 'GOVERNED_MATTER_ROSTER_STALE' USING ERRCODE='23514';END IF;
 IF NEW.action='granted' AND (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[NEW.principal_user_id])m
  WHERE m.user_id=NEW.principal_user_id)<>1 THEN RAISE EXCEPTION 'GOVERNED_MATTER_PARTY_MEMBER_REQUIRED' USING ERRCODE='42501';END IF;
 RETURN NEW;
END $matter$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_governed_matter_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER ue_governed_matter_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_governed_matters FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_guard();
--> statement-breakpoint
CREATE TRIGGER ue_governed_act_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_governed_matter_acts FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_guard();
--> statement-breakpoint
CREATE TRIGGER ue_governed_party_immutable BEFORE INSERT OR UPDATE OR DELETE ON public.ue_governed_matter_parties FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_guard();
--> statement-breakpoint
-- A permitted direct runtime INSERT is not a way to omit the mandatory same-transaction audit.
CREATE FUNCTION public.ue_governed_matter_audit_guard() RETURNS trigger
 LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $audit$
DECLARE expected_action text; author text;
BEGIN
 IF TG_TABLE_NAME='ue_governed_matters' THEN expected_action:='governed_matter.opened';author:=NEW.opened_by;
 ELSIF TG_TABLE_NAME='ue_governed_matter_acts' THEN expected_action:='governed_matter.act.'||NEW.act;author:=NEW.recorded_by;
 ELSE expected_action:='governed_matter.party_'||NEW.action;author:=NEW.recorded_by;END IF;
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.resource_id::text=NEW.id::text
  AND a.user_id::text=author AND a.action=expected_action AND a.details->>'operationId'=NEW.operation_id::text
  AND public.ue_case_domain_row_current(a.xmin))
 THEN RAISE EXCEPTION 'GOVERNED_MATTER_MANDATORY_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 RETURN NULL;
END $audit$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_governed_matter_audit_guard() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_governed_matter_audit AFTER INSERT ON public.ue_governed_matters DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_audit_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_governed_act_audit AFTER INSERT ON public.ue_governed_matter_acts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_audit_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_governed_party_audit AFTER INSERT ON public.ue_governed_matter_parties DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_governed_matter_audit_guard();
