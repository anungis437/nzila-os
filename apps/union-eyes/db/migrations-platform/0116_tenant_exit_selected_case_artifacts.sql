-- Prospective0116: selected-case encrypted exports only; no institution controller or deletion power.
--> statement-breakpoint
CREATE TABLE "ue_tenant_exit_artifacts" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"request_id" uuid NOT NULL,
	"envelope_version" integer NOT NULL,
	"purpose" text NOT NULL,
	"included_case_ids" uuid[] NOT NULL,
	"inventory" jsonb NOT NULL,
	"ciphertext" "bytea" NOT NULL,
	"nonce" text NOT NULL,
	"tag" text NOT NULL,
	"plaintext_sha256" text NOT NULL,
	"plaintext_bytes" integer NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ue_exit_artifact_per_request" UNIQUE("organization_id","user_id","request_id"),
	CONSTRAINT "ue_exit_artifact_purpose" CHECK (purpose='ue_tenant_exit_selected_cases_v1' AND envelope_version=1),
	CONSTRAINT "ue_exit_artifact_scope" CHECK (cardinality(included_case_ids) BETWEEN 1 AND 10),
	CONSTRAINT "ue_exit_artifact_inventory" CHECK (jsonb_typeof(inventory)='array' AND jsonb_array_length(inventory) BETWEEN 1 AND 10),
	CONSTRAINT "ue_exit_artifact_nonce" CHECK (nonce~'^[a-f0-9]{24}$' AND tag~'^[a-f0-9]{32}$'),
	CONSTRAINT "ue_exit_artifact_digest" CHECK (plaintext_sha256~'^[a-f0-9]{64}$'),
	CONSTRAINT "ue_exit_artifact_bytes" CHECK (plaintext_bytes BETWEEN 1 AND 2097152 AND octet_length(ciphertext)=plaintext_bytes)
);

--> statement-breakpoint
CREATE TABLE "ue_tenant_exit_requests" (
	"id" uuid PRIMARY KEY NOT NULL,
	"organization_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"operation_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"reason" text NOT NULL,
	"selected_cases" jsonb NOT NULL,
	"status" text NOT NULL,
	"revision" integer NOT NULL,
	"institution_disposition" text NOT NULL,
	"block_reason" text,
	"artifact_id" uuid,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	CONSTRAINT "ue_exit_request_actor_identity" UNIQUE("organization_id","user_id","id"),
	CONSTRAINT "ue_exit_request_operation" UNIQUE("organization_id","user_id","operation_id"),
	CONSTRAINT "ue_exit_request_purpose" CHECK (purpose='ue_tenant_exit_selected_cases_v1'),
	CONSTRAINT "ue_exit_request_status" CHECK (status IN('requested','partial_ready','blocked','cancelled')),
	CONSTRAINT "ue_exit_request_revision" CHECK (revision>=0),
	CONSTRAINT "ue_exit_request_reason" CHECK (length(btrim(reason)) BETWEEN 1 AND 1000),
	CONSTRAINT "ue_exit_request_scope" CHECK (jsonb_typeof(selected_cases)='array' AND jsonb_array_length(selected_cases) BETWEEN 1 AND 10),
	CONSTRAINT "ue_exit_request_institution" CHECK (institution_disposition='blocked_missing_adopted_controller_retention_holds'),
	CONSTRAINT "ue_exit_request_artifact" CHECK ((status='partial_ready' AND artifact_id IS NOT NULL) OR status IN('requested','blocked','cancelled'))
);

