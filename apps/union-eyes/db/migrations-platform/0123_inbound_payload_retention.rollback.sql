-- Rollback of 0123 is refused once any payload has expired: expired bytes cannot be restored.
DO $$ BEGIN
  IF EXISTS (SELECT FROM public.ue_integration_inbound_deliveries WHERE payload_expired_at IS NOT NULL) THEN
    RAISE EXCEPTION 'UE_INTEGRATION_PAYLOAD_EXPIRY_IRREVERSIBLE';
  END IF;
END $$;
