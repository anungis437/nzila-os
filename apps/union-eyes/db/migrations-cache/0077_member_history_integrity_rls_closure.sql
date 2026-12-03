-- Existing history is already tenant-isolated in both supported lineages. Preserve its policies;
-- the historical helper is intentionally absent from canonical V2, so do not call or recreate it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_class c JOIN pg_roles r ON r.oid=c.relowner
      WHERE c.oid='public.member_history_events'::regclass AND c.relrowsecurity AND c.relforcerowsecurity
        AND r.rolname NOT IN ('union_eyes_runtime','union_eyes_system')) THEN
    RAISE EXCEPTION 'Member history requires existing FORCE tenant RLS and separate table ownership';
  END IF;
END $$;
--> statement-breakpoint
REVOKE UPDATE, DELETE, TRUNCATE ON public.member_history_events FROM union_eyes_runtime, union_eyes_system;
