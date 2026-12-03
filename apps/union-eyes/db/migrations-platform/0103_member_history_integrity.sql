-- PLATFORM_SQL 0103_member_history_integrity
-- Preserve prior UUID identity values without assuming their correspondence to a canonical account.
-- New history records require verified canonical identity and session-bound direct organization administration.
ALTER TABLE public.member_history_events ALTER COLUMN user_id TYPE text USING user_id::text;
--> statement-breakpoint
ALTER TABLE public.member_history_events
  ADD COLUMN identity_state text NOT NULL DEFAULT 'legacy_unresolved',
  ADD COLUMN operation_id uuid,
  ADD COLUMN supersedes_event_id uuid,
  ADD COLUMN correction_reason text;
--> statement-breakpoint
ALTER TABLE public.member_history_events ADD CONSTRAINT member_history_identity_state_check CHECK (identity_state IN ('legacy_unresolved', 'canonical'));
--> statement-breakpoint
ALTER TABLE public.member_history_events ADD CONSTRAINT member_history_canonical_record_check CHECK (identity_state <> 'canonical' OR (operation_id IS NOT NULL AND actor_id IS NOT NULL AND btrim(actor_id) <> '' AND created_by IS NOT NULL AND created_by = actor_id AND btrim(user_id) <> '' AND is_public = false AND is_public IS NOT NULL AND visible_to_member IS NOT NULL));
--> statement-breakpoint
ALTER TABLE public.member_history_events ADD CONSTRAINT member_history_correction_check CHECK (supersedes_event_id IS NULL OR (identity_state = 'canonical' AND correction_reason IS NOT NULL AND btrim(correction_reason) <> '' AND supersedes_event_id <> id));
--> statement-breakpoint
ALTER TABLE public.member_history_events ADD CONSTRAINT member_history_legacy_unresolved_check CHECK (identity_state <> 'legacy_unresolved' OR (operation_id IS NULL AND supersedes_event_id IS NULL AND correction_reason IS NULL));
--> statement-breakpoint
CREATE UNIQUE INDEX member_history_operation_idx ON public.member_history_events(organization_id, operation_id) WHERE operation_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX member_history_successor_idx ON public.member_history_events(supersedes_event_id) WHERE supersedes_event_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX member_history_order_idx ON public.member_history_events(organization_id, user_id, event_date, id);
--> statement-breakpoint
CREATE FUNCTION public.ue_member_history_integrity_guard() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $history$
DECLARE actor text; actor_rows integer; target_rows integer; prior public.member_history_events%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'MEMBER_HISTORY_APPEND_ONLY: append an audited correction instead' USING ERRCODE='23514';
  END IF;
  IF NEW.identity_state <> 'canonical' THEN
    RAISE EXCEPTION 'MEMBER_HISTORY_LEGACY_IDENTITY_UNRESOLVED' USING ERRCODE='23514';
  END IF;
  actor := nullif(current_setting('app.current_user_id', true), '');
  IF actor IS NULL OR NEW.actor_id IS DISTINCT FROM actor OR NEW.created_by IS DISTINCT FROM actor
    OR NEW.organization_id::text IS DISTINCT FROM nullif(current_setting('app.current_org_id', true), '') THEN
    RAISE EXCEPTION 'MEMBER_HISTORY_SESSION_BINDING_REQUIRED' USING ERRCODE='42501';
  END IF;
  -- This existing auth-owned reader requires a live canonical session in this exact organization.
  IF to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NULL THEN
    RAISE EXCEPTION 'MEMBER_HISTORY_CANONICAL_IDENTITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  SELECT count(*) INTO actor_rows FROM user_management.ue_authority_membership_rows(NEW.organization_id, ARRAY[actor]) m
    WHERE m.user_id=actor AND m.organization_id=NEW.organization_id AND m.role='admin'
      AND m.member_active AND m.user_active AND m.lifecycle_state='active';
  SELECT count(*) INTO target_rows FROM user_management.ue_authority_membership_rows(NEW.organization_id, ARRAY[NEW.user_id]) m
    WHERE m.user_id=NEW.user_id AND m.organization_id=NEW.organization_id;
  IF actor_rows <> 1 OR target_rows <> 1 THEN
    RAISE EXCEPTION 'MEMBER_HISTORY_CANONICAL_RECORDS_AUTHORITY_REQUIRED' USING ERRCODE='42501';
  END IF;
  IF NEW.created_at IS DISTINCT FROM transaction_timestamp() OR NEW.event_date > transaction_timestamp() THEN
    RAISE EXCEPTION 'MEMBER_HISTORY_SERVER_TIMESTAMP_REQUIRED' USING ERRCODE='23514';
  END IF;
  IF NEW.supersedes_event_id IS NOT NULL THEN
    PERFORM pg_advisory_xact_lock(hashtextextended('ue-member-history:' || NEW.organization_id::text || ':' || NEW.user_id, 0));
    SELECT * INTO prior FROM public.member_history_events WHERE id=NEW.supersedes_event_id
      AND organization_id=NEW.organization_id AND user_id=NEW.user_id AND identity_state='canonical';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'MEMBER_HISTORY_CORRECTION_TARGET_NOT_FOUND' USING ERRCODE='23514';
    END IF;
    IF EXISTS (SELECT FROM public.member_history_events WHERE supersedes_event_id=prior.id) THEN
      RAISE EXCEPTION 'MEMBER_HISTORY_CORRECTION_STALE' USING ERRCODE='23514';
    END IF;
    IF NEW.event_type IS DISTINCT FROM prior.event_type OR NEW.event_category IS DISTINCT FROM prior.event_category
      OR NEW.event_date IS DISTINCT FROM prior.event_date OR NEW.event_data IS DISTINCT FROM prior.event_data
      OR NEW.metadata IS DISTINCT FROM prior.metadata OR NEW.actor_name IS NOT NULL THEN
      RAISE EXCEPTION 'MEMBER_HISTORY_CORRECTION_SCOPE: only description, title and member visibility may change' USING ERRCODE='23514';
    END IF;
  ELSIF NEW.event_type <> 'membership_observation' OR NEW.event_category <> 'membership'
    OR NEW.event_data IS NOT NULL OR NEW.metadata IS NOT NULL OR NEW.actor_name IS NOT NULL THEN
    RAISE EXCEPTION 'MEMBER_HISTORY_OBSERVATION_ONLY: notes never establish membership or case authority' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $history$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION public.ue_member_history_integrity_guard() FROM PUBLIC, union_eyes_runtime, union_eyes_system;
--> statement-breakpoint
CREATE TRIGGER member_history_integrity BEFORE INSERT OR UPDATE OR DELETE ON public.member_history_events
  FOR EACH ROW EXECUTE FUNCTION public.ue_member_history_integrity_guard();
