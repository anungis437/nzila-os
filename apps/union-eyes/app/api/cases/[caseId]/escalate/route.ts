import { currentStateContextEnabled } from '@/lib/auth/canonical-bootstrap';
import { canonicalNarProofAdapter, createCanonicalNarProofAdapter } from '@/lib/audit/canonical-nar-proof';
import { currentBinding, transferPrimaryProcedureIn } from '@/lib/procedural-rules/grievance-procedure';
import { FACT_KINDS, ProcedureBindingInputSchema, type FactKind } from '@/lib/procedural-rules/definition-schema';
import { prepareGrievanceWorkflowIn } from '@/lib/procedural-rules/case-workflow';
import { CASE_HANDLER_ROLES } from '@/lib/cases/case-role-access';
/**
 * POST /api/cases/[caseId]/escalate
 *
 * Escalate a claim to a formal grievance — creates a linked grievance record
 * and marks the claim as resolved/escalated.
 */

import { NextResponse } from 'next/server';
import { createPlatformNarProofAdapter } from '@/lib/audit/platform-nar-proof';
import { z } from 'zod';
import { withApi } from '@/lib/api/framework';
import { claims } from '@/db/schema';
import { grievances } from '@/db/schema/domains/claims/grievances';
import { grievanceEvents } from '@/db/schema/domains/claims/grievance-lifecycle';
import { eq, and } from 'drizzle-orm';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { completePrimaryFormalizationIn } from '@/lib/cases/formalization';
import { enforceDecision, type DecisionProofAdapter } from '@nzila/decision-core';
import { drizzleExecutor,kernelDeps } from '@/lib/authority/store/route-adapter';
import { ensureCaseAuthorityScope,bindCaseGrievanceMirror } from '@/lib/authority/store/case-scope';
import { getCaseActor, findReadableCase } from '@/lib/cases/case-authorization';

export const dynamic = 'force-dynamic';

const narProofAdapter = createPlatformNarProofAdapter();

/** Map claim types to grievance types */
const claimTypeToGrievanceType: Record<string, string> = {
  grievance_discipline: 'discipline',
  grievance_pay: 'individual',
  grievance_schedule: 'individual',
  grievance_benefits: 'individual',
  grievance_leave: 'individual',
  workplace_safety: 'safety',
  discrimination_age: 'discrimination',
  discrimination_gender: 'discrimination',
  discrimination_race: 'discrimination',
  discrimination_disability: 'discrimination',
  discrimination_other: 'discrimination',
  harassment_sexual: 'harassment',
  harassment_workplace: 'harassment',
  harassment_verbal: 'harassment',
  harassment_physical: 'harassment',
  wage_dispute: 'contract',
  contract_dispute: 'contract',
  retaliation: 'discipline',
  wrongful_termination: 'termination',
  other: 'other',
};

class EscalationRefused extends Error {}

const escalateSchema = z.object({
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  notes: z.string().max(2000).optional(),
  cbaArticle: z.string().max(100).optional(),
  agreementId: z.string().uuid().optional(),
  prepareForFiling: z.boolean().optional().default(false),
  procedureBinding: ProcedureBindingInputSchema.optional(),
  procedureFacts: z.array(z.object({ kind: z.enum(FACT_KINDS as [FactKind, ...FactKind[]]), payload: z.record(z.string(), z.unknown()) }).strict()).max(200).optional(),
});

