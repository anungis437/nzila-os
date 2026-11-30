/** Exact released invoker body is retained for admission; the bounded current companion owns the active attachment. */
import type {PhysicalGuardContract} from './physical-guard-catalog'
export const NOTIFICATION_PROVIDER_LEGACY_GUARDS: readonly PhysicalGuardContract[] = [
  {
    "source": "apps/union-eyes/db/auth/notification-provider-legacy-guard.ts",
    "references": [
      {
        "path": "apps/union-eyes/db/migrations-platform/0032_notification_callback_identity.sql",
        "sha256": "881bb702f123cdd545c43a578bd186519459d34a991526150531113ef0d53ec8"
      }
    ],
    "tables": [
      "notification_delivery_log"
    ],
    "functions": [
      {
        "name": "notification_delivery_log_provider_owner",
        "body": "\nDECLARE\n  existing_org uuid;\nBEGIN\n  IF NEW.external_event_id IS NULL THEN\n    RETURN NEW;\n  END IF;\n  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.external_event_id, 0));\n  SELECT organization_id INTO existing_org\n    FROM public.notification_delivery_log\n   WHERE external_event_id = NEW.external_event_id\n     AND id IS DISTINCT FROM NEW.id\n   LIMIT 1;\n  IF existing_org IS NOT NULL AND existing_org IS DISTINCT FROM NEW.organization_id THEN\n    RAISE EXCEPTION 'notification_delivery_log provider message % is already owned by another organization', NEW.external_event_id\n      USING ERRCODE = '23505';\n  END IF;\n  RETURN NEW;\nEND;\n",
        "returns": "trigger",
        "args": "",
        "volatility": "v",
        "language": "plpgsql",
        "path": "pg_catalog,public",
        "callable": false
      }
    ],
    "constraints": [],
    "triggers": []
  }
]
