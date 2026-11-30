import { sql } from 'drizzle-orm'
import { claimFormalContinuationSql } from './formal-continuation'

/** Only inside an already-authorized claims query aliased c; metadata alone never supplies the join key. */
export const formalContinuationReadJoins = () => sql`LEFT JOIN LATERAL (SELECT ${claimFormalContinuationSql()}) continuation ON TRUE
  LEFT JOIN grievances continuation_formal ON continuation_formal.id::text=continuation."formalGrievanceId"
    AND continuation_formal.organization_id=c.organization_id`
export const formalContinuationReadColumns = () => sql`continuation."formalGrievanceId" AS "formalGrievanceId",
  continuation_formal.status::text AS "formalGrievanceStatus",
  coalesce(continuation_formal.resolved_at,continuation_formal.closed_at) AS "formalResolvedAt"`
