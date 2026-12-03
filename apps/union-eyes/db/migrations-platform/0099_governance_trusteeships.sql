-- PLATFORM_SQL 0099_governance_trusteeships
--
-- Temporary authority over an organization (trusteeship), lane D (GOV-16, GOV-20, PSAC-05). A trusteeship is proposed,
-- approved through the authority kernel (governance:approve on an approval request bound to it), activated within its
-- effective period, and ended only by a second kernel-approved decision that names, for EVERY officer mandate it
-- suspended, whether that mandate is restored or revoked. Nothing is restored or ended silently: the database refuses
-- an ending whose restored and revoked sets do not exactly partition the suspended set.
--
-- One pending or active trusteeship per organization. Rows are never deleted; core terms are immutable.
-- Tenant-scoped (organization_id uuid NOT NULL). RLS is scoped (cache) 0072. No DML grants here.
--> statement-breakpoint
DO $ue_trusteeship_prereq$
BEGIN
  IF to_regclass('public.organizations') IS NULL THEN
    RAISE EXCEPTION 'platform governance_trusteeships fail-closed: public.organizations must exist.';
  END IF;
END $ue_trusteeship_prereq$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_governance_trusteeships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  trustee_user_id text NOT NULL CHECK (length(btrim(trustee_user_id)) > 0),
  scope jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  source_instrument text NOT NULL CHECK (length(btrim(source_instrument)) > 0),
  reason text NOT NULL CHECK (length(btrim(reason)) > 0),
  effective_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  suspended_mandate_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  proposed_by text NOT NULL CHECK (length(btrim(proposed_by)) > 0),
  proposed_at timestamptz NOT NULL DEFAULT now(),
  approval_request_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'ended')),
  activated_at timestamptz,
  activated_by text,
  end_approval_request_id uuid,
  ended_at timestamptz,
  ended_by text,
  end_reason text,
  restored_mandate_ids uuid[],
  revoked_mandate_ids uuid[],
  CONSTRAINT ue_governance_trusteeships_term_ck CHECK (expires_at > effective_at),
  CONSTRAINT ue_governance_trusteeships_trustee_ck CHECK (trustee_user_id <> proposed_by),
  CONSTRAINT ue_governance_trusteeships_state_ck CHECK (
    (status = 'pending' AND activated_at IS NULL AND ended_at IS NULL)
    OR (status = 'active' AND activated_at IS NOT NULL AND activated_by IS NOT NULL AND ended_at IS NULL)
    OR (status = 'ended' AND activated_at IS NOT NULL AND ended_at IS NOT NULL AND ended_by IS NOT NULL
        AND end_approval_request_id IS NOT NULL AND length(btrim(coalesce(end_reason, ''))) > 0
        AND restored_mandate_ids IS NOT NULL AND revoked_mandate_ids IS NOT NULL
        AND NOT (restored_mandate_ids && revoked_mandate_ids)
        AND (restored_mandate_ids || revoked_mandate_ids) @> suspended_mandate_ids
        AND suspended_mandate_ids @> (restored_mandate_ids || revoked_mandate_ids))
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ux_ue_governance_trusteeships_live
  ON public.ue_governance_trusteeships (organization_id) WHERE status IN ('pending', 'active');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ue_governance_trusteeship_transition() RETURNS trigger LANGUAGE plpgsql AS $ue_fn$
DECLARE
  activation text[] := ARRAY['status', 'activated_at', 'activated_by'];
  ending text[] := ARRAY['status', 'end_approval_request_id', 'ended_at', 'ended_by', 'end_reason', 'restored_mandate_ids', 'revoked_mandate_ids'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'TRUSTEESHIP_APPEND_ONLY: a trusteeship is never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;
  IF OLD.status = 'pending' AND NEW.status = 'active' AND (to_jsonb(OLD) - activation) = (to_jsonb(NEW) - activation) THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'ended' AND (to_jsonb(OLD) - ending) = (to_jsonb(NEW) - ending) THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'TRUSTEESHIP_TRANSITION_REFUSED: % -> % may change only its own transition fields', OLD.status, NEW.status USING ERRCODE = 'check_violation';
END $ue_fn$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_governance_trusteeships_transition ON public.ue_governance_trusteeships;
--> statement-breakpoint
CREATE TRIGGER ue_governance_trusteeships_transition BEFORE UPDATE OR DELETE ON public.ue_governance_trusteeships
  FOR EACH ROW EXECUTE FUNCTION public.ue_governance_trusteeship_transition();
