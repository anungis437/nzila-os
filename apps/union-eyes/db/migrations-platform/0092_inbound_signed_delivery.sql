-- PLATFORM_SQL 0092_inbound_signed_delivery
--
-- Signed machine delivery, mapping adoption and quarantine resolution for durable inbound integration (platform 0090).
--
--   ue_integration_source_credentials       a source's signing credential: a public key id and a managed secret reference
--                                           (env://UE_INTEGRATION_<NAME>, never the secret). The key id binds a signed
--                                           request to exactly one organization and source. Revocation is terminal.
--   ue_integration_mapping_adoptions        which published mapping versions an administrator adopted. Execution uses the
--                                           newest adopted version; a published but unadopted version is never run.
--   ue_integration_inbound_deliveries       the verified-delivery inbox. The signed route records a delivery only after
--                                           its signature, source and adopted mapping are checked; an authorized operator
--                                           executes it through the durable executor, which marks it executed with its
--                                           receipt. One delivery per (organization, source, idempotency key).
--   ue_integration_quarantine_resolutions   a reviewer's decision on a quarantined receipt: approve (link the external id
--                                           to the existing case, with a reason) or reject. One decision per receipt.
--
-- Every relation carries organization_id uuid NOT NULL. RLS is scoped (cache) 0065. Registered UNQUALIFIED.
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_integration_source_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  source_id uuid NOT NULL,
  key_id varchar(100) NOT NULL,
  secret_ref varchar(300) NOT NULL,
  status varchar(20) NOT NULL DEFAULT 'active',
  created_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_by text,
  revoked_at timestamptz,
  CONSTRAINT ue_integration_source_credentials_status_check CHECK (status IN ('active', 'revoked')),
  CONSTRAINT ue_integration_source_credentials_key_check CHECK (key_id ~ '^[A-Za-z0-9._-]{8,100}$'),
  CONSTRAINT ue_integration_source_credentials_ref_check CHECK (secret_ref ~ '^env://UE_INTEGRATION_[A-Z0-9_]{3,200}$'),
  CONSTRAINT ue_integration_source_credentials_revocation_check CHECK (
    (status = 'active' AND revoked_at IS NULL AND revoked_by IS NULL)
    OR (status = 'revoked' AND revoked_at IS NOT NULL AND revoked_by IS NOT NULL)),
  CONSTRAINT ue_integration_source_credentials_source_fk FOREIGN KEY (organization_id, source_id)
    REFERENCES public.ue_integration_sources (organization_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_integration_source_credentials_key_idx
  ON public.ue_integration_source_credentials (key_id);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_integration_source_credentials_org_id_idx
  ON public.ue_integration_source_credentials (organization_id, id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_integration_mapping_adoptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  source_id uuid NOT NULL,
  version integer NOT NULL,
  adopted_by text NOT NULL,
  adopted_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ue_integration_mapping_adoptions_version_fk FOREIGN KEY (organization_id, source_id, version)
    REFERENCES public.ue_integration_mapping_versions (organization_id, source_id, version)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_integration_mapping_adoptions_version_idx
  ON public.ue_integration_mapping_adoptions (organization_id, source_id, version);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_integration_inbound_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  source_id uuid NOT NULL,
  credential_id uuid NOT NULL,
  idempotency_key varchar(255) NOT NULL,
  source_schema_version varchar(50) NOT NULL,
  payload jsonb NOT NULL,
  payload_digest varchar(64) NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  status varchar(20) NOT NULL DEFAULT 'pending',
  receipt_id uuid,
  executed_by text,
  executed_at timestamptz,
  CONSTRAINT ue_integration_inbound_deliveries_status_check CHECK (status IN ('pending', 'executed')),
  CONSTRAINT ue_integration_inbound_deliveries_digest_check CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
  CONSTRAINT ue_integration_inbound_deliveries_key_check CHECK (length(btrim(idempotency_key)) > 0),
  CONSTRAINT ue_integration_inbound_deliveries_executed_check CHECK (
    (status = 'pending' AND receipt_id IS NULL AND executed_by IS NULL AND executed_at IS NULL)
    OR (status = 'executed' AND receipt_id IS NOT NULL AND executed_by IS NOT NULL AND executed_at IS NOT NULL)),
  CONSTRAINT ue_integration_inbound_deliveries_source_fk FOREIGN KEY (organization_id, source_id)
    REFERENCES public.ue_integration_sources (organization_id, id),
  CONSTRAINT ue_integration_inbound_deliveries_credential_fk FOREIGN KEY (credential_id)
    REFERENCES public.ue_integration_source_credentials (id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_integration_inbound_deliveries_key_idx
  ON public.ue_integration_inbound_deliveries (organization_id, source_id, idempotency_key);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS ue_integration_inbound_deliveries_pending_idx
  ON public.ue_integration_inbound_deliveries (organization_id, status, received_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS public.ue_integration_quarantine_resolutions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  receipt_id uuid NOT NULL,
  decision varchar(20) NOT NULL,
  reason varchar(1000) NOT NULL,
  target_case_id uuid,
  identity_link_id uuid,
  resolved_by text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ue_integration_quarantine_resolutions_decision_check CHECK (decision IN ('approved', 'rejected')),
  CONSTRAINT ue_integration_quarantine_resolutions_reason_check CHECK (length(btrim(reason)) > 0),
  CONSTRAINT ue_integration_quarantine_resolutions_link_check CHECK (
    (decision = 'approved' AND target_case_id IS NOT NULL AND identity_link_id IS NOT NULL)
    OR (decision = 'rejected' AND target_case_id IS NULL AND identity_link_id IS NULL)),
  CONSTRAINT ue_integration_quarantine_resolutions_receipt_fk FOREIGN KEY (organization_id, receipt_id)
    REFERENCES public.ue_integration_inbound_receipts (organization_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS ue_integration_quarantine_resolutions_receipt_idx
  ON public.ue_integration_quarantine_resolutions (receipt_id);
--> statement-breakpoint
-- Adoptions and resolutions are records of a decision: never changed, never deleted (a no-op statement is not a change).
CREATE OR REPLACE FUNCTION public.ue_integration_decision_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;
  RAISE EXCEPTION 'UE_INTEGRATION_DECISION_IMMUTABLE:%', TG_TABLE_NAME USING ERRCODE = '42501';
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_integration_mapping_adoptions_immutable ON public.ue_integration_mapping_adoptions;
--> statement-breakpoint
CREATE TRIGGER ue_integration_mapping_adoptions_immutable BEFORE UPDATE OR DELETE ON public.ue_integration_mapping_adoptions
  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_decision_guard();
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_integration_quarantine_resolutions_immutable ON public.ue_integration_quarantine_resolutions;
--> statement-breakpoint
CREATE TRIGGER ue_integration_quarantine_resolutions_immutable BEFORE UPDATE OR DELETE ON public.ue_integration_quarantine_resolutions
  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_decision_guard();
--> statement-breakpoint
-- A resolution names a quarantined receipt of its own organization; an approval names a case of that organization.
CREATE OR REPLACE FUNCTION public.ue_integration_quarantine_resolution_insert_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.ue_integration_inbound_receipts r
    WHERE r.id = NEW.receipt_id AND r.organization_id = NEW.organization_id AND r.status = 'quarantined'
  ) THEN
    RAISE EXCEPTION 'UE_INTEGRATION_RECEIPT_NOT_QUARANTINED' USING ERRCODE = '42501';
  END IF;
  IF NEW.target_case_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.grievances g WHERE g.id = NEW.target_case_id AND g.organization_id = NEW.organization_id
  ) THEN
    RAISE EXCEPTION 'UE_INTEGRATION_RESOLUTION_TARGET_MISSING' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_integration_quarantine_resolution_insert_guard ON public.ue_integration_quarantine_resolutions;
--> statement-breakpoint
CREATE TRIGGER ue_integration_quarantine_resolution_insert_guard BEFORE INSERT ON public.ue_integration_quarantine_resolutions
  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_quarantine_resolution_insert_guard();
--> statement-breakpoint
-- A credential's binding never moves and revocation is terminal; credentials are never deleted.
CREATE OR REPLACE FUNCTION public.ue_integration_credential_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'UE_INTEGRATION_CREDENTIAL_RETAINED' USING ERRCODE = '42501';
  END IF;
  IF (to_jsonb(NEW) - ARRAY['status','revoked_by','revoked_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','revoked_by','revoked_at'])
     OR OLD.status = 'revoked' THEN
    RAISE EXCEPTION 'UE_INTEGRATION_CREDENTIAL_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_integration_credential_guard ON public.ue_integration_source_credentials;
--> statement-breakpoint
CREATE TRIGGER ue_integration_credential_guard BEFORE UPDATE OR DELETE ON public.ue_integration_source_credentials
  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_credential_guard();
--> statement-breakpoint
-- An inbox delivery's content never changes; it moves once from pending to executed, naming its receipt. Never deleted.
CREATE OR REPLACE FUNCTION public.ue_integration_delivery_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_RETAINED' USING ERRCODE = '42501';
  END IF;
  IF OLD.status <> 'pending' OR NEW.status <> 'executed'
     OR (to_jsonb(NEW) - ARRAY['status','receipt_id','executed_by','executed_at'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','receipt_id','executed_by','executed_at']) THEN
    RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS ue_integration_delivery_guard ON public.ue_integration_inbound_deliveries;
--> statement-breakpoint
CREATE TRIGGER ue_integration_delivery_guard BEFORE UPDATE OR DELETE ON public.ue_integration_inbound_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_delivery_guard();
