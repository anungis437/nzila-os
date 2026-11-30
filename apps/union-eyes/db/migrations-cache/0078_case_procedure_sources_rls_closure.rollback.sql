-- Refuse a downgrade of case-source isolation or evidence integrity.
DO $$ BEGIN RAISE EXCEPTION 'Case procedure source isolation rollback requires a qualified forward repair'; END $$;
