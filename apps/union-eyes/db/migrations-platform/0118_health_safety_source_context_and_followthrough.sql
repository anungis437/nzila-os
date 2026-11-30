-- PLATFORM_SQL 0118_health_safety_source_context_and_followthrough
-- New source-reviewed context filters and metadata-only follow-through. No historical backfill or clinical privilege.
CREATE TABLE "ue_hs_committee_case_contexts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"committee_id" uuid NOT NULL,
	"claim_id" uuid,
	"grievance_id" uuid,
	"source_instrument" text NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"proposed_by" text NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"reviewed_by" text,
	"reviewed_at" timestamp with time zone,
	"revoked_by" text,
	"revoked_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "ue_hs_context_one_case" CHECK (num_nonnulls("ue_hs_committee_case_contexts"."claim_id","ue_hs_committee_case_contexts"."grievance_id")=1),
	CONSTRAINT "ue_hs_context_source" CHECK (length(btrim("ue_hs_committee_case_contexts"."source_instrument")) BETWEEN 1 AND 2000 AND "ue_hs_committee_case_contexts"."source_instrument"=btrim("ue_hs_committee_case_contexts"."source_instrument") AND "ue_hs_committee_case_contexts"."source_instrument"<>'PENDING_INSTITUTIONAL_SOURCE' AND "ue_hs_committee_case_contexts"."source_instrument"!~ '[[:cntrl:]]'),
	CONSTRAINT "ue_hs_context_state" CHECK ("ue_hs_committee_case_contexts"."status" IN ('proposed','reviewed','revoked') AND "ue_hs_committee_case_contexts"."version">0),
	CONSTRAINT "ue_hs_context_clocks" CHECK (isfinite("ue_hs_committee_case_contexts"."proposed_at") AND isfinite("ue_hs_committee_case_contexts"."updated_at") AND ("ue_hs_committee_case_contexts"."reviewed_at" IS NULL OR isfinite("ue_hs_committee_case_contexts"."reviewed_at")) AND ("ue_hs_committee_case_contexts"."revoked_at" IS NULL OR isfinite("ue_hs_committee_case_contexts"."revoked_at"))),
	CONSTRAINT "ue_hs_context_provenance" CHECK (("ue_hs_committee_case_contexts"."status"<>'proposed' OR ("ue_hs_committee_case_contexts"."reviewed_by" IS NULL AND "ue_hs_committee_case_contexts"."reviewed_at" IS NULL AND "ue_hs_committee_case_contexts"."revoked_by" IS NULL AND "ue_hs_committee_case_contexts"."revoked_at" IS NULL)) AND ("ue_hs_committee_case_contexts"."status"<>'reviewed' OR ("ue_hs_committee_case_contexts"."reviewed_by" IS NOT NULL AND "ue_hs_committee_case_contexts"."reviewed_at" IS NOT NULL AND "ue_hs_committee_case_contexts"."revoked_by" IS NULL AND "ue_hs_committee_case_contexts"."revoked_at" IS NULL)) AND ("ue_hs_committee_case_contexts"."status"<>'revoked' OR ("ue_hs_committee_case_contexts"."revoked_by" IS NOT NULL AND "ue_hs_committee_case_contexts"."revoked_at" IS NOT NULL)) AND ("ue_hs_committee_case_contexts"."reviewed_by" IS NULL)=("ue_hs_committee_case_contexts"."reviewed_at" IS NULL))
);

