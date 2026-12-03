-- Removing typed parents or procedural evidence is not a reversible downgrade.
DO $$ BEGIN RAISE EXCEPTION 'Case procedure source rollback requires a qualified forward repair; existing evidence must be preserved'; END $$;
