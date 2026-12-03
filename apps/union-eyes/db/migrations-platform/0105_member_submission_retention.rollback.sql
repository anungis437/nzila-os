-- Retained originals and prior intake/transcript protections must never be silently removed.
DO $$ BEGIN RAISE EXCEPTION 'Member submission retention rollback requires a separately qualified forward repair'; END $$;
