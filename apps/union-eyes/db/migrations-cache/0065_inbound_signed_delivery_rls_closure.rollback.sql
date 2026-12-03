-- Rollback for 0065_inbound_signed_delivery_rls_closure: disables RLS on the signed-delivery integration relations and drops their policies.
-- Forward recovery only; confirm nothing relies on tenant isolation for these tables before rolling back.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['ue_integration_source_credentials','ue_integration_mapping_adoptions','ue_integration_inbound_deliveries','ue_integration_quarantine_resolutions'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I DISABLE ROW LEVEL SECURITY', t);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_select ON public.%I', t);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_insert ON public.%I', t);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_update ON public.%I', t);
      EXECUTE format('DROP POLICY IF EXISTS ue_org_isolation_delete ON public.%I', t);
      EXECUTE format('DROP POLICY IF EXISTS ue_system_full_access ON public.%I', t);
    END IF;
  END LOOP;
END $$;
