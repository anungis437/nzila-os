-- Rollback for 0073_support_access_grants_rls_closure: disables RLS on ue_support_access_grants and drops its policies.
-- Forward recovery only; confirm nothing relies on tenant isolation for this table before rolling back.
DO $$
BEGIN
  IF to_regclass('public.ue_support_access_grants') IS NOT NULL THEN
    ALTER TABLE public.ue_support_access_grants DISABLE ROW LEVEL SECURITY;
    DROP POLICY IF EXISTS ue_org_isolation_select ON public.ue_support_access_grants;
    DROP POLICY IF EXISTS ue_org_isolation_insert ON public.ue_support_access_grants;
    DROP POLICY IF EXISTS ue_org_isolation_update ON public.ue_support_access_grants;
    DROP POLICY IF EXISTS ue_org_isolation_delete ON public.ue_support_access_grants;
    DROP POLICY IF EXISTS ue_system_full_access ON public.ue_support_access_grants;
  END IF;
END $$;
