/**
 * Grievances API — Intakes & Cases
 *
 * POST /api/grievances     — Submit an intake (member+) or create an official case (steward+)
 * GET  /api/grievances     — List grievances for the org (steward+)
 */

import { NextResponse as _NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db/db";
import { withRLSContext } from '@/lib/db/with-rls-context';
import { grievances, GrievanceStatus } from "@/db/schema/domains/claims/grievances";
import { grievanceEvents } from "@/db/schema/domains/claims/grievance-lifecycle";
import { withOrganizationAuth } from "@/lib/organization-middleware";
import { decideCaseCapabilitiesBatch } from '@/lib/authority/store/route-adapter';
import { liveDesignationExists } from '@/lib/triage/designations';
import { memberGrievanceView } from '@/lib/cases/member-grievance-view';
import { hasCaseFilingCapacity } from "@/lib/cases/case-authorization";
import { auditLog, AuditEventType } from "@/lib/audit-logger";
import { persistAtomicAudit } from "@/lib/audit/atomic-audit";
import { emitCapeAuditEvent, CAPE_AUDIT_EVENTS } from "@/lib/audit/cape-audit-events";
import {
  ErrorCode,
  standardErrorResponse,
  standardSuccessResponse,
} from "@/lib/api/standardized-responses";
import { eq, desc, inArray, and, type SQL } from "drizzle-orm";
import { grievanceRelationshipScope, unassignedIntakeTriageScope } from '@/lib/services/grievance-read-scope';
import { requireEntitlement } from '@/services/platform-economics/entitlement-guard';
import { buildUnionEvidencePack } from '@/lib/evidence';
import { settleUnionEvidencePack } from '@/lib/evidence-settlement';
import { trackPilotEvent } from '@/lib/services/pilot-tracking';
import { ProcedureBindingInputSchema } from '@/lib/procedural-rules/definition-schema';
import { recordProcedureBindingIn } from '@/lib/procedural-rules/grievance-procedure';
import { prepareGrievanceWorkflowIn, type CaseProcedurePreparation } from '@/lib/procedural-rules/case-workflow';
import { ApiError } from '@/lib/api/errors';
import { randomBytes } from 'crypto';

// ── Validation ──────────────────────────────────────────────────────────────

const createGrievanceSchema = z.object({
  type: z.enum([
    "individual", "group", "policy", "contract", "harassment",
    "discrimination", "safety", "seniority", "discipline", "termination", "other",
  ]),
  title: z.string().min(5).max(500),
  description: z.string().min(10),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  employerId: z.guid().optional(),
  contractId: z.guid().optional(),
  category: z.string().optional(),

  // Member details (from intake form)
  grievantName: z.string().max(255).optional(),
  grievantEmail: z.string().email().max(255).optional(),
  memberPhone: z.string().max(50).optional(),
  memberNumber: z.string().max(100).optional(),
  localChapter: z.string().max(255).optional(),

  // Employer / workplace details
  employerName: z.string().max(255).optional(),
  workplaceName: z.string().max(255).optional(),
  department: z.string().max(255).optional(),
  branch: z.string().max(255).optional(),
  supervisorName: z.string().max(255).optional(),
  incidentLocation: z.string().max(500).optional(),

  // CBA reference
  cbaArticle: z.string().max(100).optional(),
  cbaSection: z.string().max(100).optional(),

  // Dates
  incidentDate: z.string().datetime({ offset: true }).optional()
    .or(z.string().date().optional()),

  // Desired outcome
  desiredOutcome: z.string().optional(),

  // Sensitivity flags
  workplaceSafetyFlag: z.boolean().optional(),
  harassmentFlag: z.boolean().optional(),
  discriminationFlag: z.boolean().optional(),
  accommodationFlag: z.boolean().optional(),

  /**
   * If true, the caller is a steward+ creating an official case directly.
   * If false/absent, this is a member intake submission — no official case
   * is created until a rep converts it.
   */
  createOfficialCase: z.boolean().optional(),
  /** Save a staff preparation before collecting procedure facts and required filing approvals. */
  prepareForFiling: z.boolean().optional(),
  sourceIntakeId: z.guid().optional(),
  procedureBinding: ProcedureBindingInputSchema.optional(),
});

// ── POST ────────────────────────────────────────────────────────────────────

export const POST = withOrganizationAuth(async (request, context) => {
  const { organizationId, userId } = context;
  await requireEntitlement(organizationId, 'grievance_case_suite');

  try {
    const body = await request.json();
    const parsed = createGrievanceSchema.safeParse(body);
    if (!parsed.success) {
      return standardErrorResponse(ErrorCode.VALIDATION_ERROR, "Invalid input", parsed.error.flatten());
    }

    const data = parsed.data;
    const isOfficialCase = data.createOfficialCase === true;
    if (!isOfficialCase && !(await hasCaseFilingCapacity({ userId, organizationId }, 'member'))) {
      return standardErrorResponse(ErrorCode.FORBIDDEN, 'Active member filing capacity required');
    }

    // ── Authority gate ──────────────────────────────────────
    // Only steward+ can create official cases.
    // Members can only submit intakes (status = "draft").
    if (isOfficialCase) {
      // Opening an official case is a staff capacity on the canonical membership, not a role rank.
      const isSteward = await hasCaseFilingCapacity({ userId, organizationId }, "handler");
      if (!isSteward) {
        await auditLog({
          eventType: AuditEventType.AUTHORITY_VIOLATION,
          userId,
          organizationId,
          resource: "grievances",
          action: "create_official_case",
          details: { reason: "Member attempted to create official case" },
        });
        return standardErrorResponse(
          ErrorCode.FORBIDDEN,
          "Only a steward or LRO can create an official case. Submit an intake instead.",
        );
      }
    }

    if (!isOfficialCase && (data.procedureBinding || data.prepareForFiling)) return standardErrorResponse(ErrorCode.FORBIDDEN, 'Only an authorized case handler records procedural applicability.');
    // Consent and adopted policy approvals must exist before filing. Staff can create a preparation record first.
    const initialStatus = isOfficialCase && !data.prepareForFiling && data.type !== 'group' && data.type !== 'policy' ? 'filed' : 'draft';

    const grievance = await withRLSContext(async (tx) => {
      // Collision-safe grievance number: timestamp + 6-char random hex
      const grievanceNumber = `GRV-${Date.now()}-${randomBytes(3).toString('hex')}`;

      // Derive boolean flags from the grievance type / sensitivity flags
      const isGroupGrievance = data.type === "group";
      const isConfidential = !!(data.harassmentFlag || data.discriminationFlag);

      const [g] = await tx
        .insert(grievances)
        .values({
          grievanceNumber,
          type: data.type,
          title: data.title,
          description: data.description,
          priority: isOfficialCase ? (data.priority ?? "medium") : "low",
          status: initialStatus,
          employerId: data.employerId ?? null,
          cbaId: data.contractId ?? null,
          organizationId,
          createdBy: userId,
          filedDate: initialStatus === 'filed' ? new Date() : null,

          // Member details
          // The authenticated intake submitter is the represented member; never infer this identity from supplied contact details.
          representedMemberUserId: !isOfficialCase ? userId : null,
          grievantName: data.grievantName ?? null,
          grievantEmail: data.grievantEmail ?? null,

          // Employer / workplace details
          employerName: data.employerName ?? null,
          workplaceName: data.workplaceName ?? null,

          // CBA reference
          cbaArticle: data.cbaArticle ?? null,
          cbaSection: data.cbaSection ?? null,

          // Dates
          incidentDate: data.incidentDate ? new Date(data.incidentDate) : null,

          // Outcome
          desiredOutcome: data.desiredOutcome ?? null,

          // Derived flags
          isGroupGrievance,
          isConfidential,
        })
        .returning();

      if (data.procedureBinding) await recordProcedureBindingIn(tx, { userId, organizationId }, g.id, data.procedureBinding);
      let procedure: CaseProcedurePreparation | undefined;
      if (initialStatus === 'filed') {
        procedure = await prepareGrievanceWorkflowIn(tx, { userId, organizationId }, { ...g, status: 'draft' }, initialStatus);
        if (!procedure.allowed) throw ApiError.conflict('Procedural calculation requires review before filing.', { code: 'procedural_review_required' });
      }

      // Emit lifecycle event
      const eventType = isOfficialCase ? "created" : "intake_submitted";
      const notes = isOfficialCase
        ? `Official case created: ${data.title}`
        : `Intake submitted by member: ${data.title}`;

      await tx.insert(grievanceEvents).values({
        grievanceId: g.id,
        eventType,
        actorUserId: userId,
        notes,
      });

      // The case or intake, its first event and its audit record commit together.
      await persistAtomicAudit(tx, {
        organizationId,
        userId,
        action: isOfficialCase ? 'grievance.create_official_case' : 'grievance.submit_intake',
        resourceType: 'grievances',
        resourceId: g.id,
        details: {
          grievanceNumber: g.grievanceNumber,
          type: data.type,
          status: initialStatus,
          priority: g.priority,
          sourceIntakeId: data.sourceIntakeId,
          procedure: procedure ? { mode: procedure.mode, ruleSet: procedure.ruleSet ?? null, stages: procedure.stages ?? null } : null,
        },
      });

      const evidenceAction = initialStatus === 'filed' ? 'GRIEVANCE_FILED' : isOfficialCase ? 'GRIEVANCE_PREPARATION_CREATED' : 'INTAKE_SUBMITTED';
      // Evidence failure rolls this mutation back even though the handler translates errors into HTTP responses.
      await settleUnionEvidencePack(buildUnionEvidencePack({
        actionType: evidenceAction,
        orgId: organizationId,
        actorId: userId,
        artifacts: [{ type: 'grievance', data: { grievanceId: g.id, grievanceNumber: g.grievanceNumber, type: data.type } }],
      }), evidenceAction);

      return g;
    });

    // CAPE audit event
    await emitCapeAuditEvent({
      eventType: CAPE_AUDIT_EVENTS.GRIEVANCE_SUBMITTED,
      userId,
      organizationId,
      resource: "grievances",
      resourceId: grievance.id,
      details: { grievanceNumber: grievance.grievanceNumber, type: data.type },
    });



    if (isOfficialCase) {
      await trackPilotEvent({
        userId,
        organizationId,
        sessionId: `server:${grievance.id}`,
        eventType: 'case_created',
        metadata: {
          grievanceId: grievance.id,
          grievanceNumber: grievance.grievanceNumber,
          source: 'grievances_api',
        },
      });

      await trackPilotEvent({
        userId,
        organizationId,
        sessionId: `server:${grievance.id}`,
        eventType: 'active_user',
        metadata: {
          action: 'case_created',
          source: 'grievances_api',
        },
      });
    }

    return standardSuccessResponse(grievance);
  } catch (_error) {
    if (_error instanceof ApiError) return standardErrorResponse(_error.code, _error.message, _error.details);
    return standardErrorResponse(ErrorCode.INTERNAL_ERROR, "Failed to create grievance");
  }
});

// ── GET ─────────────────────────────────────────────────────────────────────

export const GET = withOrganizationAuth(async (request, context) => {
  const { organizationId, userId } = context;
  await requireEntitlement(organizationId, 'grievance_case_suite');

  try {
    const canAccess = await hasCaseFilingCapacity({ userId, organizationId }, "handler");
    if (!canAccess) {
      return standardErrorResponse(ErrorCode.FORBIDDEN, "Requires steward role or above");
    }

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status");

    const ACTIVE_STATUSES = ['filed', 'acknowledged', 'investigating', 'response_due', 'response_received', 'escalated', 'mediation', 'arbitration'] as const;
    const INTAKE_STATUSES = ['draft'] as const;

    // Push status filter to DB layer to avoid loading unbounded result sets into memory.
    // Safety limit of 500: steward workbenches don't need more; paginate at API level if needed.
    let statusFilter: SQL | undefined;
    if (status === 'active') {
      statusFilter = inArray(grievances.status, ACTIVE_STATUSES);
    } else if (status === 'intakes') {
      statusFilter = inArray(grievances.status, INTAKE_STATUSES);
    } else if (status) {
      statusFilter = eq(grievances.status, status as GrievanceStatus);
    }
    const scoped = (...extra: (SQL | undefined)[]) =>
      and(eq(grievances.organizationId, organizationId), statusFilter, ...extra);

    // Seniority does not open case files. Full records are limited to matters this user created, owns,
    // or holds an active unexpired case-access grant for.
    const relationship = grievanceRelationshipScope(userId);

    const { owned, triage } = await withRLSContext({ organizationId }, async (tx) => {
      const ownedRows = await db
        .select()
        .from(grievances)
        .where(scoped(relationship))
        .orderBy(desc(grievances.createdAt))
        .limit(500);

      // Unassigned, non-confidential intakes are visible as triage metadata only (no narrative,
      // member identity or employer detail) so the intake queue can be worked without opening files.
      const triageRows = await db
        .select({
          id: grievances.id,
          grievanceNumber: grievances.grievanceNumber,
          type: grievances.type,
          status: grievances.status,
          priority: grievances.priority,
          createdAt: grievances.createdAt,
        })
        .from(grievances)
        .where(scoped(unassignedIntakeTriageScope(),liveDesignationExists({userId,organizationId},'cases')))
        .orderBy(desc(grievances.createdAt))
        .limit(200);

      const decisions = await decideCaseCapabilitiesBatch(tx, { userId, organizationId, caseIds: ownedRows.map(row => row.id) });
      const owned = ownedRows.flatMap<Record<string,unknown> & {id:string;accessScope:'case'|'member_visible'}>(row => {
        const read = decisions.get(row.id)?.['case:read'];
        if(read?.effect !== 'allow')return [];
        return read.scope.visibility === 'internal' ? [{...row,accessScope:'case' as const}] :
          [{...memberGrievanceView(row),id:row.id,accessScope:'member_visible' as const}];
      });
      return { owned, triage: triageRows };
    });

    const ownedIds = new Set(owned.map((row) => row.id));
    const visible = [
      ...owned,
      ...triage
        .filter((row) => !ownedIds.has(row.id))
        .map((row) => ({ ...row, accessScope: 'intake_triage' as const })),
    ];

    return standardSuccessResponse(visible);
  } catch (_error) {
    return standardErrorResponse(ErrorCode.INTERNAL_ERROR, "Failed to list grievances");
  }
});
