/** Current-source retention protections shared by fresh installation and preserving upgrades.
 * The immutable references bind the original behavior; no historical migration is replayed.
 * These invoker functions grant no authority and do not rewrite retained evidence. */
import type { PhysicalGuardContract } from './physical-guard-catalog'

export const RETAINED_EVIDENCE_GUARDS: readonly PhysicalGuardContract[] = [
  {
    "source": "apps/union-eyes/db/auth/retained-evidence-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0076_enhanced_rbac_catalog.sql",
        "sha256": "841f0d011a5eed00dd802527802e465575e18e3e491e6f827ca8b87b4f5a4d21"
      }
    ],
    "tables": [
      "rbac_audit_log"
    ],
    "functions": [
      {
        "name": "rbac_audit_log_append_only",
        "body": "\nBEGIN\n  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN\n    RAISE EXCEPTION 'rbac_audit_log is append-only: rows are never deleted' USING ERRCODE = 'restrict_violation';\n  END IF;\n  IF OLD.reviewed_at IS NOT NULL THEN\n    RAISE EXCEPTION 'rbac_audit_log is append-only: a recorded review is never changed' USING ERRCODE = 'restrict_violation';\n  END IF;\n  IF (to_jsonb(OLD) - 'reviewed_at' - 'reviewed_by' - 'review_notes') IS DISTINCT FROM (to_jsonb(NEW) - 'reviewed_at' - 'reviewed_by' - 'review_notes') THEN\n    RAISE EXCEPTION 'rbac_audit_log is append-only: only the review columns may change' USING ERRCODE = 'restrict_violation';\n  END IF;\n  RETURN NEW;\nEND\n",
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
        "table_name": "rbac_audit_log",
        "name": "rbac_audit_log_append_only",
        "function_name": "rbac_audit_log_append_only",
        "tgtype": 27,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER rbac_audit_log_append_only BEFORE UPDATE OR DELETE ON public.rbac_audit_log FOR EACH ROW EXECUTE FUNCTION public.rbac_audit_log_append_only()",
        "args_hex": ""
      },
      {
        "table_name": "rbac_audit_log",
        "name": "rbac_audit_log_no_truncate",
        "function_name": "rbac_audit_log_append_only",
        "tgtype": 34,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER rbac_audit_log_no_truncate BEFORE TRUNCATE ON public.rbac_audit_log FOR EACH STATEMENT EXECUTE FUNCTION public.rbac_audit_log_append_only()",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/retained-evidence-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0088_gate0_checkout_and_payroll_integrity.sql",
        "sha256": "d0e79a43a34d2d53521feb61a45a9e0323496d3da7ea636df8abd1bf77edc687"
      }
    ],
    "tables": [
      "grievances",
      "employers",
      "organization_members"
    ],
    "functions": [
      {
        "name": "ue_demo_seed_provenance_immutable",
        "body": "\nBEGIN\n  IF OLD.demo_seed_id IS DISTINCT FROM NEW.demo_seed_id THEN\n    RAISE EXCEPTION 'demo seed provenance is immutable' USING ERRCODE = 'check_violation';\n  END IF;\n  RETURN NEW;\nEND ",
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
        "table_name": "grievances",
        "name": "grievances_demo_seed_immutable",
        "function_name": "ue_demo_seed_provenance_immutable",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER grievances_demo_seed_immutable BEFORE UPDATE ON public.grievances FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()",
        "args_hex": ""
      },
      {
        "table_name": "employers",
        "name": "employers_demo_seed_immutable",
        "function_name": "ue_demo_seed_provenance_immutable",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER employers_demo_seed_immutable BEFORE UPDATE ON public.employers FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()",
        "args_hex": ""
      },
      {
        "table_name": "organization_members",
        "name": "organization_members_demo_seed_immutable",
        "function_name": "ue_demo_seed_provenance_immutable",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER organization_members_demo_seed_immutable BEFORE UPDATE ON public.organization_members FOR EACH ROW EXECUTE FUNCTION public.ue_demo_seed_provenance_immutable()",
        "args_hex": ""
      }
    ]
  },
  {
    "source": "apps/union-eyes/db/auth/retained-evidence-guards.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0023_signature_provider_acknowledgment.sql",
        "sha256": "1ccbeaa48d540d62740238a3d2ab94f674d1a3edc5c97b5dbaa1ba54817db07f"
      }
    ],
    "tables": [
      "signature_documents"
    ],
    "functions": [
      {
        "name": "ue_signature_documents_ack_guard",
        "body": "\nBEGIN\n  IF OLD.provider_acknowledged_at IS NOT NULL\n     AND NEW.provider_acknowledged_at IS DISTINCT FROM OLD.provider_acknowledged_at THEN\n    RAISE EXCEPTION 'a provider acknowledgment timestamp is immutable once recorded' USING ERRCODE = '23000';\n  END IF;\n  RETURN NEW;\nEND ",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [
      {
        "table_name": "signature_documents",
        "name": "signature_documents_provider_ack_ck",
        "type": "c",
        "createDefinition": "CHECK (\"provider_acknowledged_at\" IS NULL OR (\"provider_envelope_id\" IS NOT NULL AND \"provider\"::text <> 'internal'))",
        "definition": "CHECK (((provider_acknowledged_at IS NULL) OR ((provider_envelope_id IS NOT NULL) AND ((provider)::text <> 'internal'::text))))"
      }
    ],
    "triggers": [
      {
        "table_name": "signature_documents",
        "name": "signature_documents_ack_guard",
        "function_name": "ue_signature_documents_ack_guard",
        "tgtype": 19,
        "tgdeferrable": false,
        "tginitdeferred": false,
        "definition": "CREATE TRIGGER signature_documents_ack_guard BEFORE UPDATE ON public.signature_documents FOR EACH ROW EXECUTE FUNCTION public.ue_signature_documents_ack_guard()",
        "args_hex": ""
      }
    ]
  }
]
