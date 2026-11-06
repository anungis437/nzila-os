// cognition-governance-ci: allow-route-bypass — Per-interview governance metadata.
/**
 * PATCH /api/exit-interviews/[id]/governance
 *
 * Updates the sensitivity classification of an exit interview, or records the withdrawal of the retiree's consent.
 * Consent is the retiring employee's to give: this route refuses to record a grant (409) and only records a withdrawal,
 * which also takes the interview's knowledge-base copy out of service in the same transaction. A reclassification to a level that is
 * never indexed does the same. Taking the copy out of service deactivates it and erases its embedding. All changes are audit-logged.
 *
 * Raising the sensitivity applies at once. Lowering it widens who may read the interview, so it is recorded as a pending review request
 * and not applied; a reviewer other than the requester, holding reclassification reviewer authority, decides it (reclassificationReview).
 * No reviewer authority has been designated, so a decision is refused (403) and the request stays pending
 * (lib/knowledge-transfer/governance/reclassification-review.ts). The interview row is read under a row lock inside the transaction, so the
 * previous values recorded with a change are the ones the change replaced.
 *
 * Access: admin+
 */

import { and, eq, or } from 'drizzle-orm';
import { z } from 'zod';
import { withApi, ApiError } from '@/lib/api/framework';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { exitInterviews, exitInterviewEvents, knowledgeBase } from '@/db/schema';
import { SENSITIVITY_LEVELS } from '@/lib/knowledge-transfer/governance/consent-controls';
import { eraseKnowledgeBaseEmbeddings } from '@/lib/ai/knowledge-base-embeddings';
import {
  isLoweringReclassification,
  resolveReclassificationReviewer,
  RECLASSIFICATION_DECIDED,
  RECLASSIFICATION_REQUESTED,
} from '@/lib/knowledge-transfer/governance/reclassification-review';

export const dynamic = 'force-dynamic';

const governanceSchema = z.object({
  sensitivityLevel: z
    .enum(['public_internal', 'restricted', 'privileged', 'legal_sensitive', 'executive_confidential'])
    .optional(),
  consentGranted: z.boolean().optional(),
  consentNotes: z.string().max(1000).optional(),
  // A reviewer's decision on a pending lowering. It is the whole request: it cannot be combined with another change.
  reclassificationReview: z.object({
    requestEventId: z.guid(),
    decision: z.enum(['approve', 'reject']),
    notes: z.string().max(1000).optional(),
  }).strict().optional(),
}).strict();

type GovernanceBody = z.infer<typeof governanceSchema>;


export const PATCH = withApi(
  {
    rlsOrgContext: true,
    auth: { required: true, minRole: 'admin' },
    entitlement: 'union_knowledge_suite',
    body: governanceSchema,
    openapi: {
      tags: ['Knowledge Transfer'],
      summary: 'Update governance controls',
      description: 'Updates sensitivity classification and retiree consent status. Audit-logged.',
    },
  },
  async ({ params, body, organizationId, userId }) => {
    if (body?.reclassificationReview) {
      if (body.sensitivityLevel || body.consentGranted !== undefined) {
        throw ApiError.badRequest('A reclassification review decision cannot be combined with another governance change');
      }
      return decideReclassification(params.id, organizationId!, userId!, body.reclassificationReview);
    }
    if (!body?.sensitivityLevel && body?.consentGranted === undefined) {
      throw ApiError.badRequest('At least one governance field must be provided');
    }

    const now = new Date();

    // The classification or consent change, its event and its audit record commit together. The row is read and locked here, so the
    // previous values recorded below are the ones this change replaced.
    const result = await withRLSContext({ organizationId: organizationId! }, async (tx) => {
      const existing = await lockInterview(tx, params.id, organizationId!);
      if (!existing) throw ApiError.notFound('Exit interview');

      // Retiree consent is not created by an administrator's checkbox or note. There is no verified record of the retiring
      // employee's own instruction to check here, so a grant is refused and nothing is written. Withdrawal stays available.
      if (body?.consentGranted === true) {
        throw ApiError.conflict('Retiree consent cannot be granted through this route; no consent was recorded');
      }

      const updates: Record<string, unknown> = { updatedAt: now, updatedBy: userId };
      // A lowering is a request for review, never applied by the administrator who asks for it.
      const lowering = Boolean(body?.sensitivityLevel) && isLoweringReclassification(existing.sensitivityLevel, body!.sensitivityLevel!);
      if (body?.sensitivityLevel && !lowering) updates.sensitivityLevel = body.sensitivityLevel;
      if (body?.consentGranted === false) {
        updates.consentGranted = false;
        updates.consentGrantedAt = null;
        updates.consentGrantedBy = null;
      }

      let pendingReview: { requestEventId: string; requestedLevel: string; currentLevel: string } | null = null;
      if (lowering) {
        const [request] = await tx.insert(exitInterviewEvents).values({
          interviewId: params.id,
          organizationId: organizationId!,
          eventType: 'governance_updated',
          actorUserId: userId!,
          notes: body?.consentNotes ?? 'Reclassification to a less restrictive level requested; pending review',
          payload: {
            kind: RECLASSIFICATION_REQUESTED,
            fromLevel: existing.sensitivityLevel,
            requestedLevel: body!.sensitivityLevel,
            requestedBy: userId,
          },
        }).returning({ id: exitInterviewEvents.id });
        await persistAtomicAudit(tx, {
          organizationId: organizationId!,
          userId: userId!,
          action: 'exit_interview.reclassification_review_requested',
          resourceType: 'exit_interviews',
          resourceId: params.id,
          details: { requestEventId: request.id, fromLevel: existing.sensitivityLevel, requestedLevel: body!.sensitivityLevel },
        });
        pendingReview = { requestEventId: request.id, requestedLevel: body!.sensitivityLevel!, currentLevel: existing.sensitivityLevel };
        // Nothing else was asked for: the interview itself is unchanged.
        if (body?.consentGranted === undefined) return { row: existing, pendingReview };
      }

      const row = await applyGovernanceChange(tx, {
        interviewId: params.id,
        organizationId: organizationId!,
        userId: userId!,
        existing,
        updates,
        notes: body?.consentNotes ?? 'Governance controls updated',
        now,
      });
      return { row, pendingReview };
    });

    return respond(result.row, result.pendingReview);
  },
);

