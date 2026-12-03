/**
 * GET /api/cases/{caseId}/procedure — the grievance's procedural binding, facts (voided ones kept as history), reviewable
 *     exceptions and procedurally calculated deadlines
 * PUT /api/cases/{caseId}/procedure — record the facts rule selection reads (regime, procedural route, employer, bargaining
 *     group, classification, matter category, reference day, human determinations); supersedes the prior binding
 *
 * No role floor: the authority kernel decides per grievance (case:read_internal to read, case:transition to record).
 * A grievance the caller cannot read answers 404.
 */
import { withApi, ApiError, zUUID } from '@/lib/api/framework';
import { ProcedureBindingInputSchema } from '@/lib/procedural-rules/definition-schema';
import { readGrievanceProcedure, recordProcedureBinding } from '@/lib/procedural-rules/grievance-procedure';
import { hasMinRole } from '@/lib/api-auth-guard';
import { PROCEDURAL_RULES_READ_MIN_ROLE, PROCEDURAL_ENTITLEMENT } from '@/lib/procedural-rules/route-support';

export const dynamic = 'force-dynamic';

export const GET = withApi(
  {
    auth: { required: true },
    entitlement: PROCEDURAL_ENTITLEMENT,
    openapi: { tags: ['Cases'], summary: 'Read the procedural record of a grievance' },
  },
  async ({ organizationId, userId, params }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required');
    if (!zUUID.safeParse(params.caseId).success) throw ApiError.notFound('Grievance');
    const record = await readGrievanceProcedure({ organizationId, userId, caseKind: 'claim' }, params.caseId);
    return { data: { ...record, permissions: { ...record.permissions, canReadRuleLibrary: await hasMinRole(PROCEDURAL_RULES_READ_MIN_ROLE) } } };
  },
);

export const PUT = withApi(
  {
    auth: { required: true },
    entitlement: PROCEDURAL_ENTITLEMENT,
    body: ProcedureBindingInputSchema,
    openapi: { tags: ['Cases'], summary: 'Record the procedural binding of a grievance' },
  },
  async ({ organizationId, userId, params, body }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required');
    if (!zUUID.safeParse(params.caseId).success) throw ApiError.notFound('Grievance');
    return { data: await recordProcedureBinding({ organizationId, userId, caseKind: 'claim' }, params.caseId, body) };
  },
);
