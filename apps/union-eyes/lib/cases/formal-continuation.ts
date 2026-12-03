import { sql } from 'drizzle-orm'
/** Use only in an already-authorized claims query aliased c. A metadata label alone never advertises another record. */
export const claimFormalContinuationSql = () => sql`CASE WHEN c.resolution_outcome='escalated_to_grievance'
  AND c.metadata->>'escalatedGrievanceId'=c.claim_id::text AND c.metadata->>'escalationKernelIdentity'=c.claim_id::text
  AND EXISTS(SELECT 1 FROM case_authority_scopes cs JOIN grievances formal ON formal.id=cs.grievance_mirror_id AND formal.organization_id=cs.organization_id
    WHERE cs.organization_id=c.organization_id AND cs.case_id=c.claim_id AND cs.claim_id=c.claim_id AND cs.grievance_id IS NULL AND cs.grievance_mirror_id=c.claim_id AND cs.mirror_recorded_at IS NOT NULL)
  THEN c.claim_id::text ELSE NULL END AS "formalGrievanceId"`
