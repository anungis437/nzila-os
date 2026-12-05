/**
 * Semantic Knowledge Indexer
 *
 * Generates vector embeddings for published exit interview content and upserts
 * them into the knowledge_base table for RAG retrieval.
 *
 * Privacy contract:
 * - Org-scoped: embeddings are never shared cross-org
 * - Sensitivity gate: privileged, legal_sensitive and executive_confidential are SKIPPED (only levels whose
 *   SENSITIVITY_LEVELS entry allows indexing are embedded)
 * - A skip deactivates any knowledge-base copy already made from the interview
 * - Consent gate: interviews without consent_granted are SKIPPED
 * - Lineage: every kb record has sourceType='exit_interview' + sourceId=interview.id
 *
 * INV-01: All AI calls routed through @nzila/ai-sdk via getAiClient()
 */

import { ORGANIZATION_INTERNAL_KNOWLEDGE } from '@/lib/ai/knowledge-source-governance'
import { and, eq, inArray } from 'drizzle-orm';
import { exitInterviews, exitInterviewEvents, knowledgeBase } from '@/db/schema';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { performAuditedOperation } from '@/lib/audit/operation-audit';
import {
  getAiClient,
  toGatewayDataClass,
  UE_APP_KEY,
  UE_PROFILES,
  UE_SYSTEM_ORG_ID,
} from '@/lib/ai/ai-client';
import { eraseKnowledgeBaseEmbeddings, writeKnowledgeBaseEmbedding } from '@/lib/ai/knowledge-base-embeddings';
import { KNOWLEDGE_BASE_EMBEDDING, VectorSearchUnavailableError, vectorColumnReady } from '@/lib/ai/vector-readiness';
import { embeddingCache } from '@/lib/services/ai/embedding-cache';
import { logger } from '@/lib/logger';
import type { ExitInterview } from '@/db/schema';

// Sensitivity levels that bypass RAG indexing regardless of consent
const INDEXING_BLOCKED_SENSITIVITY = new Set(['privileged', 'legal_sensitive', 'executive_confidential'] as const);
// Levels that may be embedded: those SENSITIVITY_LEVELS marks indexingAllowed. Checked again when the index is written.
const INDEXING_ALLOWED_SENSITIVITY = ['public_internal', 'restricted'] as const;

async function generateEmbedding(text: string, _orgId?: string): Promise<number[]> {
  const cached = await embeddingCache.getCachedEmbedding(text, 'ai-sdk');
  if (cached) return cached;

  const ai = getAiClient();
  const result = await ai.embed({
    orgId: UE_SYSTEM_ORG_ID,
    appKey: UE_APP_KEY,
    profileKey: UE_PROFILES.EMBEDDINGS,
    input: text,
    dataClass: toGatewayDataClass('confidential'),
  });
  const embedding = result.embeddings[0];
  embeddingCache.setCachedEmbedding(text, 'ai-sdk', embedding).catch(() => {});
  return embedding;
}

/**
 * Build a single indexable text block from an interview.
 * Sections are labelled so chunk retrieval can reconstruct provenance.
 */
export function buildIndexableContent(interview: ExitInterview): string {
  const sections: string[] = [
    `# ${interview.title}`,
    `Role: ${interview.roleInUnion} | Years of service: ${interview.yearsOfService}`,
  ];

  if (interview.summary) sections.push(`## Summary\n${interview.summary}`);
  if (interview.keyLessons) sections.push(`## Key lessons\n${interview.keyLessons}`);
  if (interview.bestPractices) sections.push(`## Best practices\n${interview.bestPractices}`);
  if (interview.bargainingAdvice) sections.push(`## Bargaining advice\n${interview.bargainingAdvice}`);
  if (interview.mediationAdvice) sections.push(`## Mediation advice\n${interview.mediationAdvice}`);
  if (interview.incomingOfficerAdvice) sections.push(`## Incoming officer advice\n${interview.incomingOfficerAdvice}`);
  if (interview.expertiseTags?.length) sections.push(`## Expertise areas\n${interview.expertiseTags.join(', ')}`);
  if (interview.topics?.length) sections.push(`## Topics\n${interview.topics.join(', ')}`);

  return sections.join('\n\n');
}

