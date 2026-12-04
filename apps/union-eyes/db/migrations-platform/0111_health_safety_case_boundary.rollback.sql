-- Reports, typed custody provenance and their audit evidence are retained.
DO $$ BEGIN RAISE EXCEPTION '0111 is preserving forward-only: removal requires separately reviewed retention and authority proof'; END $$;