--> statement-breakpoint
ALTER TABLE "ue_tenant_exit_artifacts" ADD CONSTRAINT "ue_exit_artifact_request_fk" FOREIGN KEY ("organization_id","user_id","request_id") REFERENCES "public"."ue_tenant_exit_requests"("organization_id","user_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ue_tenant_exit_requests" ADD CONSTRAINT "ue_exit_request_org_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "ue_exit_request_history" ON "ue_tenant_exit_requests" USING btree ("organization_id","user_id","created_at","id");
--> statement-breakpoint
CREATE FUNCTION public."ue_tenant_exit_write_guard"() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $ue_guard$
DECLARE actor text; org uuid; rowdata jsonb; olddata jsonb; item jsonb; ids text[]; parent public.ue_tenant_exit_requests%ROWTYPE; source public.ue_tenant_exit_artifacts%ROWTYPE;
BEGIN
 IF TG_OP='DELETE' OR (TG_TABLE_NAME='ue_tenant_exit_artifacts' AND TG_OP<>'INSERT') THEN
  RAISE EXCEPTION 'TENANT_EXIT_RECORD_RETAINED' USING ERRCODE='23514';END IF;
 rowdata:=to_jsonb(NEW);actor:=nullif(current_setting('app.current_user_id',true),'');org:=nullif(current_setting('app.current_org_id',true),'')::uuid;
 IF current_user<>'union_eyes_runtime' OR actor IS NULL OR rowdata->>'user_id' IS DISTINCT FROM actor OR (rowdata->>'organization_id')::uuid IS DISTINCT FROM org
 OR NOT coalesce(user_management.auth_business_org_authorized(org,NULL::text[]),false) THEN
  RAISE EXCEPTION 'TENANT_EXIT_VERIFIED_REQUESTER_REQUIRED' USING ERRCODE='42501';END IF;
 IF TG_TABLE_NAME='ue_tenant_exit_requests' THEN
  IF TG_OP='INSERT' THEN
   IF NEW.status<>'requested' OR NEW.revision<>0 OR NEW.artifact_id IS NOT NULL OR NEW.block_reason IS NOT NULL THEN
    RAISE EXCEPTION 'TENANT_EXIT_REQUEST_GENESIS_REQUIRED' USING ERRCODE='23514';END IF;
   NEW.created_at:=transaction_timestamp();NEW.updated_at:=transaction_timestamp();
   FOR item IN SELECT value FROM jsonb_array_elements(NEW.selected_cases) LOOP
    IF jsonb_typeof(item)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(item))<>2 OR item->>'kind' IS DISTINCT FROM 'claim'
      OR coalesce(item->>'id','')!~'^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' THEN
     RAISE EXCEPTION 'TENANT_EXIT_EXPLICIT_PRIMARY_SCOPE_REQUIRED' USING ERRCODE='23514';END IF;
    IF (item->>'id')=ANY(coalesce(ids,ARRAY[]::text[])) THEN RAISE EXCEPTION 'TENANT_EXIT_DUPLICATE_CASE' USING ERRCODE='23514';END IF;
    ids:=array_append(ids,item->>'id');END LOOP;
  ELSE
   olddata:=to_jsonb(OLD);
   IF rowdata-ARRAY['status','revision','block_reason','artifact_id','updated_at'] IS DISTINCT FROM
      olddata-ARRAY['status','revision','block_reason','artifact_id','updated_at'] OR NEW.revision<>OLD.revision+1
      OR NOT((OLD.status='requested' AND NEW.status IN('partial_ready','blocked','cancelled')) OR (OLD.status='partial_ready' AND NEW.status='cancelled'))
      OR (OLD.artifact_id IS NOT NULL AND NEW.artifact_id IS DISTINCT FROM OLD.artifact_id)
      OR (OLD.artifact_id IS NULL AND NEW.artifact_id IS NOT NULL AND NEW.status<>'partial_ready') THEN
    RAISE EXCEPTION 'TENANT_EXIT_TRANSITION_REFUSED' USING ERRCODE='23514';END IF;
   IF NEW.status='partial_ready' THEN
    SELECT * INTO source FROM public.ue_tenant_exit_artifacts WHERE id=NEW.artifact_id AND organization_id=org AND user_id=actor AND request_id=NEW.id;
    IF NOT FOUND THEN RAISE EXCEPTION 'TENANT_EXIT_BOUND_ARTIFACT_REQUIRED' USING ERRCODE='23514';END IF;
   END IF;
   NEW.updated_at:=transaction_timestamp();
  END IF;
 ELSE
  SELECT * INTO parent FROM public.ue_tenant_exit_requests WHERE id=NEW.request_id AND organization_id=org AND user_id=actor;
  IF NOT FOUND OR parent.status<>'requested' THEN RAISE EXCEPTION 'TENANT_EXIT_OPEN_OWN_REQUEST_REQUIRED' USING ERRCODE='23514';END IF;
  IF cardinality(NEW.included_case_ids)<>(SELECT count(DISTINCT value) FROM unnest(NEW.included_case_ids)value)
   OR EXISTS(SELECT FROM unnest(NEW.included_case_ids)id WHERE NOT EXISTS(SELECT FROM jsonb_array_elements(parent.selected_cases)c WHERE c->>'id'=id::text AND c->>'kind'='claim')) THEN
   RAISE EXCEPTION 'TENANT_EXIT_ARTIFACT_SCOPE_REFUSED' USING ERRCODE='23514';END IF;
  IF jsonb_array_length(NEW.inventory)<>jsonb_array_length(parent.selected_cases) THEN RAISE EXCEPTION 'TENANT_EXIT_INVENTORY_SCOPE_REFUSED' USING ERRCODE='23514';END IF;
  ids:=ARRAY[]::text[];
  FOR item IN SELECT value FROM jsonb_array_elements(NEW.inventory) LOOP
   IF jsonb_typeof(item)<>'object' OR (SELECT count(*) FROM jsonb_object_keys(item))<>3 OR item->>'kind' IS DISTINCT FROM 'claim'
     OR item->>'disposition' IS NULL OR item->>'disposition' NOT IN('included','not_available_for_export')
     OR NOT EXISTS(SELECT FROM jsonb_array_elements(parent.selected_cases)c WHERE c->>'id'=item->>'id')
     OR (item->>'id')=ANY(ids) OR ((item->>'disposition'='included') IS DISTINCT FROM ((item->>'id')::uuid=ANY(NEW.included_case_ids))) THEN
    RAISE EXCEPTION 'TENANT_EXIT_INVENTORY_SCOPE_REFUSED' USING ERRCODE='23514';END IF;
   ids:=array_append(ids,item->>'id');END LOOP;
  NEW.created_at:=transaction_timestamp();
 END IF;
 RETURN NEW;
