-- Rollback for 0066_governance_instrument_versions_rls_closure: disables RLS on ue_governance_instrument_versions and drops their policies.
-- Forward recovery only; confirm nothing relies on tenant isolation for these tables before rolling back.
DO $$
DECLARE
  rel text;
BEGIN
  FOREACH rel IN ARRAY ARRAY['ue_governance_instrument_versions'] LOOP
    IF to_regclass(format('public.%I', rel)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', rel);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_select ON public.%I', rel);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_insert ON public.%I', rel);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_update ON public.%I', rel);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_delete ON public.%I', rel);
      EXECUTE format('DROP POLICY IF EXISTS ue_system_full_access ON public.%I', rel);
    END IF;
  END LOOP;
END $$;