export type IndexResult =
  | { indexed: true; knowledgeBaseId: string }
  | { indexed: false; reason: string; failed?: true; unavailable?: true };

/**
 * Index a single exit interview into the vector knowledge base.
 * Idempotent — will upsert if knowledgeBaseId already set.
 *
 * pgvector is optional (capability UE-AI-SEMANTIC-SEARCH). Where the database has no vector column the interview is neither
 * indexed nor failed: it stays pending, the result says `unavailable`, and its content is not sent to the AI provider.
 *
 * The embedding call sends interview content to the AI provider, which cannot share a database transaction, so its
 * intent is recorded first and the call is skipped if that record cannot be written. Every state change (skipped,
 * indexed, failed) commits with its audit record in the same transaction.
 */
export async function indexExitInterview(
  interviewId: string,
  orgId: string,
  userId: string,
  options: { eventNotes?: string } = {},
): Promise<IndexResult> {
  const audit = (
    tx: RLSTx,
    action: string,
    details: Record<string, unknown>,
    outcome: 'success' | 'failure' = 'success',
  ) =>
    persistAtomicAudit(
      tx,
      { organizationId: orgId, userId, action, resourceType: 'exit_interviews', resourceId: interviewId, details },
      outcome,
    );
  const ownInterview = and(eq(exitInterviews.id, interviewId), eq(exitInterviews.organizationId, orgId));

  const markSkipped = (reason: string): Promise<IndexResult> =>
    withRLSContext({ organizationId: orgId }, async (tx) => {
      await tx
        .update(exitInterviews)
        .set({ indexingStatus: 'skipped', updatedAt: new Date() })
        .where(and(eq(exitInterviews.id, interviewId), eq(exitInterviews.organizationId, orgId)));
      // An interview that may no longer be indexed leaves no searchable copy behind. The copy is deactivated, not deleted.
      const deactivated = await tx
        .update(knowledgeBase)
        .set({ isActive: false, updatedAt: new Date() })
        .where(
          and(
            eq(knowledgeBase.organizationId, orgId),
            eq(knowledgeBase.sourceType, 'exit_interview'),
            eq(knowledgeBase.sourceId, interviewId),
            eq(knowledgeBase.isActive, true),
          ),
        )
        .returning({ id: knowledgeBase.id });
      // Its embedding, a derivative of the interview text, is erased with it.
      const erasedEmbeddingIds = await eraseKnowledgeBaseEmbeddings(tx, { organizationId: orgId, sourceType: 'exit_interview', sourceId: interviewId });
      await audit(tx, 'exit_interview.index.skipped', { reason, deactivatedKnowledgeBaseIds: deactivated.map((d) => d.id), erasedEmbeddingIds });
      return { indexed: false, reason };
    });

  try {
    const interview = await withRLSContext({ organizationId: orgId }, async (tx) => {
      const [row] = await tx.select().from(exitInterviews).where(ownInterview).limit(1);
      return row ?? null;
    });

    if (!interview) {
      return { indexed: false, reason: 'Interview not found' };
    }

    // Governance gate
    if (INDEXING_BLOCKED_SENSITIVITY.has(interview.sensitivityLevel as never)) {
      return markSkipped(`Sensitivity level '${interview.sensitivityLevel}' blocks indexing`);
    }

    // Consent gate
    if (!interview.consentGranted) {
      return markSkipped('Retiree consent not granted');
    }

    if (!(await vectorColumnReady(KNOWLEDGE_BASE_EMBEDDING))) {
      return { indexed: false, reason: new VectorSearchUnavailableError(KNOWLEDGE_BASE_EMBEDDING).message, unavailable: true };
    }

    const content = buildIndexableContent(interview);
    const embedding = await performAuditedOperation(
      {
        organizationId: orgId,
        userId,
        action: 'exit_interview.index.embed',
        resourceType: 'exit_interviews',
        resourceId: interviewId,
        details: { sensitivityLevel: interview.sensitivityLevel },
      },
      () => generateEmbedding(content, orgId),
    );
    const now = new Date();

    return await withRLSContext({ organizationId: orgId }, async (tx): Promise<IndexResult> => {
      let knowledgeBaseId: string;

      if (interview.knowledgeBaseId) {
        // Upsert
        const [kb] = await tx
          .update(knowledgeBase)
          .set({
            content,
            embeddingModel: 'text-embedding-3-small',
            embeddingModelVersion: 'text-embedding-3-small@v1',
            tags: interview.topics ?? [],
            keywords: interview.expertiseTags ?? [],
            updatedAt: now,
          })
          .where(and(eq(knowledgeBase.id, interview.knowledgeBaseId), eq(knowledgeBase.organizationId, orgId)))
          .returning({ id: knowledgeBase.id });
        if (!kb) throw new Error('Knowledge base record not found');
        knowledgeBaseId = kb.id;
      } else {
        // First index — create kb record
        const [kbRecord] = await tx
          .insert(knowledgeBase)
          .values({
            organizationId: orgId,
            title: interview.title,
            documentType: 'guide',
            content,
            summary: interview.summary ?? undefined,
            sourceType: 'exit_interview',
            ...ORGANIZATION_INTERNAL_KNOWLEDGE,
            sourceId: interview.id,
            embeddingModel: 'text-embedding-3-small',
            embeddingModelVersion: 'text-embedding-3-small@v1',
            tags: interview.topics ?? [],
            keywords: interview.expertiseTags ?? [],
            isPublic: false,
            isActive: true,
            createdBy: userId,
            createdAt: now,
            updatedAt: now,
          })
          .returning();
        knowledgeBaseId = kbRecord.id;
      }

      await writeKnowledgeBaseEmbedding(tx, { id: knowledgeBaseId, organizationId: orgId, embedding });

      const [marked] = await tx
        .update(exitInterviews)
        .set({ knowledgeBaseId, indexingStatus: 'indexed', indexedAt: now, updatedAt: now })
        .where(
          and(
            eq(exitInterviews.id, interviewId),
            eq(exitInterviews.organizationId, orgId),
            eq(exitInterviews.status, 'published'),
            // Consent and level are checked again where the index is written: a withdrawal or reclassification while the
            // embedding ran rolls back the knowledge-base write above.
            eq(exitInterviews.consentGranted, true),
            inArray(exitInterviews.sensitivityLevel, [...INDEXING_ALLOWED_SENSITIVITY]),
          ),
        )
        .returning({ id: exitInterviews.id });
      if (!marked) throw new Error('Interview is no longer published with consent at an indexable level');

      if (options.eventNotes) {
        await tx.insert(exitInterviewEvents).values({
          interviewId,
          organizationId: orgId,
          eventType: 'indexed',
          actorUserId: userId,
          notes: options.eventNotes,
          payload: { knowledgeBaseId },
        });
      }

      await audit(tx, 'exit_interview.index', { knowledgeBaseId, reindexed: Boolean(interview.knowledgeBaseId) });
      return { indexed: true, knowledgeBaseId };
    });
  } catch (err) {
    logger?.error('Semantic indexing failed', { interviewId, error: String(err) });
    await withRLSContext({ organizationId: orgId }, async (tx) => {
      await tx
        .update(exitInterviews)
        .set({ indexingStatus: 'failed', updatedAt: new Date() })
        .where(and(eq(exitInterviews.id, interviewId), eq(exitInterviews.organizationId, orgId)));
      await audit(tx, 'exit_interview.index.failed', { error: err instanceof Error ? err.message : String(err) }, 'failure');
    }).catch(() => {});
    // The error text stays in the audit record; the caller is told only that indexing failed.
    return { indexed: false, reason: 'Indexing failed', failed: true };
  }
}
