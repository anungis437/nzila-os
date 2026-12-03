-- Never restore destructive history privileges as rollback.
DO $$ BEGIN RAISE EXCEPTION 'Member history integrity privilege rollback requires a separately qualified forward repair'; END $$;
