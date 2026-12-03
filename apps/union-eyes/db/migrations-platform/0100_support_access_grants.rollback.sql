-- Rollback for 0100_support_access_grants: forward recovery only. Drop only after confirming nothing reads
-- ue_support_access_grants; the grant history is audit evidence.
DROP INDEX IF EXISTS public.ue_support_access_grants_grantee_idx;
DROP INDEX IF EXISTS public.ue_support_access_grants_org_idx;
DROP TABLE IF EXISTS public.ue_support_access_grants;
