-- Rollback for 0092_inbound_signed_delivery: forward recovery only. Refuses while any delivery or quarantine decision exists.
DO $$
BEGIN
  IF (to_regclass('public.ue_integration_inbound_deliveries') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ue_integration_inbound_deliveries))
     OR (to_regclass('public.ue_integration_quarantine_resolutions') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ue_integration_quarantine_resolutions)) THEN
    RAISE EXCEPTION 'Rollback 0092 refused: inbound deliveries or quarantine decisions exist.';
  END IF;
END $$;
DROP TABLE IF EXISTS public.ue_integration_quarantine_resolutions;
DROP TABLE IF EXISTS public.ue_integration_inbound_deliveries;
DROP TABLE IF EXISTS public.ue_integration_mapping_adoptions;
DROP TABLE IF EXISTS public.ue_integration_source_credentials;
DROP FUNCTION IF EXISTS public.ue_integration_delivery_guard();
DROP FUNCTION IF EXISTS public.ue_integration_credential_guard();
DROP FUNCTION IF EXISTS public.ue_integration_quarantine_resolution_insert_guard();
DROP FUNCTION IF EXISTS public.ue_integration_decision_guard();