export const POST = withApi(
  {
    auth: { required: true, roles: [...CASE_HANDLER_ROLES] },
    entitlement: 'grievance_case_suite',
    openapi: {
      tags: ['Cases'],
      summary: 'Escalate a claim to a formal grievance',
      description:
        'Creates a linked grievance record from an existing claim and marks the claim as resolved.',
    },
  },
  async (ctx) => {
    const caseId = ctx.params.caseId;
    if (!caseId) {
      return NextResponse.json(
        { success: false, error: 'Missing case ID' },
        { status: 400 },
      );
    }

    const body = await ctx.request.json();
    const parsed = escalateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: 'Invalid input', details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    if (!ctx.organizationId) {
      return NextResponse.json(
        { success: false, error: 'Organization context required' },
        { status: 403 },
      );
    }

    const actor = await getCaseActor();
    // The kernel decides the caller may move this case before any decision proof or write.
    const claim = await withRLSContext(async (tx) => {
      const readable = await findReadableCase(tx, actor, caseId, false, 'case:transition');
      if (!readable) return null;
      const [row] = await tx
        .select()
        .from(claims)
        .where(and(eq(claims.claimId, readable.claimId), eq(claims.organizationId, actor.organizationId)))
        .limit(1);
      return row ?? null;
    });

    if (!claim) {
      return NextResponse.json(
        { success: false, error: 'Claim not found' },
        { status: 404 },
      );
    }

    if (claim.status === 'resolved' || claim.status === 'closed') {
      return NextResponse.json(
        { success: false, error: 'Claim is already resolved or closed' },
        { status: 400 },
      );
    }

    const { priority, notes, cbaArticle, agreementId, prepareForFiling, procedureBinding, procedureFacts } = parsed.data;
    const grievanceType = claimTypeToGrievanceType[claim.claimType ?? 'other'] ?? 'other';
    const orgId = claim.organizationId ?? ctx.organizationId ?? '';

    const decideEscalation = (resourceId: string, proofAdapter: DecisionProofAdapter) => enforceDecision({
      decisionType: 'union.case.escalated',
      organizationId: orgId,
      resourceId,
      actor: {
        id: actor.userId,
        type: 'user',
        role: actor.role,
        authorityScope: ['case:escalate'],
      },
      authorityScope: ['case:escalate'],
      input: {
        caseId: resourceId,
        reason: notes ?? 'escalated_to_grievance',
      },
      policy: {
        id: 'labour.case.escalation',
        version: '1.0.0',
        domain: 'labour',
      },
      actionType: 'case:escalate',
      proofAdapter,
      emitAuditPayload: true,
    });
    const preflightDecision = await decideEscalation(claim.claimId, currentStateContextEnabled() ? canonicalNarProofAdapter : narProofAdapter);

    if (!preflightDecision.allowed) {
      return NextResponse.json(
        { success: false, error: 'Decision validation failed', decision: preflightDecision.decision },
        { status: 422 },
      );
    }

    // Create the grievance
    // A refused case transition must undo the grievance and its event, so the work throws to roll the transaction back.
    const escalateInTransaction = async () => {
    return withRLSContext(async (tx) => {
      const readable = await findReadableCase(tx,actor,caseId,true,'case:transition');
      if(!readable)throw new EscalationRefused('The case is no longer available for escalation.');
      const [lockedClaim]=await tx.select().from(claims).where(and(eq(claims.claimId,readable.claimId),eq(claims.organizationId,actor.organizationId))).limit(1).for('update');
      if(!lockedClaim || ['resolved','closed'].includes(lockedClaim.status))throw new EscalationRefused('The case already changed state. Reload before escalating.');
      const [existing]=await tx.select({id:grievances.id}).from(grievances).where(eq(grievances.id,lockedClaim.claimId)).limit(1);
      if(existing)throw new EscalationRefused('A grievance already uses this case identity. Reconcile it before escalating.');
      // The canonical parent stays the original claim. This empty binding grants no
      // jurisdiction or party powers and cannot overwrite an adopted scope.
      await ensureCaseAuthorityScope(drizzleExecutor(tx),kernelDeps,{organizationId:actor.organizationId,caseId:lockedClaim.claimId,actorUserId:actor.userId});
      const primaryBinding = await currentBinding(tx, { ...actor, caseKind: 'claim' }, lockedClaim.claimId);
      const [g] = await tx
        .insert(grievances)
        .values({
          id: lockedClaim.claimId,
          grievanceNumber: `GRV-${Date.now()}-${crypto.randomUUID().slice(0,8)}`,
          type: grievanceType as 'individual',
          title: lockedClaim.description?.substring(0, 500) ?? 'Escalated from case queue',
          description: lockedClaim.description ?? '',
          priority: (priority ?? lockedClaim.priority ?? 'medium') as 'medium',
          status: 'draft',
          cbaId: agreementId ?? procedureBinding?.agreementId ?? primaryBinding?.agreement_id ?? null,
          representedMemberUserId: lockedClaim.memberId,
          incidentDate: lockedClaim.incidentDate,
          filedDate: null,
          cbaArticle: cbaArticle ?? undefined,
          organizationId: orgId,
          createdBy: actor.userId,
          relatedGrievanceIds: undefined,
        })
        .returning();

      await bindCaseGrievanceMirror(drizzleExecutor(tx),kernelDeps,{organizationId:actor.organizationId,caseId:lockedClaim.claimId,actorUserId:actor.userId});

      // Store the link in the claim's metadata
      const existingMeta = (lockedClaim.metadata as Record<string, unknown>) ?? {};
      await tx
        .update(claims)
        .set({
          resolutionOutcome: 'escalated_to_grievance',
          updatedAt: new Date(),
          metadata: {
            ...existingMeta,
            escalatedGrievanceId: g.id,
            escalatedGrievanceNumber: g.grievanceNumber,
            escalationKernelIdentity: lockedClaim.claimId,
          },
        })
        .where(and(eq(claims.claimId, lockedClaim.claimId), eq(claims.organizationId, orgId)));

      await transferPrimaryProcedureIn(tx, actor, lockedClaim.claimId, procedureBinding, procedureFacts ?? []);
      if (!prepareForFiling) {
        const prepared = await prepareGrievanceWorkflowIn(tx, actor, { id: g.id, status: 'draft', type: g.type, isGroupGrievance: g.isGroupGrievance }, 'filed');
        if (!prepared.allowed) throw new EscalationRefused('The formal grievance requires procedural review before filing. Prepare a draft to retain evidence for review.');
        await tx.update(grievances).set({ status: 'filed', filedDate: new Date(), updatedAt: new Date() }).where(and(eq(grievances.id,g.id),eq(grievances.organizationId,orgId)));
        g.status = 'filed';
        await tx.insert(grievanceEvents).values({ grievanceId:g.id,eventType:'status_changed',actorUserId:actor.userId,notes:'Status changed: draft → filed' });
        await persistAtomicAudit(tx,{organizationId:orgId,userId:actor.userId,action:'grievance.status_change',resourceType:'grievances',resourceId:g.id,details:{previousState:{status:'draft'},newState:{status:'filed'},purpose:'governed_primary_formal_referral'}});
      }

      // Insert lifecycle event
      await tx.insert(grievanceEvents).values({
        grievanceId: g.id,
        eventType: 'created',
        actorUserId: actor.userId,
        notes: `Escalated from case ${lockedClaim.claimNumber ?? caseId}.`,
      });

      await completePrimaryFormalizationIn(tx, actor, lockedClaim.claimId);

      // The grievance, the claim's resolution and the audit record commit together.
      await persistAtomicAudit(tx, {
        organizationId: orgId,
        userId: actor.userId,
        action: 'case.escalate_to_grievance',
        resourceType: 'claims',
        resourceId: lockedClaim.claimId,
        details: {
          claimNumber: lockedClaim.claimNumber,
          grievanceId: g.id,
          grievanceNumber: g.grievanceNumber,
          kernelIdentity: lockedClaim.claimId,
          reason: notes ?? null,
        },
      });

      const canonicalDecision = currentStateContextEnabled() ? await decideEscalation(lockedClaim.claimId, createCanonicalNarProofAdapter(tx)) : null;
      if (canonicalDecision && !canonicalDecision.allowed) throw new EscalationRefused('The escalation decision proof was refused.');
      return { success: true as const, grievance: g, canonicalDecision };
    });
    }

    let escalationResult: Awaited<ReturnType<typeof escalateInTransaction>>;
    try {
      escalationResult = await escalateInTransaction();
    } catch (error) {
      if (error instanceof EscalationRefused) {
        return NextResponse.json({ success: false, error: error.message }, { status: 422 });
      }
      throw error;
    }

    const grievance = escalationResult.grievance;

    const recordedDecision = escalationResult.canonicalDecision ?? await decideEscalation(claim.claimId, narProofAdapter);

    return {
      claim: { claimId: claim.claimId, status: 'resolved', resolutionOutcome: 'escalated_to_grievance' },
      grievance: {
        id: grievance.id,
        grievanceNumber: grievance.grievanceNumber,
        status: grievance.status,
        type: grievance.type,
      },
      decision: recordedDecision.decision,
    };
  },
);
