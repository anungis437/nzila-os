-- Forward-only retained evidence protection. No rollback may drop retained guards or rewrite evidence.
DO $$ BEGIN RAISE EXCEPTION '0106 retained evidence convergence is forward-only; use a reviewed preserving forward repair'; END $$;
