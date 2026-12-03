import { claimFormalContinuationSql } from '@/lib/cases/formal-continuation'
import { sql, type SQL } from 'drizzle-orm'
import type { CaseActor } from './case-authorization'
import { claimIdentitySelect } from './claim-identity'

/**
 * Single-case projection for the claims detail endpoint. It is tenant-bound, but it is NOT the authorization: the
 * caller must already hold a kernel `case:read` decision for this exact case (see findReadableCase) and pass its id.
 */
export function claimDetailQuery(actor: CaseActor, reference: string): SQL {
  return sql`
      SELECT c.claim_id        AS "claimId",
             c.claim_number    AS "claimNumber",
             c.organization_id AS "organizationId",
             c.is_anonymous    AS "isAnonymous",
             c.claim_type      AS "claimType",
             c.status,
             c.priority,
             c.incident_date   AS "incidentDate",
             c.location,
             c.description,
             c.desired_outcome AS "desiredOutcome",
             c.attachments,
             c.witnesses_present AS "witnessesPresent",
             c.witness_details AS "witnessDetails",
             c.filed_date      AS "filedDate",
             c.created_at      AS "createdAt",
             c.updated_at      AS "updatedAt",
             c.assigned_to     AS "assignedTo",
             c.assigned_at     AS "assignedAt",
             c.ai_score        AS "aiScore",
             c.ai_analysis     AS "aiAnalysis",
             c.merit_confidence  AS "meritConfidence",
             c.precedent_match   AS "precedentMatch",
             c.complexity_score  AS "complexityScore",
             c.claim_amount      AS "claimAmount",
             c.settlement_amount AS "settlementAmount",
             c.legal_costs       AS "legalCosts",
             c.court_costs       AS "courtCosts",
             c.resolution_outcome AS "resolutionOutcome",
             ${claimFormalContinuationSql()},
             c.resolved_at       AS "resolvedAt",
             c.progress,
             ${claimIdentitySelect(actor, true)}
      FROM claims c
      LEFT JOIN organization_members m
        ON m.user_id = c.member_id
       AND m.organization_id::text = c.organization_id::text
      WHERE c.claim_id::text = ${reference}
        AND c.organization_id = ${actor.organizationId}::uuid
      LIMIT 1
    `
}
