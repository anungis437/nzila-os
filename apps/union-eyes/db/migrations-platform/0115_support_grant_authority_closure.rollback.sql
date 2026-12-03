-- Consent provenance and immutable audits are retained.
DO $$ BEGIN RAISE EXCEPTION '0115 is preserving forward-only; restoring an unverified consent path requires separately reviewed source and authority proof';END $$;
