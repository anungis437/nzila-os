-- Tenant isolation is a security floor. Reversing this repair would expose data.
-- Recover through a reviewed forward migration; never disable these policies.
DO $integration_provenance_rls_rollback$
BEGIN
  RAISE EXCEPTION 'Rollback 0076 refused: retain tenant isolation and use reviewed forward recovery';
END
$integration_provenance_rls_rollback$;
