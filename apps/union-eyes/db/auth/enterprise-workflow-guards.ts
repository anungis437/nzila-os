/** Current source-owned enterprise workflow guards. Registered migration references bind provenance only;
 * installation uses the existing physical-guard compiler and never replays historical SQL. */
import { CASE_DECISION_GUARDS } from './case-decision-guards'
import type { PhysicalGuardContract } from './physical-guard-catalog'
import { TENANT_EXIT_GUARDS, TENANT_EXIT_AUDIT_RETENTION_GUARDS } from './tenant-exit-guards'
import { MEMBER_LIFECYCLE_GUARDS } from './member-lifecycle-guards'
import { GOVERNED_MATTER_GUARDS } from './governed-matter-guards'
import { RETAINED_EVIDENCE_GUARDS } from './retained-evidence-guards'
import { DOCUMENT_ADMISSION_GUARDS } from './document-admission-guards'
import { NOTIFICATION_PROVIDER_LEGACY_GUARDS } from './notification-provider-legacy-guard'
import { SUPPORT_GRANT_PREDECESSOR_INCIDENT_GUARD, SUPPORT_GRANT_FINAL_PREAUTH_GUARDS } from './support-grant-fresh-source'
import { PACKET_LIFECYCLE_GUARDS } from './packet-lifecycle-guards'
import { FORMAL_PERSON_IDENTITY_GUARDS } from './formal-person-identity-guards'
import { CASE_PERSON_REVIEW_GUARDS } from './case-person-review-guards'
import { INSTITUTION_EXIT_GUARDS, INSTITUTION_EXIT_AUDIT_RETENTION } from './institution-exit-guards'