END
$ue_guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public."ue_tenant_exit_write_guard"() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE FUNCTION public."ue_tenant_exit_audit_guard"() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $ue_guard$
DECLARE rowdata jsonb; expected_action text; actor text; org uuid; request_id uuid;
BEGIN
 rowdata:=to_jsonb(NEW);actor:=rowdata->>'user_id';org:=(rowdata->>'organization_id')::uuid;
 IF TG_TABLE_NAME='ue_tenant_exit_artifacts' THEN expected_action:='tenant_exit.artifact.prepared';request_id:=(rowdata->>'request_id')::uuid;
  IF NOT EXISTS(SELECT FROM public.ue_tenant_exit_requests r WHERE r.id=request_id AND r.organization_id=org AND r.user_id=actor AND r.artifact_id=(rowdata->>'id')::uuid AND r.status IN('partial_ready','cancelled')) THEN
   RAISE EXCEPTION 'TENANT_EXIT_ATOMIC_ARTIFACT_BINDING_REQUIRED' USING ERRCODE='23514';END IF;
 ELSE expected_action:=CASE WHEN TG_OP='INSERT' THEN 'tenant_exit.request.created' ELSE 'tenant_exit.request.'||(rowdata->>'status') END;request_id:=(rowdata->>'id')::uuid;END IF;
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=org AND a.user_id::text=actor AND a.resource_id::text=rowdata->>'id'
  AND a.resource_type=TG_TABLE_NAME AND a.action=expected_action AND a.details->>'requestId'=request_id::text
  AND (TG_TABLE_NAME<>'ue_tenant_exit_artifacts' OR (a.details->>'sha256'=rowdata->>'plaintext_sha256' AND a.details->>'bytes'=rowdata->>'plaintext_bytes'))
  AND public.ue_case_domain_row_current(a.xmin)) THEN
  RAISE EXCEPTION 'TENANT_EXIT_MANDATORY_ATOMIC_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 RETURN NULL;
END
$ue_guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public."ue_tenant_exit_audit_guard"() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE FUNCTION public."ue_tenant_exit_audit_immutable"() RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $ue_guard$
BEGIN
 IF strpos(OLD.action,'tenant_exit.')=1 THEN RAISE EXCEPTION 'TENANT_EXIT_AUDIT_RETAINED' USING ERRCODE='23514';END IF;
 IF TG_OP='UPDATE' THEN
  IF strpos(NEW.action,'tenant_exit.')=1 THEN RAISE EXCEPTION 'TENANT_EXIT_AUDIT_RETAINED' USING ERRCODE='23514';END IF;
  RETURN NEW;
 END IF;
 RETURN OLD;
END
$ue_guard$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public."ue_tenant_exit_audit_immutable"() FROM PUBLIC,union_eyes_runtime,union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER ue_tenant_exit_requests_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_tenant_exit_requests FOR EACH ROW EXECUTE FUNCTION public.ue_tenant_exit_write_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_tenant_exit_requests_audit_guard AFTER INSERT OR UPDATE ON public.ue_tenant_exit_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_tenant_exit_audit_guard();
--> statement-breakpoint
CREATE TRIGGER ue_tenant_exit_artifacts_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_tenant_exit_artifacts FOR EACH ROW EXECUTE FUNCTION public.ue_tenant_exit_write_guard();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ue_tenant_exit_artifacts_audit_guard AFTER INSERT OR UPDATE ON public.ue_tenant_exit_artifacts DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_tenant_exit_audit_guard();
--> statement-breakpoint
CREATE TRIGGER ue_tenant_exit_receipt_audit_immutable BEFORE UPDATE OR DELETE ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION public.ue_tenant_exit_audit_immutable();
