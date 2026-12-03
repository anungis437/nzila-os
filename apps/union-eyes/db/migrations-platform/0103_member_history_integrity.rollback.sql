-- Refuse a rollback that would reopen mutation or erase canonical-principal history.
DO $$ BEGIN RAISE EXCEPTION 'Member history integrity rollback requires a separately qualified forward repair; original rows must remain immutable'; END $$;
