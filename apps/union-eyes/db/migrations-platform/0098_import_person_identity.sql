-- PLATFORM_SQL 0098_import_person_identity
--
-- Governed identity for imported members and representatives (MIG-06) and the quarantine of records whose people cannot be
-- resolved. An import never links a person by name, e-mail or a raw assigned_to: only through a directory member the
-- organization's verified membership confirms, or through this crosswalk.
--
--   ue_ingestion_person_crosswalk        an administrator's declaration that a source system's person id is a given
--                                        directory user. Immutable. More than one declaration for the same source id is
--                                        allowed to exist and makes that id ambiguous: such a person is quarantined.
--   ue_ingestion_person_resolutions      per imported case: which directory user the import linked, in which role and how.
--   ue_ingestion_quarantined_records     per refused record: why its people could not be resolved. Nothing of the
--                                        record is written; the reason, never the source values, is kept.
--
-- Tenant-scoped (organization_id uuid NOT NULL). RLS is scoped (cache) 0071. Registered UNQUALIFIED.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_ingestion_person_crosswalk (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  source_system varchar(100) NOT NULL,
  external_person_id varchar(255) NOT NULL,
  user_id varchar(255) NOT NULL,
  declared_by text NOT NULL,
  declared_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ue_ingestion_person_crosswalk_external_check CHECK (length(btrim(external_person_id)) > 0),
  CONSTRAINT ue_ingestion_person_crosswalk_user_check CHECK (length(btrim(user_id)) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_ingestion_person_crosswalk_pair_idx
  ON public.ue_ingestion_person_crosswalk (organization_id, source_system, external_person_id, user_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_ingestion_person_resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  grievance_id uuid NOT NULL,
  external_case_id varchar(255) NOT NULL,
  person_role varchar(20) NOT NULL,
  user_id varchar(255) NOT NULL,
  method varchar(20) NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ue_ingestion_person_resolutions_role_check CHECK (person_role IN ('member', 'representative')),
  CONSTRAINT ue_ingestion_person_resolutions_method_check CHECK (method IN ('directory', 'crosswalk')),
  CONSTRAINT ue_ingestion_person_resolutions_batch_fk FOREIGN KEY (organization_id, batch_id)
    REFERENCES public.ue_ingestion_batch_manifests (organization_id, batch_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_ingestion_person_resolutions_case_role_idx
  ON public.ue_ingestion_person_resolutions (batch_id, external_case_id, person_role);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_ingestion_quarantined_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  record_index integer NOT NULL,
  external_case_id varchar(255) NOT NULL,
  person_role varchar(20) NOT NULL,
  reason_code varchar(40) NOT NULL,
  record_fingerprint varchar(64) NOT NULL,
  quarantined_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ue_ingestion_quarantined_records_role_check CHECK (person_role IN ('member', 'representative')),
  CONSTRAINT ue_ingestion_quarantined_records_reason_check CHECK (reason_code IN (
    'PERSON_UNRESOLVED', 'PERSON_AMBIGUOUS', 'PERSON_CONFLICT', 'NOT_A_REPRESENTATIVE', 'REPRESENTATIVE_UNGOVERNED')),
  CONSTRAINT ue_ingestion_quarantined_records_fingerprint_check CHECK (record_fingerprint ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ue_ingestion_quarantined_records_batch_fk FOREIGN KEY (organization_id, batch_id)
    REFERENCES public.ue_ingestion_batch_manifests (organization_id, batch_id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_ingestion_quarantined_records_record_idx
  ON public.ue_ingestion_quarantined_records (batch_id, record_index, person_role);
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_ingestion_person_crosswalk_immutable ON public.ue_ingestion_person_crosswalk;
--> statement-breakpoint
CREATE TRIGGER ue_ingestion_person_crosswalk_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_person_crosswalk
  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_ingestion_person_resolutions_immutable ON public.ue_ingestion_person_resolutions;
--> statement-breakpoint
CREATE TRIGGER ue_ingestion_person_resolutions_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_person_resolutions
  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_ingestion_quarantined_records_immutable ON public.ue_ingestion_quarantined_records;
--> statement-breakpoint
CREATE TRIGGER ue_ingestion_quarantined_records_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_quarantined_records
  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();
