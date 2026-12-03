-- Rollback of PLATFORM_SQL 0099_governance_trusteeships. Refuses when any trusteeship is recorded.
DO $ue_rollback$
BEGIN
  IF to_regclass('public.ue_governance_trusteeships') IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.ue_governance_trusteeships) THEN
    RAISE EXCEPTION 'rollback 0099 refused: trusteeships are recorded';
  END IF;
END $ue_rollback$;
DROP TABLE IF EXISTS public.ue_governance_trusteeships;
DROP FUNCTION IF EXISTS public.ue_governance_trusteeship_transition();
