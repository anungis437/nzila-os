-- Retained tenant and delivery identity protections are forward-only.
DO $$ BEGIN RAISE EXCEPTION '0107 integrity rollback requires a separately qualified preserving forward repair'; END $$;