type InterviewRow = typeof exitInterviews.$inferSelect;

async function lockInterview(tx: RLSTx, interviewId: string, organizationId: string): Promise<InterviewRow | undefined> {
  const [row] = await tx
    .select()
    .from(exitInterviews)
    .where(and(eq(exitInterviews.id, interviewId), eq(exitInterviews.organizationId, organizationId)))
    .for('update');
  return row;
}

function respond(row: InterviewRow, pendingReview: { requestEventId: string; requestedLevel: string; currentLevel: string } | null) {
  const indexingEligible = SENSITIVITY_LEVELS[row.sensitivityLevel]?.indexingAllowed && row.consentGranted;
  return {
    data: row,
    indexingEligible,
    sensitivityDescription: SENSITIVITY_LEVELS[row.sensitivityLevel]?.description,
    ...(pendingReview
      ? { reclassification: { status: 'pending_review' as const, applied: false, ...pendingReview } }
      : {}),
  };
}

/**
 * Applies a change to the interview row, takes its knowledge-base copy out of service when the interview may no longer be indexed, and
 * records the event and the audit record, all on the caller's transaction.
 */
async function applyGovernanceChange(
  tx: RLSTx,
  input: {
    interviewId: string;
    organizationId: string;
    userId: string;
    existing: InterviewRow;
    updates: Record<string, unknown>;
    notes: string;
    now: Date;
    extra?: Record<string, unknown>;
  },
): Promise<InterviewRow> {
  const { interviewId, organizationId, userId, existing, now } = input;
  const [row] = await tx
    .update(exitInterviews)
    .set(input.updates as never)
    .where(and(eq(exitInterviews.id, interviewId), eq(exitInterviews.organizationId, organizationId)))
    .returning();
  if (!row) throw ApiError.notFound('Exit interview');

  // An interview that may no longer be indexed (consent withdrawn or never recorded, or a level that is never indexed) takes its
  // knowledge-base copy out of service in the same transaction: the copy is deactivated and its embedding, a derivative of the
  // interview text, is erased. The row and its text are not deleted: retention and legal hold are decided elsewhere.
  let deactivatedKnowledgeBaseIds: string[] = [];
  let erasedEmbeddingIds: string[] = [];
  const stillIndexable = Boolean(SENSITIVITY_LEVELS[row.sensitivityLevel]?.indexingAllowed) && row.consentGranted === true;
  if (!stillIndexable) {
    const linked = [and(eq(knowledgeBase.sourceType, 'exit_interview'), eq(knowledgeBase.sourceId, row.id))];
    if (row.knowledgeBaseId) linked.push(eq(knowledgeBase.id, row.knowledgeBaseId));
    const hidden = await tx
      .update(knowledgeBase)
      .set({ isActive: false, updatedAt: now })
      .where(and(eq(knowledgeBase.organizationId, organizationId), eq(knowledgeBase.isActive, true), or(...linked)))
      .returning({ id: knowledgeBase.id });
    deactivatedKnowledgeBaseIds = hidden.map((h) => h.id);
    erasedEmbeddingIds = await eraseKnowledgeBaseEmbeddings(tx, {
      organizationId,
      sourceType: 'exit_interview',
      sourceId: row.id,
      ids: row.knowledgeBaseId ? [row.knowledgeBaseId] : [],
    });
  }

  const change = {
    previousSensitivity: existing.sensitivityLevel,
    newSensitivity: row.sensitivityLevel,
    previousConsent: existing.consentGranted,
    newConsent: row.consentGranted,
    deactivatedKnowledgeBaseIds,
    erasedEmbeddingIds,
    ...(input.extra ?? {}),
  };
  await tx.insert(exitInterviewEvents).values({
    interviewId,
    organizationId,
    eventType: 'governance_updated',
    actorUserId: userId,
    notes: input.notes,
    payload: change,
  });
  await persistAtomicAudit(tx, {
    organizationId,
    userId,
    action: 'exit_interview.governance_update',
    resourceType: 'exit_interviews',
    resourceId: interviewId,
    details: change,
  });
  return row;
}

