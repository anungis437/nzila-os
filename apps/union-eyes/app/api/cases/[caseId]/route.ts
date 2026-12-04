import { claimFormalContinuationSql } from '@/lib/cases/formal-continuation'
import { CASE_HANDLER_ROLES } from '@/lib/cases/case-role-access';
/**
 * Case detail route — GET returns case with member contact info.
 * "Cases" are claims viewed from the steward workbench perspective.
 */
import { withApi } from '@/lib/api/with-api';
import { ApiError } from '@/lib/api/errors';
import { sql } from 'drizzle-orm';
import { claims, claimPriorityEnum } from '@/db/schema/claims-schema';
import { and, eq } from 'drizzle-orm';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { getCaseActor, findReadableCase, redactCaseRow } from '@/lib/cases/case-authorization';
import { claimIdentitySelect } from '@/lib/cases/claim-identity';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { z } from 'zod';
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source';

export const dynamic = 'force-dynamic';

export const GET = withApi(
  {
    canonicalRequestScope: true,
    auth: { required: true, minRole: 'member' },
    openapi: {
      tags: ['Cases'],
      summary: 'Get case by ID',
      description: 'Returns a single case (claim) with member contact info.',
    },
  },
  async ({ params }) => {
    const id = params.caseId;

    const actor = await getCaseActor();

    const found = await withRLSContext(async (tx) => {
      const readable = await findReadableCase(tx, actor, id, false, 'case:read');
      if (!readable) return null;
      const rows = await tx.execute(sql`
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
      WHERE c.claim_id = ${readable.claimId}::uuid AND c.organization_id = ${actor.organizationId}::uuid
      LIMIT 1
    `);
      return { row: rows[0], visibility: readable.visibility };
    });
    if (!found?.row) throw ApiError.notFound('Case not found');
    // The member sees the case they filed, not the handlers' internal assessment of it.
    return redactCaseRow(found.row, found.visibility, actor.userId);
  },
);

// The canonical handler is also exported by the legacy /claims/[id] alias. Unknown
// fields must be refused together with the entire payload, never silently discarded.
const caseFieldPatch = z.object({
  priority: z.enum(claimPriorityEnum.enumValues).optional(),
  description: z.string().trim().min(1).max(50_000).optional(),
  desiredOutcome: z.string().trim().min(1).max(10_000).optional(),
  location: z.string().trim().min(1).max(1_000).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, 'At least one case field is required');
const publicCaseId = z.string().uuid();

export const PATCH = withApi(
  {
    auth: { required: true, roles: [...CASE_HANDLER_ROLES] },
    openapi: {
      tags: ['Cases'],
      summary: 'Update case',
      description: 'Partially update a case with live handler authority.',
    },
  },
  async ({ body: parsedBody, params }) => {
    // Both route parameter names are server-owned, and identify only the public claim UUID.
    const id = publicCaseId.safeParse(params.caseId ?? params.id);
    if (!id.success) throw ApiError.badRequest('A public case UUID is required');
    const fields = caseFieldPatch.safeParse(parsedBody);
    if (!fields.success) throw ApiError.badRequest('Only priority, description, desiredOutcome and location may be changed here');
    const actor = await getCaseActor();
    const updates = { ...fields.data, updatedAt: new Date() };

    const claimId = await withRLSContext(async (tx) => {
      const claim = await findReadableCase(tx, actor, id.data, true, 'case:transition');
      if (!claim) throw ApiError.notFound('Case');
      const parent = await loadProcedureParentIn(tx, actor.organizationId, claim.claimId, 'claim', true);
      if (parent.governedFormalMirror) throw ApiError.conflict('This primary phase continues in a formal grievance and is retained as recorded.');
      await tx.update(claims).set(updates).where(and(eq(claims.claimId, claim.claimId), eq(claims.organizationId, actor.organizationId)));
      await persistAtomicAudit(tx, {
        organizationId: actor.organizationId,
        userId: actor.userId,
        action: 'case.update',
        resourceType: 'claims',
        resourceId: claim.claimId,
        details: { fields: Object.keys(updates).filter((f) => f !== 'updatedAt') },
      });
      return claim.claimId;
    });

    return { updated: true, claimId, statusTransitioned: false };
  },
);
