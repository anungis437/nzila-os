-- Preserving forward membership eligibility repair.
DO $$ BEGIN RAISE EXCEPTION '0113 is forward-only: any restoration requires separately reviewed source, metadata, ACL and retained-evidence proof'; END $$;