/**
 * A reviewer's decision on a pending lowering. The reviewer must hold reclassification reviewer authority (none is designated, so this is
 * refused), must not be the requester, and the interview must still be at the level the request was made from.
 */
async function decideReclassification(
  interviewId: string,
  organizationId: string,
  userId: string,
  review: NonNullable<GovernanceBody['reclassificationReview']>,
) {
  const authority = await resolveReclassificationReviewer({ organizationId, userId });
  if (!authority.authorized) throw ApiError.forbidden(authority.reason);

  const now = new Date();
  const result = await withRLSContext({ organizationId }, async (tx) => {
    const existing = await lockInterview(tx, interviewId, organizationId);
    if (!existing) throw ApiError.notFound('Exit interview');

    const [request] = await tx
      .select()
      .from(exitInterviewEvents)
      .where(and(
        eq(exitInterviewEvents.id, review.requestEventId),
        eq(exitInterviewEvents.interviewId, interviewId),
        eq(exitInterviewEvents.organizationId, organizationId),
      ))
      .limit(1);
    const asked = request?.payload as { kind?: string; fromLevel?: string; requestedLevel?: string; requestedBy?: string } | null | undefined;
    if (!request || asked?.kind !== RECLASSIFICATION_REQUESTED) throw ApiError.notFound('Reclassification request');

    const earlier = await tx
      .select({ id: exitInterviewEvents.id, payload: exitInterviewEvents.payload })
      .from(exitInterviewEvents)
      .where(and(
        eq(exitInterviewEvents.interviewId, interviewId),
        eq(exitInterviewEvents.organizationId, organizationId),
        eq(exitInterviewEvents.eventType, 'governance_updated'),
      ));
    const decided = earlier.some((event) => {
      const payload = event.payload as { kind?: string; requestEventId?: string } | null;
      return payload?.kind === RECLASSIFICATION_DECIDED && payload.requestEventId === request.id;
    });
    if (decided) throw ApiError.conflict('The reclassification request was already decided');
    // Two people: the administrator who asked cannot be the one who approves.
    if (asked.requestedBy === userId || request.actorUserId === userId) {
      throw ApiError.forbidden('The requester of a reclassification cannot decide it');
    }
    if (existing.sensitivityLevel !== asked.fromLevel) {
      throw ApiError.conflict('The interview was reclassified after the request was made; the request is stale');
    }

    const decision = {
      kind: RECLASSIFICATION_DECIDED,
      requestEventId: request.id,
      decision: review.decision,
      reviewerAuthority: authority.basis,
      requestedBy: asked.requestedBy ?? request.actorUserId,
    };
    if (review.decision === 'reject') {
      await tx.insert(exitInterviewEvents).values({
        interviewId,
        organizationId,
        eventType: 'governance_updated',
        actorUserId: userId,
        notes: review.notes ?? 'Reclassification request rejected',
        payload: { ...decision, fromLevel: asked.fromLevel, requestedLevel: asked.requestedLevel },
      });
      await persistAtomicAudit(tx, {
        organizationId,
        userId,
        action: 'exit_interview.reclassification_review_rejected',
        resourceType: 'exit_interviews',
        resourceId: interviewId,
        details: { ...decision, fromLevel: asked.fromLevel, requestedLevel: asked.requestedLevel },
      });
      return existing;
    }
    return applyGovernanceChange(tx, {
      interviewId,
      organizationId,
      userId,
      existing,
      updates: { updatedAt: now, updatedBy: userId, sensitivityLevel: asked.requestedLevel },
      notes: review.notes ?? 'Reclassification approved on review',
      now,
      extra: decision,
    });
  });
  return respond(result, null);
}
