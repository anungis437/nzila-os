-- Forward tenant-isolation repair for integration and historical-import storage.
-- Cache 0063 and 0064 passed space-delimited table lists to a single-table helper.
-- Keep those registered SQL bytes immutable and protect each relation explicitly.
-- No DML privileges are granted. Storage authority remains the grant owner.
DO $integration_provenance_rls$
DECLARE
  target text;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'ue_integration_sources', 'ue_integration_mapping_versions',
    'ue_integration_inbound_receipts', 'ue_integration_identity_links',
    'ue_integration_outbox', 'ue_ingestion_source_manifests',
    'ue_ingestion_batch_manifests', 'ue_ingestion_record_provenance',
    'ue_imported_document_evidence'
  ] LOOP
    IF to_regclass(format('public.%I', target)) IS NULL THEN
      RAISE EXCEPTION 'RLS 0076 refused: public.% is absent', target;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = target
        AND column_name = 'organization_id' AND udt_name = 'uuid' AND is_nullable = 'NO'
    ) THEN
      RAISE EXCEPTION 'RLS 0076 refused: public.% organization_id must be uuid NOT NULL', target;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_class relation JOIN pg_roles owner ON owner.oid = relation.relowner
      WHERE relation.oid = format('public.%I', target)::regclass
        AND owner.rolname IN ('union_eyes_runtime', 'union_eyes_system')
    ) THEN
      RAISE EXCEPTION 'RLS 0076 refused: public.% is owned by a runtime role', target;
    END IF;
    PERFORM public.ue_create_direct_org_rls_policy(target);
  END LOOP;
END
$integration_provenance_rls$;
