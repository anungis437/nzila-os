-- Preserving forward governance repair; rollback must not restore a known divergent authority guard.
DO $$ BEGIN RAISE EXCEPTION '0110 is forward-only: restore requires separately reviewed source, metadata, ACL and retained-evidence proof'; END $$;