--> statement-breakpoint
CREATE TABLE "ue_hs_intake_followups" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"organization_id" uuid NOT NULL,
	"incident_id" uuid NOT NULL,
	"incident_number" text NOT NULL,
	"authority_state" text DEFAULT 'authority_pending' NOT NULL,
	"owner_user_id" text,
	"claimed_at" timestamp with time zone,
	"acknowledged_by" text,
	"acknowledged_at" timestamp with time zone,
	"protocol_version" integer DEFAULT 1 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	CONSTRAINT "ue_hs_followup_pending" CHECK ("ue_hs_intake_followups"."authority_state"='authority_pending' AND "ue_hs_intake_followups"."protocol_version"=1 AND "ue_hs_intake_followups"."version">0),
	CONSTRAINT "ue_hs_followup_receipt" CHECK (length(btrim("ue_hs_intake_followups"."incident_number")) BETWEEN 1 AND 50 AND "ue_hs_intake_followups"."incident_number"=btrim("ue_hs_intake_followups"."incident_number")),
	CONSTRAINT "ue_hs_followup_clocks" CHECK (isfinite("ue_hs_intake_followups"."created_at") AND isfinite("ue_hs_intake_followups"."updated_at") AND ("ue_hs_intake_followups"."claimed_at" IS NULL OR isfinite("ue_hs_intake_followups"."claimed_at")) AND ("ue_hs_intake_followups"."acknowledged_at" IS NULL OR isfinite("ue_hs_intake_followups"."acknowledged_at"))),
	CONSTRAINT "ue_hs_followup_ownership" CHECK (("ue_hs_intake_followups"."owner_user_id" IS NULL)=("ue_hs_intake_followups"."claimed_at" IS NULL) AND ("ue_hs_intake_followups"."acknowledged_by" IS NULL)=("ue_hs_intake_followups"."acknowledged_at" IS NULL) AND ("ue_hs_intake_followups"."acknowledged_by" IS NULL OR ("ue_hs_intake_followups"."owner_user_id" IS NOT NULL AND "ue_hs_intake_followups"."acknowledged_by"="ue_hs_intake_followups"."owner_user_id")))
);

--> statement-breakpoint
ALTER TABLE "ue_hs_committee_case_contexts" ADD CONSTRAINT "ue_hs_context_organization_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ue_hs_committee_case_contexts" ADD CONSTRAINT "ue_hs_context_committee_fk" FOREIGN KEY ("committee_id") REFERENCES "public"."joint_hs_committees"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ue_hs_committee_case_contexts" ADD CONSTRAINT "ue_hs_context_claim_fk" FOREIGN KEY ("claim_id") REFERENCES "public"."claims"("claim_id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ue_hs_committee_case_contexts" ADD CONSTRAINT "ue_hs_context_grievance_fk" FOREIGN KEY ("grievance_id") REFERENCES "public"."grievances"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ue_hs_intake_followups" ADD CONSTRAINT "ue_hs_followup_organization_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "ue_hs_intake_followups" ADD CONSTRAINT "ue_hs_followup_incident_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."workplace_incidents"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "ue_hs_context_organization_idx" ON "ue_hs_committee_case_contexts" USING btree ("organization_id","status");
--> statement-breakpoint
CREATE UNIQUE INDEX "ue_hs_context_live_claim_uq" ON "ue_hs_committee_case_contexts" USING btree ("organization_id","committee_id","claim_id") WHERE "ue_hs_committee_case_contexts"."claim_id" IS NOT NULL AND "ue_hs_committee_case_contexts"."status"<>'revoked';
--> statement-breakpoint
CREATE UNIQUE INDEX "ue_hs_context_live_grievance_uq" ON "ue_hs_committee_case_contexts" USING btree ("organization_id","committee_id","grievance_id") WHERE "ue_hs_committee_case_contexts"."grievance_id" IS NOT NULL AND "ue_hs_committee_case_contexts"."status"<>'revoked';
--> statement-breakpoint
CREATE UNIQUE INDEX "ue_hs_followup_incident_uq" ON "ue_hs_intake_followups" USING btree ("incident_id");
--> statement-breakpoint
CREATE INDEX "ue_hs_followup_organization_idx" ON "ue_hs_intake_followups" USING btree ("organization_id","created_at");
ALTER TABLE public.ue_hs_committee_case_contexts OWNER TO ue_v2_owner;
ALTER TABLE public.ue_hs_intake_followups OWNER TO ue_v2_owner;
-- Dependent authority runs in scoped0084 after immutable0081 and final platform117.
