DO $$ BEGIN RAISE EXCEPTION '0080 rollback requires a preserving forward repair; tenant evidence remains protected'; END $$;
