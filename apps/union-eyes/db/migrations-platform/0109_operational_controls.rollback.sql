-- Retained incident evidence and support consent must not be removed by rollback.
DO $$ BEGIN RAISE EXCEPTION '0109 rollback requires a separately qualified preserving forward repair'; END $$;
