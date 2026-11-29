-- 0073_support_access_grants_rls_closure
--
-- Forward RLS for ue_support_access_grants (platform 0100). A direct-org tenant table (organization_id uuid NOT NULL):
-- reuses ue_create_direct_org_rls_policy from 0010, which enables and FORCES row level security and creates the
-- union_eyes_runtime policies. This migration does not grant DML. Exact privileges come from the storage-authority
-- manifest at grant activation.

DO $$
BEGIN
  IF to_regclass('public.ue_support_access_grants') IS NULL THEN
    RAISE EXCEPTION 'RLS 0073 fail-closed: public.ue_support_access_grants does not exist.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'ue_support_access_grants' AND column_name = 'organization_id'
      AND udt_name = 'uuid' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'RLS 0073 fail-closed: public.ue_support_access_grants organization_id is not uuid NOT NULL.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner
    WHERE c.oid = 'public.ue_support_access_grants'::regclass AND r.rolname IN ('union_eyes_runtime', 'union_eyes_system')
  ) THEN
    RAISE EXCEPTION 'RLS 0073 fail-closed: public.ue_support_access_grants is owned by a runtime role.';
  END IF;
END $$;
--> statement-breakpoint
SELECT ue_create_direct_org_rls_policy('ue_support_access_grants');