export const ENTERPRISE_WORKFLOW_GUARDS: readonly PhysicalGuardContract[] = [
  SUPPORT_GRANT_PREDECESSOR_INCIDENT_GUARD,
  SUPPORT_GRANT_FINAL_PREAUTH_GUARDS,
  PACKET_LIFECYCLE_GUARDS,
  CASE_DECISION_GUARDS,
  FORMAL_PERSON_IDENTITY_GUARDS,
  CASE_PERSON_REVIEW_GUARDS,
  ...[INSTITUTION_EXIT_GUARDS, INSTITUTION_EXIT_AUDIT_RETENTION].map(contract => ({ ...contract, references: [{ path: 'apps/union-eyes/db/migrations-platform/0119_institution_exit_metadata_protocol.sql', sha256: '6004988670fd2813150c11b65a4cbf6a1b4c7f1a89af7ac57bcb813b9481f968' }] })),
  ...[TENANT_EXIT_GUARDS, TENANT_EXIT_AUDIT_RETENTION_GUARDS].map(contract => ({...contract,references:[{path:'apps/union-eyes/db/migrations-platform/0116_tenant_exit_selected_case_artifacts.sql',sha256:'e344ad0fc20911e1447709bc9bc8878c9a8aa726443e186154713221cc7c8e84'}]})),
  ...RETAINED_EVIDENCE_GUARDS,
  MEMBER_LIFECYCLE_GUARDS,
  GOVERNED_MATTER_GUARDS,
  ...DOCUMENT_ADMISSION_GUARDS,
  ...NOTIFICATION_PROVIDER_LEGACY_GUARDS,
  {
    "source": "apps/union-eyes/db/auth/enterprise-workflow-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0090_inbound_integration_execution.sql",
        "sha256": "cde13b77efc3324dfd8201c67ace34184dd5a7dc56d341f5a97c972c9fbad89d"
      }
    ],
    "tables": [
      "ue_integration_identity_links",
      "ue_integration_inbound_receipts",
      "ue_integration_mapping_versions",
      "ue_integration_outbox",
      "ue_integration_sources"
    ],
    "functions": [
      {
        "name": "ue_integration_source_guard",
        "body": "\nBEGIN\n  -- A statement that changes nothing is not a modification.\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_SOURCE_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.source_key IS DISTINCT FROM OLD.source_key\n     OR NEW.authorized_by IS DISTINCT FROM OLD.authorized_by OR NEW.authorized_at IS DISTINCT FROM OLD.authorized_at\n     OR OLD.status = 'revoked' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_SOURCE_IMMUTABLE' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_integration_immutable_guard",
        "body": "\nBEGIN\n  -- A statement that changes nothing is not a modification.\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  RAISE EXCEPTION 'UE_INTEGRATION_RECORD_IMMUTABLE:%', TG_TABLE_NAME USING ERRCODE = '42501';\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_integration_receipt_guard",
        "body": "\nBEGIN\n  -- A statement that changes nothing is not a modification.\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_RECEIPT_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF TG_OP = 'UPDATE' THEN\n    IF OLD.status IN ('completed', 'rejected', 'quarantined') THEN\n      RAISE EXCEPTION 'UE_INTEGRATION_RECEIPT_TERMINAL' USING ERRCODE = '42501';\n    END IF;\n    IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.source_id IS DISTINCT FROM OLD.source_id\n       OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key OR NEW.payload_digest IS DISTINCT FROM OLD.payload_digest\n       OR NEW.mapping_version IS DISTINCT FROM OLD.mapping_version OR NEW.claimed_at IS DISTINCT FROM OLD.claimed_at THEN\n      RAISE EXCEPTION 'UE_INTEGRATION_RECEIPT_IDENTITY_IMMUTABLE' USING ERRCODE = '42501';\n    END IF;\n    IF OLD.status = 'failed' AND (NOT OLD.retryable OR NEW.status <> 'claimed') THEN\n      RAISE EXCEPTION 'UE_INTEGRATION_RECEIPT_NOT_RETRYABLE' USING ERRCODE = '42501';\n    END IF;\n    IF NEW.status = 'claimed' AND NEW.claim_token = OLD.claim_token AND OLD.status = 'claimed'\n       AND NEW.attempts <> OLD.attempts THEN\n      RAISE EXCEPTION 'UE_INTEGRATION_RECEIPT_TAKEOVER_NEEDS_NEW_TOKEN' USING ERRCODE = '42501';\n    END IF;\n  END IF;\n  IF NEW.status = 'claimed' AND (TG_OP = 'INSERT' OR OLD.status <> 'claimed' OR NEW.claim_token <> OLD.claim_token) THEN\n    IF NOT EXISTS (\n      SELECT 1 FROM public.ue_integration_sources s\n      WHERE s.organization_id = NEW.organization_id AND s.id = NEW.source_id AND s.status = 'active'\n    ) THEN\n      RAISE EXCEPTION 'UE_INTEGRATION_SOURCE_NOT_ACTIVE' USING ERRCODE = '42501';\n    END IF;\n    IF NOT EXISTS (\n      SELECT 1 FROM public.ue_integration_mapping_versions m\n      WHERE m.organization_id = NEW.organization_id AND m.source_id = NEW.source_id AND m.version = NEW.mapping_version\n    ) THEN\n      RAISE EXCEPTION 'UE_INTEGRATION_MAPPING_VERSION_UNKNOWN' USING ERRCODE = '23503';\n    END IF;\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_integration_identity_link_guard",
        "body": "\nBEGIN\n  -- A statement that changes nothing is not a modification.\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_IDENTITY_LINK_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.source_id IS DISTINCT FROM OLD.source_id\n     OR NEW.entity_type IS DISTINCT FROM OLD.entity_type OR NEW.external_id IS DISTINCT FROM OLD.external_id\n     OR NEW.internal_id IS DISTINCT FROM OLD.internal_id OR NEW.created_by_receipt_id IS DISTINCT FROM OLD.created_by_receipt_id\n     OR OLD.stale_at IS NOT NULL THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_IDENTITY_LINK_IMMUTABLE' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_integration_outbox_guard",
        "body": "\nBEGIN\n  -- A statement that changes nothing is not a modification.\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_OUTBOX_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF OLD.published_at IS NOT NULL OR NEW.published_at IS NULL\n     OR (to_jsonb(NEW) - 'published_at') IS DISTINCT FROM (to_jsonb(OLD) - 'published_at') THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_OUTBOX_IMMUTABLE' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "ue_integration_sources",
        "name": "ue_integration_source_guard",
        "function_name": "ue_integration_source_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_source_guard BEFORE UPDATE OR DELETE ON public.ue_integration_sources\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_source_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_mapping_versions",
        "name": "ue_integration_mapping_versions_immutable",
        "function_name": "ue_integration_immutable_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_mapping_versions_immutable BEFORE UPDATE OR DELETE ON public.ue_integration_mapping_versions\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_immutable_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_inbound_receipts",
        "name": "ue_integration_receipt_guard",
        "function_name": "ue_integration_receipt_guard",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_receipt_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_integration_inbound_receipts\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_receipt_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_identity_links",
        "name": "ue_integration_identity_link_guard",
        "function_name": "ue_integration_identity_link_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_identity_link_guard BEFORE UPDATE OR DELETE ON public.ue_integration_identity_links\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_identity_link_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_outbox",
        "name": "ue_integration_outbox_guard",
        "function_name": "ue_integration_outbox_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_outbox_guard BEFORE UPDATE OR DELETE ON public.ue_integration_outbox\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_outbox_guard();",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/enterprise-workflow-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0091_ingestion_provenance_and_manifests.sql",
        "sha256": "b907c1cc703893c4aa35d1356f217fe135493bec335dbce4ae8cadfef6154a8c"
      },
      {
        "path": "apps/union-eyes/db/migrations-platform/0098_import_person_identity.sql",
        "sha256": "0459f4f7aa688d2fd8abfb8ade4424c13d973c972c33ce739e028e0583f5ea91"
      }
    ],
    "tables": [
      "ue_imported_document_evidence",
      "ue_ingestion_batch_manifests",
      "ue_ingestion_person_crosswalk",
      "ue_ingestion_person_resolutions",
      "ue_ingestion_quarantined_records",
      "ue_ingestion_record_provenance",
      "ue_ingestion_source_manifests"
    ],
    "functions": [
      {
        "name": "ue_ingestion_immutable_guard",
        "body": "\nBEGIN\n  -- A statement that changes nothing is not a modification.\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  RAISE EXCEPTION 'UE_INGESTION_RECORD_IMMUTABLE:%', TG_TABLE_NAME USING ERRCODE = '42501';\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_ingestion_batch_manifest_guard",
        "body": "\nBEGIN\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_INGESTION_BATCH_MANIFEST_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF TG_OP = 'INSERT' THEN\n    IF NEW.predecessor_batch_id IS NOT NULL AND NOT EXISTS (\n      SELECT 1 FROM public.ue_ingestion_batch_manifests p\n      WHERE p.batch_id = NEW.predecessor_batch_id AND p.organization_id = NEW.organization_id AND p.source_system = NEW.source_system\n    ) THEN\n      RAISE EXCEPTION 'UE_INGESTION_PREDECESSOR_MISMATCH' USING ERRCODE = '23503';\n    END IF;\n    IF NEW.source_manifest_id IS NOT NULL AND NOT EXISTS (\n      SELECT 1 FROM public.ue_ingestion_source_manifests s\n      WHERE s.id = NEW.source_manifest_id AND s.organization_id = NEW.organization_id AND s.source_system = NEW.source_system\n    ) THEN\n      RAISE EXCEPTION 'UE_INGESTION_SOURCE_MANIFEST_MISMATCH' USING ERRCODE = '23503';\n    END IF;\n    IF NEW.sealed_at IS NOT NULL THEN\n      RAISE EXCEPTION 'UE_INGESTION_BATCH_MANIFEST_SEALED_ON_INSERT' USING ERRCODE = '42501';\n    END IF;\n    RETURN NEW;\n  END IF;\n  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF OLD.sealed_at IS NOT NULL OR NEW.sealed_at IS NULL\n     OR (to_jsonb(NEW) - ARRAY['succeeded','failed','skipped','outcome','sealed_at'])\n        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['succeeded','failed','skipped','outcome','sealed_at']) THEN\n    RAISE EXCEPTION 'UE_INGESTION_BATCH_MANIFEST_IMMUTABLE' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_imported_document_evidence_guard",
        "body": "\nBEGIN\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_IMPORTED_DOCUMENT_EVIDENCE_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF NEW.organization_id IS DISTINCT FROM OLD.organization_id OR NEW.document_id IS DISTINCT FROM OLD.document_id\n     OR NEW.batch_id IS DISTINCT FROM OLD.batch_id OR NEW.source_declared_digest IS DISTINCT FROM OLD.source_declared_digest\n     OR (OLD.verification_state <> 'reference_only' AND (NEW.verification_state, NEW.verified_digest, NEW.byte_size, NEW.verified_at)\n         IS DISTINCT FROM (OLD.verification_state, OLD.verified_digest, OLD.byte_size, OLD.verified_at))\n     OR (OLD.scan_state <> 'not_scanned' AND NEW.scan_state IS DISTINCT FROM OLD.scan_state) THEN\n    RAISE EXCEPTION 'UE_IMPORTED_DOCUMENT_EVIDENCE_IMMUTABLE' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "ue_ingestion_source_manifests",
        "name": "ue_ingestion_source_manifests_immutable",
        "function_name": "ue_ingestion_immutable_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_ingestion_source_manifests_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_source_manifests\n  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_ingestion_record_provenance",
        "name": "ue_ingestion_record_provenance_immutable",
        "function_name": "ue_ingestion_immutable_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_ingestion_record_provenance_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_record_provenance\n  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_ingestion_batch_manifests",
        "name": "ue_ingestion_batch_manifest_guard",
        "function_name": "ue_ingestion_batch_manifest_guard",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_ingestion_batch_manifest_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_ingestion_batch_manifests\n  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_batch_manifest_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_imported_document_evidence",
        "name": "ue_imported_document_evidence_guard",
        "function_name": "ue_imported_document_evidence_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_imported_document_evidence_guard BEFORE UPDATE OR DELETE ON public.ue_imported_document_evidence\n  FOR EACH ROW EXECUTE FUNCTION public.ue_imported_document_evidence_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_ingestion_person_crosswalk",
        "name": "ue_ingestion_person_crosswalk_immutable",
        "function_name": "ue_ingestion_immutable_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_ingestion_person_crosswalk_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_person_crosswalk\n  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_ingestion_person_resolutions",
        "name": "ue_ingestion_person_resolutions_immutable",
        "function_name": "ue_ingestion_immutable_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_ingestion_person_resolutions_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_person_resolutions\n  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_ingestion_quarantined_records",
        "name": "ue_ingestion_quarantined_records_immutable",
        "function_name": "ue_ingestion_immutable_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_ingestion_quarantined_records_immutable BEFORE UPDATE OR DELETE ON public.ue_ingestion_quarantined_records\n  FOR EACH ROW EXECUTE FUNCTION public.ue_ingestion_immutable_guard();",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/enterprise-workflow-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0092_inbound_signed_delivery.sql",
        "sha256": "2873f18a9a93f2bd1d0a9c846d87e5a81c99d153d27203b97b5ec5007bf2d4cd"
      },
      {
        "path": "apps/union-eyes/db/migrations-platform/0123_inbound_payload_retention.sql",
        "sha256": "d8e1f2de2f5253dc31e186ac2a72062d179ab771a455ef9315f9dc845839f0c9"
      }
    ],
    "tables": [
      "ue_integration_inbound_deliveries",
      "ue_integration_mapping_adoptions",
      "ue_integration_quarantine_resolutions",
      "ue_integration_source_credentials"
    ],
    "functions": [
      {
        "name": "ue_integration_decision_guard",
        "body": "\nBEGIN\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  RAISE EXCEPTION 'UE_INTEGRATION_DECISION_IMMUTABLE:%', TG_TABLE_NAME USING ERRCODE = '42501';\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_integration_quarantine_resolution_insert_guard",
        "body": "\nBEGIN\n  IF NOT EXISTS (\n    SELECT 1 FROM public.ue_integration_inbound_receipts r\n    WHERE r.id = NEW.receipt_id AND r.organization_id = NEW.organization_id AND r.status = 'quarantined'\n  ) THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_RECEIPT_NOT_QUARANTINED' USING ERRCODE = '42501';\n  END IF;\n  IF NEW.target_case_id IS NOT NULL AND NOT EXISTS (\n    SELECT 1 FROM public.grievances g WHERE g.id = NEW.target_case_id AND g.organization_id = NEW.organization_id\n  ) THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_RESOLUTION_TARGET_MISSING' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_integration_credential_guard",
        "body": "\nBEGIN\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_CREDENTIAL_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF (to_jsonb(NEW) - ARRAY['status','revoked_by','revoked_at']) IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','revoked_by','revoked_at'])\n     OR OLD.status = 'revoked' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_CREDENTIAL_IMMUTABLE' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_integration_delivery_guard",
        "body": "\nBEGIN\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_RETAINED' USING ERRCODE = '42501';\n  END IF;\n  IF OLD.status = 'executed' AND OLD.payload_expired_at IS NULL AND NEW.payload_expired_at IS NOT NULL THEN\n    IF NEW.payload <> '{}'::jsonb OR NEW.payload_expired_by IS DISTINCT FROM NULLIF(current_setting('app.current_user_id', true), '')\n       OR NEW.payload_expired_at > clock_timestamp() OR OLD.executed_at > clock_timestamp() - interval '180 days'\n       OR (to_jsonb(NEW) - ARRAY['payload','payload_expired_at','payload_expired_by'])\n          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['payload','payload_expired_at','payload_expired_by']) THEN\n      RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_RETENTION_REFUSED' USING ERRCODE = '42501';\n    END IF;\n    RETURN NEW;\n  END IF;\n  IF OLD.status <> 'pending' OR NEW.status <> 'executed'\n     OR (to_jsonb(NEW) - ARRAY['status','receipt_id','executed_by','executed_at'])\n        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','receipt_id','executed_by','executed_at']) THEN\n    RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_IMMUTABLE' USING ERRCODE = '42501';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "ue_integration_mapping_adoptions",
        "name": "ue_integration_mapping_adoptions_immutable",
        "function_name": "ue_integration_decision_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_mapping_adoptions_immutable BEFORE UPDATE OR DELETE ON public.ue_integration_mapping_adoptions\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_decision_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_quarantine_resolutions",
        "name": "ue_integration_quarantine_resolutions_immutable",
        "function_name": "ue_integration_decision_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_quarantine_resolutions_immutable BEFORE UPDATE OR DELETE ON public.ue_integration_quarantine_resolutions\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_decision_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_quarantine_resolutions",
        "name": "ue_integration_quarantine_resolution_insert_guard",
        "function_name": "ue_integration_quarantine_resolution_insert_guard",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_quarantine_resolution_insert_guard BEFORE INSERT ON public.ue_integration_quarantine_resolutions\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_quarantine_resolution_insert_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_source_credentials",
        "name": "ue_integration_credential_guard",
        "function_name": "ue_integration_credential_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_credential_guard BEFORE UPDATE OR DELETE ON public.ue_integration_source_credentials\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_credential_guard();",
        "args_hex": ""
      },
      {
        "table_name": "ue_integration_inbound_deliveries",
        "name": "ue_integration_delivery_guard",
        "function_name": "ue_integration_delivery_guard",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_integration_delivery_guard BEFORE UPDATE OR DELETE ON public.ue_integration_inbound_deliveries\n  FOR EACH ROW EXECUTE FUNCTION public.ue_integration_delivery_guard();",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/enterprise-workflow-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0093_governance_instrument_versions.sql",
        "sha256": "9e8b01f8038368664d8b0c510d9e4eb1366a1a5893e15582611c9291f7a60f02"
      }
    ],
    "tables": [
      "ue_governance_instrument_versions"
    ],
    "functions": [
      {
        "name": "ue_governance_instrument_version_insert",
        "body": "\nDECLARE\n  latest integer;\nBEGIN\n  IF NEW.approved_by IS NOT NULL OR NEW.approved_at IS NOT NULL THEN\n    RAISE EXCEPTION 'INSTRUMENT_VERSION_APPROVED_ON_INSERT: a version is approved only after it is recorded' USING ERRCODE = 'check_violation';\n  END IF;\n  SELECT max(v.version) INTO latest FROM public.ue_governance_instrument_versions v\n   WHERE v.organization_id = NEW.organization_id AND v.instrument_kind = NEW.instrument_kind AND v.instrument_key = NEW.instrument_key;\n  IF NEW.version <> coalesce(latest, 0) + 1 THEN\n    RAISE EXCEPTION 'INSTRUMENT_VERSION_NOT_NEXT: version % does not follow %', NEW.version, coalesce(latest, 0) USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "ue_governance_instrument_version_approve_once",
        "body": "\nDECLARE\n  approval text[] := ARRAY['approved_by', 'approved_at'];\nBEGIN\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'INSTRUMENT_VERSION_APPEND_ONLY: versions are never deleted' USING ERRCODE = 'check_violation';\n  END IF;\n  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF OLD.approved_at IS NOT NULL THEN\n    RAISE EXCEPTION 'INSTRUMENT_VERSION_ALREADY_APPROVED: an approved version is immutable' USING ERRCODE = 'check_violation';\n  END IF;\n  IF (to_jsonb(OLD) - approval) IS DISTINCT FROM (to_jsonb(NEW) - approval) OR NEW.approved_at IS NULL THEN\n    RAISE EXCEPTION 'INSTRUMENT_VERSION_APPEND_ONLY: only an approval may be recorded on a version' USING ERRCODE = 'check_violation';\n  END IF;\n  IF EXISTS (\n    SELECT 1 FROM public.ue_governance_instrument_versions v\n     WHERE v.organization_id = NEW.organization_id AND v.instrument_kind = NEW.instrument_kind AND v.instrument_key = NEW.instrument_key\n       AND v.version > NEW.version AND v.approved_at IS NOT NULL\n  ) THEN\n    RAISE EXCEPTION 'INSTRUMENT_VERSION_STALE: a newer version of this instrument is already approved' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "ue_governance_instrument_versions",
        "name": "ue_governance_instrument_versions_insert",
        "function_name": "ue_governance_instrument_version_insert",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_governance_instrument_versions_insert BEFORE INSERT ON public.ue_governance_instrument_versions\n  FOR EACH ROW EXECUTE FUNCTION public.ue_governance_instrument_version_insert();",
        "args_hex": ""
      },
      {
        "table_name": "ue_governance_instrument_versions",
        "name": "ue_governance_instrument_versions_approve_once",
        "function_name": "ue_governance_instrument_version_approve_once",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_governance_instrument_versions_approve_once BEFORE UPDATE OR DELETE ON public.ue_governance_instrument_versions\n  FOR EACH ROW EXECUTE FUNCTION public.ue_governance_instrument_version_approve_once();",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/enterprise-workflow-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0099_governance_trusteeships.sql",
        "sha256": "f7eff935e7f291a245e9ce6fd7b3f941fd2e6f83cc251502cb20512af55421a9"
      }
    ],
    "tables": [
      "ue_governance_trusteeships"
    ],
    "functions": [
      {
        "name": "ue_governance_trusteeship_transition",
        "body": "\nDECLARE\n  activation text[] := ARRAY['status', 'activated_at', 'activated_by'];\n  ending text[] := ARRAY['status', 'end_approval_request_id', 'ended_at', 'ended_by', 'end_reason', 'restored_mandate_ids', 'revoked_mandate_ids'];\nBEGIN\n  IF TG_OP = 'DELETE' THEN\n    RAISE EXCEPTION 'TRUSTEESHIP_APPEND_ONLY: a trusteeship is never deleted' USING ERRCODE = 'check_violation';\n  END IF;\n  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF OLD.status = 'pending' AND NEW.status = 'active' AND (to_jsonb(OLD) - activation) = (to_jsonb(NEW) - activation) THEN\n    RETURN NEW;\n  END IF;\n  IF OLD.status = 'active' AND NEW.status = 'ended' AND (to_jsonb(OLD) - ending) = (to_jsonb(NEW) - ending) THEN\n    RETURN NEW;\n  END IF;\n  RAISE EXCEPTION 'TRUSTEESHIP_TRANSITION_REFUSED: % -> % may change only its own transition fields', OLD.status, NEW.status USING ERRCODE = 'check_violation';\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "ue_governance_trusteeships",
        "name": "ue_governance_trusteeships_transition",
        "function_name": "ue_governance_trusteeship_transition",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER ue_governance_trusteeships_transition BEFORE UPDATE OR DELETE ON public.ue_governance_trusteeships\n  FOR EACH ROW EXECUTE FUNCTION public.ue_governance_trusteeship_transition();",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/enterprise-workflow-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0094_procedural_rules.sql",
        "sha256": "42d6117ab33f06664610d4c1201fadd83e0928faf93eb6d2392516e2922be495"
      },
      {
        "path": "apps/union-eyes/db/migrations-platform/0095_representation_workflows.sql",
        "sha256": "40ae6b8d382098aaeafe7cc14e50398670b1eb01a9961f5312476391dfc68446"
      },
      {
        "path": "apps/union-eyes/db/migrations-platform/0097_grievance_handoff_packets.sql",
        "sha256": "bccd668a5920eed621672a4b21152388fe9f27e5792044a1179f234601637b61"
      },
      {
        "path": "apps/union-eyes/db/migrations-platform/0104_case_procedure_sources.sql",
        "sha256": "0c062fdce555e45c612660ad4e643e5efcfdedac89426d3aa4c767fff862c0d2"
      }
    ],
    "tables": [
      "claim_deadlines",
      "deadline_reassignment_convergence",
      "deadline_reminders",
      "grievance_deadlines",
      "grievance_group_participants",
      "grievance_handoff_packets",
      "grievance_procedural_exceptions",
      "grievance_procedural_facts",
      "grievance_procedure_bindings",
      "grievance_representation_records",
      "procedural_holiday_calendars",
      "procedural_rule_lifecycle_events",
      "procedural_rule_sets",
      "procedural_rule_sources"
    ],
    "functions": [
      {
        "name": "procedural_grievance_same_org",
        "body": "\nBEGIN\n  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN\n    RAISE EXCEPTION '%: grievance % is not in organization %', TG_TABLE_NAME, NEW.grievance_id, NEW.organization_id USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedural_versioned_rule_guard",
        "body": "\nDECLARE\n  allowed boolean;\n  old_content jsonb := to_jsonb(OLD) - ARRAY['status','reviewed_by','reviewed_at','adopted_by','adopted_at','closed_by','closed_at'];\n  new_content jsonb := to_jsonb(NEW) - ARRAY['status','reviewed_by','reviewed_at','adopted_by','adopted_at','closed_by','closed_at'];\nBEGIN\n  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF OLD.status <> 'draft' AND old_content IS DISTINCT FROM new_content THEN\n    RAISE EXCEPTION '%: content is frozen once a version leaves draft; create a new version', TG_TABLE_NAME USING ERRCODE = 'check_violation';\n  END IF;\n  IF OLD.id IS DISTINCT FROM NEW.id OR OLD.organization_id IS DISTINCT FROM NEW.organization_id OR OLD.drafted_by IS DISTINCT FROM NEW.drafted_by OR OLD.origin IS DISTINCT FROM NEW.origin THEN\n    RAISE EXCEPTION '%: identity and authorship cannot change', TG_TABLE_NAME USING ERRCODE = 'check_violation';\n  END IF;\n  IF NEW.status IS DISTINCT FROM OLD.status THEN\n    allowed := (OLD.status, NEW.status) IN (('draft','reviewed'),('draft','retired'),('reviewed','adopted'),('reviewed','draft'),('reviewed','retired'),('adopted','superseded'),('adopted','retired'));\n    IF NOT allowed THEN\n      RAISE EXCEPTION '%: a version cannot move from % to %', TG_TABLE_NAME, OLD.status, NEW.status USING ERRCODE = 'check_violation';\n    END IF;\n  END IF;\n  IF OLD.status IN ('superseded','retired') THEN\n    RAISE EXCEPTION '%: a closed version cannot change', TG_TABLE_NAME USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedural_append_only",
        "body": "\nBEGIN\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  RAISE EXCEPTION '%: rows are append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation';\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedural_void_only",
        "body": "\nDECLARE\n  closing text[] := CASE WHEN TG_TABLE_NAME = 'grievance_procedure_bindings' THEN ARRAY['superseded_by','superseded_at'] ELSE ARRAY['voided_by','voided_at','void_reason'] END;\n  marker text := CASE WHEN TG_TABLE_NAME = 'grievance_procedure_bindings' THEN 'superseded_at' ELSE 'voided_at' END;\nBEGIN\n  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF (to_jsonb(OLD) ->> marker) IS NOT NULL THEN\n    RAISE EXCEPTION '%: a closed record cannot change', TG_TABLE_NAME USING ERRCODE = 'check_violation';\n  END IF;\n  IF (to_jsonb(OLD) - closing) IS DISTINCT FROM (to_jsonb(NEW) - closing) THEN\n    RAISE EXCEPTION '%: only the closing columns may be set', TG_TABLE_NAME USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedural_exception_guard",
        "body": "\nDECLARE\n  resolution_cols text[] := ARRAY['status','resolved_by','resolved_at','resolution'];\nBEGIN\n  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF OLD.status <> 'open' THEN\n    RAISE EXCEPTION 'grievance_procedural_exceptions: a resolved exception cannot change' USING ERRCODE = 'check_violation';\n  END IF;\n  IF (to_jsonb(OLD) - resolution_cols) IS DISTINCT FROM (to_jsonb(NEW) - resolution_cols) THEN\n    RAISE EXCEPTION 'grievance_procedural_exceptions: only the resolution may be recorded' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "representation_grievance_same_org",
        "body": "\nBEGIN\n  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN\n    RAISE EXCEPTION '%: grievance % is not in organization %', TG_TABLE_NAME, NEW.grievance_id, NEW.organization_id USING ERRCODE = 'check_violation';\n  END IF;\n  IF TG_TABLE_NAME = 'grievance_representation_records' AND (to_jsonb(NEW) ->> 'parent_record_id') IS NOT NULL AND NOT EXISTS (\n    SELECT 1 FROM public.grievance_representation_records p WHERE p.id = (to_jsonb(NEW) ->> 'parent_record_id')::uuid AND p.grievance_id = NEW.grievance_id AND p.organization_id = NEW.organization_id\n  ) THEN\n    RAISE EXCEPTION 'grievance_representation_records: the parent record belongs to another grievance' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "representation_append_only",
        "body": "\nBEGIN\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  RAISE EXCEPTION '%: rows are append-only', TG_TABLE_NAME USING ERRCODE = 'check_violation';\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "representation_participant_withdraw_only",
        "body": "\nDECLARE\n  withdrawal text[] := ARRAY['withdrawn_at','withdrawn_recorded_by','withdrawal_reason','withdrawal_evidence_ref'];\nBEGIN\n  IF to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  IF OLD.withdrawn_at IS NOT NULL THEN\n    RAISE EXCEPTION 'grievance_group_participants: a withdrawal is final' USING ERRCODE = 'check_violation';\n  END IF;\n  IF (to_jsonb(OLD) - withdrawal) IS DISTINCT FROM (to_jsonb(NEW) - withdrawal) THEN\n    RAISE EXCEPTION 'grievance_group_participants: only a withdrawal may be recorded' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "grievance_handoff_packet_guard",
        "body": "\nBEGIN\n  IF NOT EXISTS (SELECT 1 FROM public.grievances g WHERE g.id = NEW.grievance_id AND g.organization_id = NEW.organization_id) THEN\n    RAISE EXCEPTION 'grievance_handoff_packets: grievance % is not in organization %', NEW.grievance_id, NEW.organization_id USING ERRCODE = 'check_violation';\n  END IF;\n  IF NEW.handoff_record_id IS NOT NULL AND NOT EXISTS (\n    SELECT 1 FROM public.grievance_representation_records r\n     WHERE r.id = NEW.handoff_record_id AND r.grievance_id = NEW.grievance_id AND r.organization_id = NEW.organization_id\n       AND r.record_kind = 'final_level_handoff'\n  ) THEN\n    RAISE EXCEPTION 'grievance_handoff_packets: the handoff record is not a final-level handoff of this grievance' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "grievance_handoff_packet_append_only",
        "body": "\nBEGIN\n  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;\n  RAISE EXCEPTION 'grievance_handoff_packets: rows are append-only' USING ERRCODE = 'check_violation';\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedure_case_parent_guard_v2",
        "body": "\nDECLARE parent_id uuid := coalesce(NEW.claim_id,NEW.grievance_id); parent_record uuid;\nBEGIN\n  IF NOT ((NEW.case_kind='claim' AND NEW.claim_id IS NOT NULL AND NEW.grievance_id IS NULL)\n    OR (NEW.case_kind='grievance' AND NEW.grievance_id IS NOT NULL AND NEW.claim_id IS NULL)) THEN\n    RAISE EXCEPTION 'CASE_PROCEDURE_EXACT_PARENT_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  IF NEW.case_kind='claim' THEN\n    IF NOT EXISTS (SELECT FROM public.claims c WHERE c.claim_id=NEW.claim_id AND c.organization_id=NEW.organization_id) THEN\n      RAISE EXCEPTION 'CASE_PROCEDURE_CLAIM_ORGANIZATION_MISMATCH' USING ERRCODE='23514';\n    END IF;\n  ELSIF NOT EXISTS (SELECT FROM public.grievances g WHERE g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id) THEN\n    RAISE EXCEPTION 'CASE_PROCEDURE_GRIEVANCE_ORGANIZATION_MISMATCH' USING ERRCODE='23514';\n  END IF;\n  IF TG_TABLE_NAME='grievance_procedure_bindings' AND (to_jsonb(NEW)->>'agreement_id') IS NOT NULL THEN\n    IF NOT EXISTS (SELECT FROM public.collective_agreements a\n      WHERE a.id=(to_jsonb(NEW)->>'agreement_id')::uuid AND a.organization_id=NEW.organization_id) THEN\n      RAISE EXCEPTION 'CASE_PROCEDURE_AGREEMENT_ORGANIZATION_MISMATCH' USING ERRCODE='23514';\n    END IF;\n    IF NEW.case_kind='grievance' AND NOT EXISTS (SELECT FROM public.grievances g\n      WHERE g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id AND g.cba_id=(to_jsonb(NEW)->>'agreement_id')::uuid) THEN\n      RAISE EXCEPTION 'CASE_PROCEDURE_FORMAL_AGREEMENT_MISMATCH' USING ERRCODE='23514';\n    END IF;\n  END IF;\n  IF TG_TABLE_NAME='grievance_representation_records' THEN\n    parent_record := (to_jsonb(NEW)->>'parent_record_id')::uuid;\n    IF parent_record IS NOT NULL AND NOT EXISTS (SELECT FROM public.grievance_representation_records p\n      WHERE p.id=parent_record AND p.organization_id=NEW.organization_id AND p.case_kind=NEW.case_kind\n        AND p.claim_id IS NOT DISTINCT FROM NEW.claim_id AND p.grievance_id IS NOT DISTINCT FROM NEW.grievance_id) THEN\n      RAISE EXCEPTION 'CASE_REPRESENTATION_PARENT_MISMATCH' USING ERRCODE='23514';\n    END IF;\n  ELSIF TG_TABLE_NAME='grievance_handoff_packets' THEN\n    parent_record := (to_jsonb(NEW)->>'handoff_record_id')::uuid;\n    IF parent_record IS NOT NULL AND NOT EXISTS (SELECT FROM public.grievance_representation_records p\n      WHERE p.id=parent_record AND p.organization_id=NEW.organization_id AND p.case_kind=NEW.case_kind\n        AND p.claim_id IS NOT DISTINCT FROM NEW.claim_id AND p.grievance_id IS NOT DISTINCT FROM NEW.grievance_id\n        AND p.record_kind='final_level_handoff') THEN\n      RAISE EXCEPTION 'CASE_HANDOFF_RECORD_MISMATCH' USING ERRCODE='23514';\n    END IF;\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedure_deadline_guard_v2",
        "body": "\nBEGIN\n  IF TG_TABLE_NAME NOT IN ('claim_deadlines','grievance_deadlines') THEN\n    RAISE EXCEPTION 'CASE_DEADLINE_SOURCE_TABLE_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CASE_DEADLINE_EVIDENCE_RETAINED' USING ERRCODE='23514'; END IF;\n  IF TG_OP='UPDATE' THEN\n    IF TG_TABLE_NAME='claim_deadlines' THEN\n      IF NEW.claim_id IS DISTINCT FROM OLD.claim_id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN\n        RAISE EXCEPTION 'CASE_DEADLINE_PARENT_IMMUTABLE' USING ERRCODE='23514';\n      END IF;\n    ELSIF TG_TABLE_NAME='grievance_deadlines' THEN\n      IF NEW.grievance_id IS DISTINCT FROM OLD.grievance_id THEN\n        RAISE EXCEPTION 'CASE_DEADLINE_PARENT_IMMUTABLE' USING ERRCODE='23514';\n      END IF;\n    END IF;\n    IF NEW.due_date IS DISTINCT FROM OLD.due_date AND NOT (\n      (OLD.confirmation_status='SYSTEM_CALCULATED' AND NEW.confirmation_status='SYSTEM_CALCULATED'\n        AND OLD.confirmed_at IS NULL AND OLD.override_at IS NULL)\n      OR (NEW.confirmation_status='HUMAN_CONFIRMED' AND NEW.confirmed_at IS NOT NULL\n        AND (NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by))\n      OR (NEW.confirmation_status='OVERRIDDEN' AND NEW.override_at IS NOT NULL\n        AND (NEW.override_at IS DISTINCT FROM OLD.override_at OR NEW.override_by IS DISTINCT FROM OLD.override_by))\n    ) THEN RAISE EXCEPTION 'CASE_DEADLINE_DATE_DECISION_REQUIRED' USING ERRCODE='23514'; END IF;\n    IF OLD.confirmation_status='SUPERSEDED' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN\n      RAISE EXCEPTION 'CASE_DEADLINE_SUPERSEDED_IMMUTABLE' USING ERRCODE='23514';\n    END IF;\n    IF (OLD.calculated_due_date IS DISTINCT FROM NEW.calculated_due_date\n      OR OLD.calculation_provenance IS DISTINCT FROM NEW.calculation_provenance)\n      AND NOT (OLD.confirmation_status='SYSTEM_CALCULATED' AND NEW.confirmation_status='SYSTEM_CALCULATED'\n        AND OLD.confirmed_at IS NULL AND OLD.override_at IS NULL) THEN\n      RAISE EXCEPTION 'CASE_DEADLINE_CONFIRMED_CALCULATION_IMMUTABLE' USING ERRCODE='23514';\n    END IF;\n  END IF;\n  -- Retained legacy rows are not silently recertified by a completion/lease update.\n  IF TG_OP='INSERT' OR NEW.confirmation_status IS DISTINCT FROM OLD.confirmation_status\n    OR NEW.calculated_due_date IS DISTINCT FROM OLD.calculated_due_date OR NEW.calculation_provenance IS DISTINCT FROM OLD.calculation_provenance\n    OR NEW.due_date IS DISTINCT FROM OLD.due_date\n    OR NEW.confirmed_at IS DISTINCT FROM OLD.confirmed_at OR NEW.confirmed_by IS DISTINCT FROM OLD.confirmed_by\n    OR NEW.override_due_date IS DISTINCT FROM OLD.override_due_date OR NEW.override_reason IS DISTINCT FROM OLD.override_reason\n    OR NEW.override_at IS DISTINCT FROM OLD.override_at OR NEW.override_by IS DISTINCT FROM OLD.override_by THEN\n    IF NEW.confirmation_status NOT IN ('LEGACY_RECORDED','SYSTEM_CALCULATED','HUMAN_CONFIRMED','OVERRIDDEN','SUPERSEDED') THEN\n      RAISE EXCEPTION 'CASE_DEADLINE_CONFIRMATION_STATE_REQUIRED' USING ERRCODE='23514';\n    ELSIF NEW.confirmation_status='SYSTEM_CALCULATED' AND (NEW.calculated_due_date IS NULL\n      OR NEW.due_date IS DISTINCT FROM NEW.calculated_due_date OR NEW.calculation_provenance IS NULL OR jsonb_typeof(NEW.calculation_provenance)<>'object' OR NEW.calculation_provenance='{}'::jsonb) THEN\n      RAISE EXCEPTION 'CASE_DEADLINE_CALCULATION_EVIDENCE_REQUIRED' USING ERRCODE='23514';\n    ELSIF NEW.confirmation_status IN ('HUMAN_CONFIRMED','OVERRIDDEN') AND (NEW.confirmed_at IS NULL OR coalesce(btrim(NEW.confirmed_by),'')='') THEN\n      RAISE EXCEPTION 'CASE_DEADLINE_CONFIRMATION_EVIDENCE_REQUIRED' USING ERRCODE='23514';\n    ELSIF NEW.confirmation_status='OVERRIDDEN' AND (NEW.override_due_date IS NULL OR NEW.override_at IS NULL\n      OR coalesce(btrim(NEW.override_by),'')='' OR coalesce(btrim(NEW.override_reason),'')='') THEN\n      RAISE EXCEPTION 'CASE_DEADLINE_OVERRIDE_EVIDENCE_REQUIRED' USING ERRCODE='23514';\n    ELSIF NEW.confirmation_status='SUPERSEDED' AND (NEW.superseded_at IS NULL OR coalesce(btrim(NEW.superseded_by),'')='') THEN\n      RAISE EXCEPTION 'CASE_DEADLINE_SUPERSESSION_EVIDENCE_REQUIRED' USING ERRCODE='23514';\n    END IF;\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedure_reminder_source_guard_v2",
        "body": "\nBEGIN\n  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CASE_REMINDER_EVIDENCE_RETAINED' USING ERRCODE='23514'; END IF;\n  IF TG_OP='UPDATE' THEN\n    IF OLD.first_dispatch_at IS NOT NULL OR OLD.delivery_intent IS NOT NULL THEN\n      IF NEW.first_dispatch_at IS DISTINCT FROM OLD.first_dispatch_at OR NEW.delivery_intent IS DISTINCT FROM OLD.delivery_intent THEN\n        RAISE EXCEPTION 'CASE_REMINDER_DISPATCH_INTENT_IMMUTABLE' USING ERRCODE='23514';\n      END IF;\n    ELSIF NEW.first_dispatch_at IS NOT NULL OR NEW.delivery_intent IS NOT NULL THEN\n      IF current_user<>'union_eyes_system' OR NEW.first_dispatch_at IS NULL OR NOT isfinite(NEW.first_dispatch_at)\n        OR NEW.first_dispatch_at>clock_timestamp() OR NEW.delivery_intent IS NULL OR jsonb_typeof(NEW.delivery_intent)<>'object'\n        OR NEW.delivery_intent='{}'::jsonb THEN\n        RAISE EXCEPTION 'CASE_REMINDER_SYSTEM_DISPATCH_INTENT_REQUIRED' USING ERRCODE='42501';\n      END IF;\n      IF NEW.authority_capability IS NULL OR NEW.delivery_intent->>'purpose' IS DISTINCT FROM 'deadline_reminder_email_v1'\n        OR jsonb_typeof(NEW.delivery_intent->'version') IS DISTINCT FROM 'number' OR NEW.delivery_intent->>'version' IS DISTINCT FROM '1'\n        OR NEW.delivery_intent->>'reminderId' IS DISTINCT FROM NEW.id::text\n        OR NEW.delivery_intent->>'organizationId' IS DISTINCT FROM NEW.organization_id::text\n        OR NEW.delivery_intent->>'sourceTable' IS DISTINCT FROM NEW.source_table\n        OR NEW.delivery_intent->>'sourceDeadlineId' IS DISTINCT FROM NEW.source_deadline_id::text\n        OR NEW.delivery_intent->>'recipientUserId' IS DISTINCT FROM NEW.recipient_user_id\n        OR NEW.delivery_intent->>'recipientRole' IS DISTINCT FROM NEW.recipient_role\n        OR NEW.delivery_intent->>'recipientEmailHash' IS DISTINCT FROM NEW.recipient_email_hash\n        OR NEW.delivery_intent->>'authorityCapabilityHash' IS DISTINCT FROM encode(sha256(convert_to(NEW.authority_capability,'UTF8')),'hex')\n        OR NEW.delivery_intent->>'provider' IS DISTINCT FROM 'resend'\n        OR (NEW.delivery_intent->>'createdAt')::timestamptz IS DISTINCT FROM NEW.first_dispatch_at\n        OR (NEW.delivery_intent->>'expiresAt')::timestamptz IS NULL\n        OR (NEW.delivery_intent->>'expiresAt')::timestamptz<=NEW.first_dispatch_at\n        OR (NEW.delivery_intent->>'expiresAt')::timestamptz>NEW.first_dispatch_at+interval '23 hours'\n        OR coalesce(btrim(NEW.delivery_intent->>'idempotencyKey'),'')=''\n        OR coalesce(btrim(NEW.delivery_intent->>'seal'),'')=''\n        OR jsonb_typeof(NEW.delivery_intent->'mail') IS DISTINCT FROM 'object' THEN\n        RAISE EXCEPTION 'CASE_REMINDER_DISPATCH_INTENT_BINDING_REQUIRED' USING ERRCODE='23514';\n      END IF;\n    END IF;\n    IF NEW.source_table IS DISTINCT FROM OLD.source_table OR NEW.source_deadline_id IS DISTINCT FROM OLD.source_deadline_id\n      OR NEW.organization_id IS DISTINCT FROM OLD.organization_id THEN\n      RAISE EXCEPTION 'CASE_REMINDER_SOURCE_IMMUTABLE' USING ERRCODE='23514';\n    END IF;\n    RETURN NEW;\n  END IF;\n  IF NEW.first_dispatch_at IS NOT NULL OR NEW.delivery_intent IS NOT NULL THEN\n    RAISE EXCEPTION 'CASE_REMINDER_DISPATCH_START_REQUIRES_COMMITTED_QUEUE' USING ERRCODE='23514';\n  END IF;\n  IF NEW.source_table='claim_deadlines' THEN\n    IF NOT EXISTS (SELECT FROM public.claim_deadlines d WHERE d.id=NEW.source_deadline_id AND d.organization_id=NEW.organization_id) THEN\n      RAISE EXCEPTION 'CASE_REMINDER_PRIMARY_SOURCE_ORGANIZATION_MISMATCH' USING ERRCODE='23514';\n    END IF;\n  ELSIF NEW.source_table='grievance_deadlines' THEN\n    IF NOT EXISTS (SELECT FROM public.grievance_deadlines d JOIN public.grievances g ON g.id=d.grievance_id\n      WHERE d.id=NEW.source_deadline_id AND g.organization_id=NEW.organization_id) THEN\n      RAISE EXCEPTION 'CASE_REMINDER_FORMAL_SOURCE_ORGANIZATION_MISMATCH' USING ERRCODE='23514';\n    END IF;\n  ELSE RAISE EXCEPTION 'CASE_REMINDER_SOURCE_KIND_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      },
      {
        "name": "procedure_reassignment_guard_v2",
        "body": "\nDECLARE mutable text[] := ARRAY['status','attempt_count','last_error','last_attempted_at','converged_at','updated_at'];\nBEGIN\n  IF TG_OP='DELETE' THEN RAISE EXCEPTION 'CASE_REASSIGNMENT_EVIDENCE_RETAINED' USING ERRCODE='42501'; END IF;\n  IF TG_OP='UPDATE' THEN\n    IF to_jsonb(NEW)=to_jsonb(OLD) THEN RETURN NEW; END IF;\n    IF current_user<>'union_eyes_system' OR OLD.status<>'pending'\n      OR NEW.status NOT IN ('pending','converged')\n      OR (to_jsonb(NEW)-mutable) IS DISTINCT FROM (to_jsonb(OLD)-mutable)\n      OR NEW.attempt_count<OLD.attempt_count OR NEW.attempt_count>OLD.attempt_count+1\n      OR (NEW.status='converged' AND NEW.converged_at IS NULL)\n      OR (NEW.status='pending' AND NEW.converged_at IS NOT NULL) THEN\n      RAISE EXCEPTION 'CASE_REASSIGNMENT_IMMUTABLE_OR_SYSTEM_SETTLEMENT_REQUIRED' USING ERRCODE='42501';\n    END IF;\n    RETURN NEW;\n  END IF;\n  IF NEW.status<>'pending' OR NEW.attempt_count<>0 OR NEW.last_error IS NOT NULL\n    OR NEW.last_attempted_at IS NOT NULL OR NEW.converged_at IS NOT NULL THEN\n    RAISE EXCEPTION 'CASE_REASSIGNMENT_INITIAL_PENDING_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  IF NEW.case_kind='claim' AND NEW.claim_id IS NOT NULL AND NEW.grievance_id IS NULL THEN\n    IF NOT EXISTS (SELECT FROM public.claims c WHERE c.claim_id=NEW.claim_id AND c.organization_id=NEW.organization_id) THEN\n      RAISE EXCEPTION 'CASE_REASSIGNMENT_PRIMARY_PARENT_REQUIRED' USING ERRCODE='23514';\n    END IF;\n  ELSIF NEW.case_kind='grievance' AND NEW.grievance_id IS NOT NULL AND NEW.claim_id IS NULL THEN\n    IF NOT EXISTS (SELECT FROM public.grievances g WHERE g.id=NEW.grievance_id AND g.organization_id=NEW.organization_id) THEN\n      RAISE EXCEPTION 'CASE_REASSIGNMENT_FORMAL_PARENT_REQUIRED' USING ERRCODE='23514';\n    END IF;\n  ELSE RAISE EXCEPTION 'CASE_REASSIGNMENT_EXACT_PARENT_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "procedural_rule_sources",
        "name": "procedural_rule_sources_append_only",
        "function_name": "procedural_append_only",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER procedural_rule_sources_append_only BEFORE UPDATE OR DELETE ON public.procedural_rule_sources\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "procedural_rule_lifecycle_events",
        "name": "procedural_rule_lifecycle_events_append_only",
        "function_name": "procedural_append_only",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER procedural_rule_lifecycle_events_append_only BEFORE UPDATE OR DELETE ON public.procedural_rule_lifecycle_events\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "procedural_rule_sets",
        "name": "procedural_rule_sets_guard",
        "function_name": "procedural_versioned_rule_guard",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER procedural_rule_sets_guard BEFORE UPDATE ON public.procedural_rule_sets\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_versioned_rule_guard();",
        "args_hex": ""
      },
      {
        "table_name": "procedural_rule_sets",
        "name": "procedural_rule_sets_no_delete",
        "function_name": "procedural_append_only",
        "tgtype": 11,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER procedural_rule_sets_no_delete BEFORE DELETE ON public.procedural_rule_sets\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "procedural_holiday_calendars",
        "name": "procedural_holiday_calendars_guard",
        "function_name": "procedural_versioned_rule_guard",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER procedural_holiday_calendars_guard BEFORE UPDATE ON public.procedural_holiday_calendars\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_versioned_rule_guard();",
        "args_hex": ""
      },
      {
        "table_name": "procedural_holiday_calendars",
        "name": "procedural_holiday_calendars_no_delete",
        "function_name": "procedural_append_only",
        "tgtype": 11,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER procedural_holiday_calendars_no_delete BEFORE DELETE ON public.procedural_holiday_calendars\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedure_bindings",
        "name": "grievance_procedure_bindings_void_only",
        "function_name": "procedural_void_only",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedure_bindings_void_only BEFORE UPDATE ON public.grievance_procedure_bindings\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_void_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedure_bindings",
        "name": "grievance_procedure_bindings_no_delete",
        "function_name": "procedural_append_only",
        "tgtype": 11,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedure_bindings_no_delete BEFORE DELETE ON public.grievance_procedure_bindings\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedural_facts",
        "name": "grievance_procedural_facts_void_only",
        "function_name": "procedural_void_only",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedural_facts_void_only BEFORE UPDATE ON public.grievance_procedural_facts\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_void_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedural_facts",
        "name": "grievance_procedural_facts_no_delete",
        "function_name": "procedural_append_only",
        "tgtype": 11,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedural_facts_no_delete BEFORE DELETE ON public.grievance_procedural_facts\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedural_exceptions",
        "name": "grievance_procedural_exceptions_guard",
        "function_name": "procedural_exception_guard",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedural_exceptions_guard BEFORE UPDATE ON public.grievance_procedural_exceptions\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_exception_guard();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedural_exceptions",
        "name": "grievance_procedural_exceptions_no_delete",
        "function_name": "procedural_append_only",
        "tgtype": 11,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedural_exceptions_no_delete BEFORE DELETE ON public.grievance_procedural_exceptions\n  FOR EACH ROW EXECUTE FUNCTION public.procedural_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_group_participants",
        "name": "grievance_group_participants_withdraw_only",
        "function_name": "representation_participant_withdraw_only",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_group_participants_withdraw_only BEFORE UPDATE ON public.grievance_group_participants\n  FOR EACH ROW EXECUTE FUNCTION public.representation_participant_withdraw_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_group_participants",
        "name": "grievance_group_participants_no_delete",
        "function_name": "representation_append_only",
        "tgtype": 11,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_group_participants_no_delete BEFORE DELETE ON public.grievance_group_participants\n  FOR EACH ROW EXECUTE FUNCTION public.representation_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_representation_records",
        "name": "grievance_representation_records_append_only",
        "function_name": "representation_append_only",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_representation_records_append_only BEFORE UPDATE OR DELETE ON public.grievance_representation_records\n  FOR EACH ROW EXECUTE FUNCTION public.representation_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_handoff_packets",
        "name": "grievance_handoff_packets_append_only",
        "function_name": "grievance_handoff_packet_append_only",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_handoff_packets_append_only BEFORE UPDATE OR DELETE ON public.grievance_handoff_packets\n  FOR EACH ROW EXECUTE FUNCTION public.grievance_handoff_packet_append_only();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedure_bindings",
        "name": "grievance_procedure_bindings_same_org",
        "function_name": "procedure_case_parent_guard_v2",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedure_bindings_same_org BEFORE INSERT ON public.grievance_procedure_bindings FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedural_facts",
        "name": "grievance_procedural_facts_same_org",
        "function_name": "procedure_case_parent_guard_v2",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedural_facts_same_org BEFORE INSERT ON public.grievance_procedural_facts FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_procedural_exceptions",
        "name": "grievance_procedural_exceptions_same_org",
        "function_name": "procedure_case_parent_guard_v2",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_procedural_exceptions_same_org BEFORE INSERT ON public.grievance_procedural_exceptions FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_group_participants",
        "name": "grievance_group_participants_same_org",
        "function_name": "procedure_case_parent_guard_v2",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_group_participants_same_org BEFORE INSERT ON public.grievance_group_participants FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_representation_records",
        "name": "grievance_representation_records_same_org",
        "function_name": "procedure_case_parent_guard_v2",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_representation_records_same_org BEFORE INSERT ON public.grievance_representation_records FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_handoff_packets",
        "name": "grievance_handoff_packets_guard",
        "function_name": "procedure_case_parent_guard_v2",
        "tgtype": 7,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_handoff_packets_guard BEFORE INSERT ON public.grievance_handoff_packets FOR EACH ROW EXECUTE FUNCTION public.procedure_case_parent_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "claim_deadlines",
        "name": "claim_deadlines_case_source_guard",
        "function_name": "procedure_deadline_guard_v2",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER claim_deadlines_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.claim_deadlines FOR EACH ROW EXECUTE FUNCTION public.procedure_deadline_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "grievance_deadlines",
        "name": "grievance_deadlines_case_source_guard",
        "function_name": "procedure_deadline_guard_v2",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievance_deadlines_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.grievance_deadlines FOR EACH ROW EXECUTE FUNCTION public.procedure_deadline_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "deadline_reminders",
        "name": "deadline_reminders_case_source_guard",
        "function_name": "procedure_reminder_source_guard_v2",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER deadline_reminders_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.deadline_reminders FOR EACH ROW EXECUTE FUNCTION public.procedure_reminder_source_guard_v2();",
        "args_hex": ""
      },
      {
        "table_name": "deadline_reassignment_convergence",
        "name": "deadline_reassignment_convergence_case_source_guard",
        "function_name": "procedure_reassignment_guard_v2",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER deadline_reassignment_convergence_case_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.deadline_reassignment_convergence FOR EACH ROW EXECUTE FUNCTION public.procedure_reassignment_guard_v2();",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/enterprise-workflow-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0103_member_history_integrity.sql",
        "sha256": "04dfaa96b3b870a979e4a886465ee6d36313ff80e28c8da4b7bfce05345bfec2"
      }
    ],
    "tables": [
      "member_history_events"
    ],
    "functions": [
      {
        "name": "ue_member_history_integrity_guard",
        "body": "\nDECLARE actor text; actor_rows integer; target_rows integer; prior public.member_history_events%ROWTYPE;\nBEGIN\n  IF TG_OP <> 'INSERT' THEN\n    RAISE EXCEPTION 'MEMBER_HISTORY_APPEND_ONLY: append an audited correction instead' USING ERRCODE='23514';\n  END IF;\n  IF NEW.identity_state <> 'canonical' THEN\n    RAISE EXCEPTION 'MEMBER_HISTORY_LEGACY_IDENTITY_UNRESOLVED' USING ERRCODE='23514';\n  END IF;\n  actor := nullif(current_setting('app.current_user_id', true), '');\n  IF actor IS NULL OR NEW.actor_id IS DISTINCT FROM actor OR NEW.created_by IS DISTINCT FROM actor\n    OR NEW.organization_id::text IS DISTINCT FROM nullif(current_setting('app.current_org_id', true), '') THEN\n    RAISE EXCEPTION 'MEMBER_HISTORY_SESSION_BINDING_REQUIRED' USING ERRCODE='42501';\n  END IF;\n  -- This existing auth-owned reader requires a live canonical session in this exact organization.\n  IF to_regprocedure('user_management.ue_authority_membership_rows(uuid,text[])') IS NULL THEN\n    RAISE EXCEPTION 'MEMBER_HISTORY_CANONICAL_IDENTITY_REQUIRED' USING ERRCODE='42501';\n  END IF;\n  SELECT count(*) INTO actor_rows FROM user_management.ue_authority_membership_rows(NEW.organization_id, ARRAY[actor]) m\n    WHERE m.user_id=actor AND m.organization_id=NEW.organization_id AND m.role='admin'\n      AND m.member_active AND m.user_active AND m.lifecycle_state='active';\n  SELECT count(*) INTO target_rows FROM user_management.ue_authority_membership_rows(NEW.organization_id, ARRAY[NEW.user_id]) m\n    WHERE m.user_id=NEW.user_id AND m.organization_id=NEW.organization_id;\n  IF actor_rows <> 1 OR target_rows <> 1 THEN\n    RAISE EXCEPTION 'MEMBER_HISTORY_CANONICAL_RECORDS_AUTHORITY_REQUIRED' USING ERRCODE='42501';\n  END IF;\n  IF NEW.created_at IS DISTINCT FROM transaction_timestamp() OR NEW.event_date > transaction_timestamp() THEN\n    RAISE EXCEPTION 'MEMBER_HISTORY_SERVER_TIMESTAMP_REQUIRED' USING ERRCODE='23514';\n  END IF;\n  IF NEW.supersedes_event_id IS NOT NULL THEN\n    PERFORM pg_advisory_xact_lock(hashtextextended('ue-member-history:' || NEW.organization_id::text || ':' || NEW.user_id, 0));\n    SELECT * INTO prior FROM public.member_history_events WHERE id=NEW.supersedes_event_id\n      AND organization_id=NEW.organization_id AND user_id=NEW.user_id AND identity_state='canonical';\n    IF NOT FOUND THEN\n      RAISE EXCEPTION 'MEMBER_HISTORY_CORRECTION_TARGET_NOT_FOUND' USING ERRCODE='23514';\n    END IF;\n    IF EXISTS (SELECT FROM public.member_history_events WHERE supersedes_event_id=prior.id) THEN\n      RAISE EXCEPTION 'MEMBER_HISTORY_CORRECTION_STALE' USING ERRCODE='23514';\n    END IF;\n    IF NEW.event_type IS DISTINCT FROM prior.event_type OR NEW.event_category IS DISTINCT FROM prior.event_category\n      OR NEW.event_date IS DISTINCT FROM prior.event_date OR NEW.event_data IS DISTINCT FROM prior.event_data\n      OR NEW.metadata IS DISTINCT FROM prior.metadata OR NEW.actor_name IS NOT NULL THEN\n      RAISE EXCEPTION 'MEMBER_HISTORY_CORRECTION_SCOPE: only description, title and member visibility may change' USING ERRCODE='23514';\n    END IF;\n  ELSIF NEW.event_type <> 'membership_observation' OR NEW.event_category <> 'membership'\n    OR NEW.event_data IS NOT NULL OR NEW.metadata IS NOT NULL OR NEW.actor_name IS NOT NULL THEN\n    RAISE EXCEPTION 'MEMBER_HISTORY_OBSERVATION_ONLY: notes never establish membership or case authority' USING ERRCODE='23514';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": [
      {
        "table_name": "member_history_events",
        "name": "member_history_integrity",
        "function_name": "ue_member_history_integrity_guard",
        "tgtype": 31,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER member_history_integrity BEFORE INSERT OR UPDATE OR DELETE ON public.member_history_events\n  FOR EACH ROW EXECUTE FUNCTION public.ue_member_history_integrity_guard();",
        "args_hex": ""
      }
    ]
  }
]

/** A candidate may contain only part of the PR stack. Select complete source-owned
 * relation families and fail closed if one family is only partially declared. */
export function currentEnterpriseWorkflowGuards(tables: readonly { name: string }[]): readonly PhysicalGuardContract[] {
  const names = new Set(tables.map(table => table.name))
  return ENTERPRISE_WORKFLOW_GUARDS.filter(contract => {
    if (!contract.tables.some(table => names.has(table))) return false
    const missing = contract.tables.filter(table => !names.has(table))
    if (missing.length) throw new Error('UE_ENTERPRISE_WORKFLOW_GUARD_RELATIONS_MISSING:' + missing.join(','))
    return true
  })
}
