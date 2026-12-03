-- Rollback for 0098_import_person_identity: forward recovery only. Refuses while any crosswalk declaration, resolution or
-- quarantined record exists.
DO $$
BEGIN
  IF (to_regclass('public.ue_ingestion_person_crosswalk') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ue_ingestion_person_crosswalk))
     OR (to_regclass('public.ue_ingestion_person_resolutions') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ue_ingestion_person_resolutions))
     OR (to_regclass('public.ue_ingestion_quarantined_records') IS NOT NULL AND EXISTS (SELECT 1 FROM public.ue_ingestion_quarantined_records)) THEN
    RAISE EXCEPTION 'Rollback 0098 refused: person identity records exist.';
  END IF;
END $$;
DROP TABLE IF EXISTS public.ue_ingestion_quarantined_records;
DROP TABLE IF EXISTS public.ue_ingestion_person_resolutions;
DROP TABLE IF EXISTS public.ue_ingestion_person_crosswalk;
