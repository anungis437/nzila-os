-- PLATFORM_SQL 0093_governance_instrument_versions
--
-- Append-only versions of an organization's governance instruments: the representation protocol, policies and
-- authorized interpretations (lane D, GOV-03 / GOV-17). Saving appends a version; it never overwrites one. A version
-- is approved once, by someone other than its author, and only while no newer version of the same instrument is
-- already approved, so the current approved version is always the highest approved version and every earlier
-- version (with the decisions made under it) is kept. Rows are never deleted.
--
-- Tenant-scoped (organization_id uuid NOT NULL). RLS is scoped (cache) 0066. No DML grants here.
--> statement-breakpoint
DO $ue_instrument_prereq$
BEGIN
  IF to_regclass('public.organizations') IS NULL THEN
    RAISE EXCEPTION 'platform governance_instrument_versions fail-closed: public.organizations must exist.';
  END IF;
END $ue_instrument_prereq$;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_governance_instrument_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id),
  instrument_kind text NOT NULL CHECK (instrument_kind IN ('representation_protocol', 'policy', 'interpretation')),
  instrument_key text NOT NULL CHECK (instrument_key ~ '^[a-z0-9][a-z0-9_.-]{0,99}$'),
  version integer NOT NULL CHECK (version > 0),
  content jsonb NOT NULL,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  source_instrument text CHECK (source_instrument IS NULL OR length(btrim(source_instrument)) > 0),
  authored_by text NOT NULL CHECK (length(btrim(authored_by)) > 0),
  authored_at timestamptz NOT NULL DEFAULT now(),
  approval_request_id uuid,
  approved_by text,
  approved_at timestamptz,
  CONSTRAINT ue_governance_instrument_versions_approval_ck CHECK ((approved_by IS NULL) = (approved_at IS NULL)),
  CONSTRAINT ue_governance_instrument_versions_independent_ck CHECK (approved_by IS NULL OR approved_by <> authored_by),
  CONSTRAINT ue_governance_instrument_versions_version_uq UNIQUE (organization_id, instrument_kind, instrument_key, version)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_ue_governance_instrument_versions_approved
  ON public.ue_governance_instrument_versions (organization_id, instrument_kind, instrument_key, version DESC) WHERE approved_at IS NOT NULL;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ue_governance_instrument_version_insert() RETURNS trigger LANGUAGE plpgsql AS $ue_fn$
DECLARE
  latest integer;
BEGIN
  IF NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'INSTRUMENT_VERSION_APPROVED_ON_INSERT: a version is approved only after it is recorded' USING ERRCODE = 'check_violation';
  END IF;
  SELECT max(v.version) INTO latest FROM public.ue_governance_instrument_versions v
   WHERE v.organization_id = NEW.organization_id AND v.instrument_kind = NEW.instrument_kind AND v.instrument_key = NEW.instrument_key;
  IF NEW.version <> coalesce(latest, 0) + 1 THEN
    RAISE EXCEPTION 'INSTRUMENT_VERSION_NOT_NEXT: version % does not follow %', NEW.version, coalesce(latest, 0) USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $ue_fn$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION public.ue_governance_instrument_version_approve_once() RETURNS trigger LANGUAGE plpgsql AS $ue_fn$
DECLARE
  approval text[] := ARRAY['approved_by', 'approved_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'INSTRUMENT_VERSION_APPEND_ONLY: versions are never deleted' USING ERRCODE = 'check_violation';
  END IF;
  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;
  IF OLD.approved_at IS NOT NULL THEN
    RAISE EXCEPTION 'INSTRUMENT_VERSION_ALREADY_APPROVED: an approved version is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF (to_jsonb(OLD) - approval) IS DISTINCT FROM (to_jsonb(NEW) - approval) OR NEW.approved_at IS NULL THEN
    RAISE EXCEPTION 'INSTRUMENT_VERSION_APPEND_ONLY: only an approval may be recorded on a version' USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.ue_governance_instrument_versions v
     WHERE v.organization_id = NEW.organization_id AND v.instrument_kind = NEW.instrument_kind AND v.instrument_key = NEW.instrument_key
       AND v.version > NEW.version AND v.approved_at IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'INSTRUMENT_VERSION_STALE: a newer version of this instrument is already approved' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $ue_fn$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_governance_instrument_versions_insert ON public.ue_governance_instrument_versions;
--> statement-breakpoint
CREATE TRIGGER ue_governance_instrument_versions_insert BEFORE INSERT ON public.ue_governance_instrument_versions
  FOR EACH ROW EXECUTE FUNCTION public.ue_governance_instrument_version_insert();
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_governance_instrument_versions_approve_once ON public.ue_governance_instrument_versions;
--> statement-breakpoint
CREATE TRIGGER ue_governance_instrument_versions_approve_once BEFORE UPDATE OR DELETE ON public.ue_governance_instrument_versions
  FOR EACH ROW EXECUTE FUNCTION public.ue_governance_instrument_version_approve_once();
