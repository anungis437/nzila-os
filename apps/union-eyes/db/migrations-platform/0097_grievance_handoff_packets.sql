-- Platform migration grievance_handoff_packets
--
-- Final-level handoff packets (lib/representation-workflows/handoff-packet.ts). A packet is the grievance's case record,
-- timeline, deadlines with their computation evidence, representation records and the documents the named recipient is
-- authorized to receive, assembled once for that recipient. Its manifest lists every section and document with a SHA-256
-- digest, and every document withheld from the recipient with the class and the reason, never its title or content.
-- Packets are append-only: a later assembly is a new packet. Direct organization_id uuid NOT NULL; RLS is applied by scoped
-- (cache) 0070 with ue_create_direct_org_rls_policy. No DML grants: privileges come from the storage-authority manifest.
DO $ue_handoff_packets_prereq$
BEGIN
  IF to_regclass('public.grievances') IS NULL OR to_regclass('public.grievance_representation_records') IS NULL THEN
    RAISE EXCEPTION 'platform grievance_handoff_packets fail-closed: public.grievances and public.grievance_representation_records (platform 0091) must exist.';
  END IF;
END $ue_handoff_packets_prereq$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.grievance_handoff_packets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  grievance_id uuid NOT NULL REFERENCES public.grievances(id),
  handoff_record_id uuid REFERENCES public.grievance_representation_records(id),
  recipient_user_id text NOT NULL CHECK (length(btrim(recipient_user_id)) > 0),
  assembled_by text NOT NULL,
  assembled_at timestamptz NOT NULL DEFAULT now(),
  manifest jsonb NOT NULL,
  content jsonb NOT NULL,
  packet_sha256 text NOT NULL CHECK (packet_sha256 ~ '^[0-9a-f]{64}$'),
  included_documents integer NOT NULL CHECK (included_documents >= 0),
  withheld_documents integer NOT NULL CHECK (withheld_documents >= 0),
  CONSTRAINT grievance_handoff_packets_recipient_not_assembler_ck CHECK (recipient_user_id <> assembled_by)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_grievance_handoff_packets_grievance ON public.grievance_handoff_packets (grievance_id, assembled_at);
--> statement-breakpoint
-- Same organization as the grievance; a named handoff record is a final-level handoff of the same grievance.
CREATE OR REPLACE FUNCTION public.grievance_handoff_packet_guard() RETURNS trigger LANGUAGE plpgsql AS $ue_fn$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN
    RAISE EXCEPTION 'grievance_handoff_packets: grievance % is not in organization %', NEW.grievance_id, NEW.organization_id USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.handoff_record_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.grievance_representation_records r
     WHERE r.id = NEW.handoff_record_id AND r.grievance_id = NEW.grievance_id AND r.organization_id = NEW.organization_id
       AND r.record_kind = 'final_level_handoff'
  ) THEN
    RAISE EXCEPTION 'grievance_handoff_packets: the handoff record is not a final-level handoff of this grievance' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $ue_fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.grievance_handoff_packet_append_only() RETURNS trigger LANGUAGE plpgsql AS $ue_fn$
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'grievance_handoff_packets: rows are append-only' USING ERRCODE = 'check_violation';
END $ue_fn$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS grievance_handoff_packets_guard ON public.grievance_handoff_packets;
--> statement-breakpoint
CREATE TRIGGER grievance_handoff_packets_guard BEFORE INSERT ON public.grievance_handoff_packets
  FOR EACH ROW EXECUTE FUNCTION public.grievance_handoff_packet_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS grievance_handoff_packets_append_only ON public.grievance_handoff_packets;
--> statement-breakpoint
CREATE TRIGGER grievance_handoff_packets_append_only BEFORE UPDATE OR DELETE ON public.grievance_handoff_packets
  FOR EACH ROW EXECUTE FUNCTION public.grievance_handoff_packet_append_only();
