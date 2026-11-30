import { sql,type SQL } from 'drizzle-orm'
import { formalContinuationReadJoins } from './formal-continuation-read'

/** Aggregate classification, never an authorization predicate or a source of record links. */
export const formalMatterPhaseSql = (status: SQL) => sql`CASE
  WHEN ${status}::text IN ('draft','new','filed','acknowledged','investigating','response_due','response_received','escalated','mediation','arbitration') THEN 'active'
  WHEN ${status}::text IN ('settled','withdrawn','denied','closed','converted','closed_no_case') THEN 'resolved'
  ELSE 'unknown' END`

/**
 * Organization caseload aggregate only, after the existing organization-specific aggregate authority gate.
 * Includes primary claims and distinct formal grievances. A coherent governed continuation is one matter;
 * arbitrary same UUID or metadata does not deduplicate another source. No grants or record links are returned.
 */
export const organizationCaseMatterRows = (organizationId: string) => sql`(
  SELECT c.claim_id AS id,'claim'::text AS source_kind,c.organization_id,c.created_at,
    CASE WHEN c.resolution_outcome='escalated_to_grievance' THEN
      CASE WHEN continuation."formalGrievanceId" IS NULL THEN 'continuation_unverified'
        ELSE continuation_formal.status::text END
      ELSE c.status::text END AS status,
    CASE WHEN c.resolution_outcome='escalated_to_grievance' THEN
      CASE WHEN continuation."formalGrievanceId" IS NULL THEN 'unknown'
        ELSE ${formalMatterPhaseSql(sql`continuation_formal.status`)} END
      WHEN c.status::text IN ('submitted','under_review','assigned','investigation','pending_documentation') THEN 'active'
      WHEN c.status::text IN ('resolved','closed','rejected','denied') THEN 'resolved'
      ELSE 'unknown' END AS phase,
    CASE WHEN c.resolution_outcome='escalated_to_grievance' THEN coalesce(continuation_formal.resolved_at,continuation_formal.closed_at)
      ELSE coalesce(c.resolved_at,c.closed_at) END AS resolved_at
  FROM claims c ${formalContinuationReadJoins()}
  WHERE c.organization_id=${organizationId}::uuid
    AND (continuation_formal.id IS NULL OR continuation_formal.demo_seed_id IS NULL)
  UNION ALL
  SELECT g.id,'grievance'::text,g.organization_id,g.created_at,g.status::text,
    ${formalMatterPhaseSql(sql`g.status`)} AS phase,coalesce(g.resolved_at,g.closed_at)
  FROM grievances g WHERE g.organization_id=${organizationId}::uuid AND g.demo_seed_id IS NULL
    AND NOT EXISTS(SELECT 1 FROM claims c ${formalContinuationReadJoins()}
      WHERE c.organization_id=g.organization_id AND c.claim_id=g.id AND continuation."formalGrievanceId"=g.id::text)
) case_matters`

/** A claims-declared target retains primary origin; only actual final closure contributes a duration. */
export const primaryMatterResolutionMetricSql = (organizationId: string,start: Date,end: Date) => sql`SELECT
  count(*)::int AS resolved_count,avg(EXTRACT(EPOCH FROM (resolved_at-created_at))/86400)::float8 AS avg_days
  FROM ${organizationCaseMatterRows(organizationId)}
  WHERE source_kind='claim' AND phase='resolved' AND resolved_at>=created_at
    AND resolved_at>=${start.toISOString()}::timestamptz AND resolved_at<=${end.toISOString()}::timestamptz`
