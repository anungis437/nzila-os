-- Rollback of PLATFORM_SQL 0093_governance_instrument_versions. Refuses when any version is recorded.
DO $ue_rollback$
BEGIN
  IF to_regclass('public.ue_governance_instrument_versions') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.ue_governance_instrument_versions) THEN
    RAISE EXCEPTION 'rollback 0093 refused: governance instrument versions are recorded';
  END IF;
END $ue_rollback$;
DROP TABLE IF EXISTS public.ue_governance_instrument_versions;
DROP FUNCTION IF EXISTS public.ue_governance_instrument_version_insert();
DROP FUNCTION IF EXISTS public.ue_governance_instrument_version_approve_once();
