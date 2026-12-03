-- 0066_governance_instrument_versions_rls_closure
--
-- Forward RLS for ue_governance_instrument_versions (platform 0093). Direct-org tenant table: reuses
-- ue_create_direct_org_rls_policy from 0010, which enables and FORCES row level security and creates the
-- union_eyes_runtime policies. This migration does not grant DML. Exact privileges come from the storage-authority
-- manifest at grant activation.

DO $$
BEGIN
  IF to_regclass('public.ue_governance_instrument_versions') IS NULL THEN
    RAISE EXCEPTION 'RLS 0066 fail-closed: public.ue_governance_instrument_versions does not exist.';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'ue_governance_instrument_versions'
      AND column_name = 'organization_id'
      AND udt_name = 'uuid'
      AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'RLS 0066 fail-closed: public.ue_governance_instrument_versions organization_id is not uuid NOT NULL.';
  END IF;
  IF EXISTS (
    SELECT 1
    FROM pg_class c
    JOIN pg_roles r ON r.oid = c.relowner
    WHERE c.oid = 'public.ue_governance_instrument_versions'::regclass
      AND r.rolname IN ('union_eyes_runtime', 'union_eyes_system')
  ) THEN
    RAISE EXCEPTION 'RLS 0066 fail-closed: public.ue_governance_instrument_versions is owned by a runtime role.';
  END IF;
END $$;
--> statement-breakpoint
SELECT ue_create_direct_org_rls_policy('ue_governance_instrument_versions');
