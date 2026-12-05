-- Retention of signed inbound payloads (UEQ-INT-13). The original bytes of an executed delivery are kept for 180 days after
-- execution, then may be expired by an operator of the organization: the payload becomes the empty object, the digest, receipt and
-- every other fact stay, and who expired it and when are recorded. A pending delivery is never expired; nothing is ever deleted.
ALTER TABLE public.ue_integration_inbound_deliveries ADD COLUMN payload_expired_at timestamptz, ADD COLUMN payload_expired_by text;
--> statement-breakpoint
ALTER TABLE public.ue_integration_inbound_deliveries ADD CONSTRAINT ue_integration_inbound_deliveries_expiry_check CHECK (
  (payload_expired_at IS NULL) = (payload_expired_by IS NULL)
  AND (payload_expired_at IS NULL OR (status = 'executed' AND payload = '{}'::jsonb)));
--> statement-breakpoint
-- An inbox delivery's content changes only by moving once from pending to executed, naming its receipt, and later by expiring its
-- payload under the retention rule. Never deleted.
CREATE OR REPLACE FUNCTION public.ue_integration_delivery_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) = to_jsonb(OLD) THEN RETURN NEW; END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_RETAINED' USING ERRCODE = '42501';
  END IF;
  IF OLD.status = 'executed' AND OLD.payload_expired_at IS NULL AND NEW.payload_expired_at IS NOT NULL THEN
    IF NEW.payload <> '{}'::jsonb OR NEW.payload_expired_by IS DISTINCT FROM NULLIF(current_setting('app.current_user_id', true), '')
       OR NEW.payload_expired_at > clock_timestamp() OR OLD.executed_at > clock_timestamp() - interval '180 days'
       OR (to_jsonb(NEW) - ARRAY['payload','payload_expired_at','payload_expired_by'])
          IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['payload','payload_expired_at','payload_expired_by']) THEN
      RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_RETENTION_REFUSED' USING ERRCODE = '42501';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status <> 'pending' OR NEW.status <> 'executed'
     OR (to_jsonb(NEW) - ARRAY['status','receipt_id','executed_by','executed_at'])
        IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['status','receipt_id','executed_by','executed_at']) THEN
    RAISE EXCEPTION 'UE_INTEGRATION_DELIVERY_IMMUTABLE' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
