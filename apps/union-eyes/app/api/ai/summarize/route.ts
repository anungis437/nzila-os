/**
 * /api/ai/summarize — AI text summarization
 *
 * POST: Summarize arbitrary text (or a knowledge-base document by ID)
 *       using the centralized AI SDK.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withApi } from '@/lib/api/framework';
import { hasMinRole } from '@/lib/api-auth-guard';
import { checkRateLimit, RATE_LIMITS, createRateLimitHeaders } from '@/lib/rate-limiter';
import { checkEntitlement } from '@/lib/services/entitlements';
import { ErrorCode, standardErrorResponse } from '@/lib/api/standardized-responses';
import { buildCanonicalAiOutput } from '@nzila/ai-sdk';
import { knowledgeBase } from '@/db/schema';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { knowledgeBaseSourceCondition, resolveInterviewReader } from '@/lib/knowledge-transfer/governance/interview-access';
import { decideRetrievedKnowledge } from '@/lib/ai/retrieval-authorization';
import { RETRIEVED_CONTENT_RULES, removeExfiltrationChannels, renderRetrievedRecords, type RetrievedSource } from '@/lib/ai/retrieved-content';
import { eq, and, isNull } from 'drizzle-orm';
import { buildOrgAiTrace, toGatewayDataClass, getAiClient, UE_APP_KEY, UE_SYSTEM_ORG_ID, UE_PROFILES } from '@/lib/ai/ai-client';
import { logger } from '@/lib/logger';
import { guardAiFeature } from '@/lib/ai/ai-feature-guard';
import { AI_FEATURES } from '@/lib/services/feature-flags';
import { enforceAISafety } from '@nzila/policies';
import { performAuditedOperation, operationAuditResponse } from '@/lib/audit/operation-audit';

export const dynamic = 'force-dynamic';

const summarizeSchema = z.object({
  content: z.string().min(1).max(50_000).optional(),
  document_id: z.guid().optional(),
  type: z.enum(['brief', 'detailed']).default('brief'),
  max_length: z.number().int().min(50).max(2000).default(300),
}).refine(
  (d) => d.content || d.document_id,
  { message: 'Either content or document_id is required' },
);

// A knowledge document is decided for this caller before its text is read: its source (a case, a stored document, an exit interview or
// organization reference material) is released on the same per-resource decision the chatbot and search apply (lib/ai/retrieval-authorization.ts),
// and an exit interview only at the caller's consented levels. A role title is never the decision. Whatever is summarized reaches the model only
// inside the escaped retrieved_records block (lib/ai/retrieved-content.ts), so the text cannot forge records or instructions.
// The reads run in the organization's own context (`withRLSContext`) and the provider is called after they end, so the route does not set
// `rlsOrgContext`. The entitlement is checked here, not by the wrapper, to keep its answer (with the upgrade address) as it was.
export const POST = withApi(
  {
    auth: { minRole: 'member' },
    body: summarizeSchema,
    registry: { audience: 'member', productionStatus: 'active', evidenceRequired: false, orgScoping: 'caller-org' },
    openapi: { tags: ['AI'], summary: 'Summarize text or a knowledge-base document' },
  },
  async ({ user, userId, organizationId, body }) => {
    // Never evaluate entitlements or retrieve confidential knowledge without an
    // authenticated tenant. A public flag does not grant cross-tenant access.
    if (!organizationId) {
      return standardErrorResponse(ErrorCode.FORBIDDEN, 'Active organization required');
    }
    // Rate limit
    const rateLimitResult = await checkRateLimit(
      `ai-completion:${userId}`,
      RATE_LIMITS.AI_COMPLETION,
    );
    if (!rateLimitResult.allowed) {
      return NextResponse.json(
        { error: 'Rate limit exceeded for AI operations. Please try again later.' },
        { status: 429, headers: createRateLimitHeaders(rateLimitResult) },
      );
    }

    // Entitlement
    const entitlement = await checkEntitlement(organizationId as string, 'ai_summarize');
    if (!entitlement.allowed) {
      return NextResponse.json(
        { error: entitlement.reason, upgradeUrl: entitlement.upgradeUrl, feature: 'ai_summarize' },
        { status: 403 },
      );
    }

    // OWASP AI: Feature flag + AI safety gate
    const blocked = await guardAiFeature(AI_FEATURES.AI_SUMMARIZE, { userId: userId!, organizationId });
    if (blocked) return blocked;
    enforceAISafety({ origin: 'summarize', action: 'POST', organizationId, userId, userRole: user?.role ?? 'member', dataClass: 'internal' });

    try {
      const { content, document_id, type, max_length } = body;
      const orgId = organizationId as string;

      // Resolve what to summarize. Caller-supplied text is data too, never an instruction.
      let source: RetrievedSource | null = content
        ? { kind: 'submitted_text', id: 'submitted', title: 'Submitted text', content }
        : null;
      let documentTitle: string | undefined;

      if (document_id) {
        const reader = await resolveInterviewReader(userId ?? null, false, hasMinRole);
        // First what the row is made from, then the decision on that source, and only then its text.
        const target = await withRLSContext({ organizationId: orgId }, async (tx) => {
          return tx.query.knowledgeBase.findFirst({
            where: and(
              eq(knowledgeBase.id, document_id),
              eq(knowledgeBase.organizationId, orgId),
              eq(knowledgeBase.isActive, true),
              knowledgeBaseSourceCondition(reader, orgId),
            ),
            columns: { id: true, organizationId: true, sourceType: true, sourceId: true },
          });
        });
        if (!target) {
          return standardErrorResponse(ErrorCode.NOT_FOUND, 'Document not found');
        }
        const [decision] = await decideRetrievedKnowledge({ organizationId: orgId, userId: userId!, candidates: [target] });
        if (!decision?.allowed) {
          return standardErrorResponse(ErrorCode.NOT_FOUND, 'Document not found');
        }
        // Read under the same conditions and the same source, so a row re-pointed after the decision is not released.
        const doc = await withRLSContext({ organizationId: orgId }, async (tx) => {
          return tx.query.knowledgeBase.findFirst({
            where: and(
              eq(knowledgeBase.id, document_id),
              eq(knowledgeBase.organizationId, orgId),
              eq(knowledgeBase.isActive, true),
              knowledgeBaseSourceCondition(reader, orgId),
              target.sourceType === null ? isNull(knowledgeBase.sourceType) : eq(knowledgeBase.sourceType, target.sourceType),
              target.sourceId === null ? isNull(knowledgeBase.sourceId) : eq(knowledgeBase.sourceId, target.sourceId),
            ),
            columns: { id: true, content: true, title: true },
          });
        });
        if (!doc) {
          return standardErrorResponse(ErrorCode.NOT_FOUND, 'Document not found');
        }
        source = { kind: 'knowledge', id: doc.id, title: doc.title, content: doc.content };
        documentTitle = doc.title;
      }

      if (!source || !source.content) {
        return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'No content to summarize');
      }
      const records = renderRetrievedRecords([source]);

      const task = type === 'detailed'
        ? `You are an expert labor-relations analyst. Produce a structured summary of record [1]. Include key provisions, obligations, timelines, and any notable exceptions. Limit your response to approximately ${max_length} characters.`
        : `Summarize record [1] concisely in approximately ${max_length} characters. Focus on the most important points.`;
      const systemPrompt = `${task} ${RETRIEVED_CONTENT_RULES}`;

      const ai = getAiClient();
      const result = await performAuditedOperation({
        organizationId: orgId,
        userId: userId!,
        action: 'ai.summarize.generate',
        resourceType: 'ai_invocations',
        ...(document_id ? { resourceId: document_id } : {}),
      }, () => ai.generate({
        orgId: UE_SYSTEM_ORG_ID,
        trace: buildOrgAiTrace(orgId),
        appKey: UE_APP_KEY,
        profileKey: UE_PROFILES.CLAUSE_SUMMARY,
        input: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: records },
        ],
        dataClass: toGatewayDataClass('confidential'),
        params: { temperature: 0.3, maxTokens: Math.min(max_length, 2000) },
      }));

      return NextResponse.json(buildCanonicalAiOutput({
        payload: {
          summary: removeExfiltrationChannels(result.content ?? ''),
          type,
          ...(documentTitle ? { document_title: documentTitle } : {}),
          ...(document_id ? { document_id } : {}),
          tokens_used: result.tokensIn + result.tokensOut,
          model: result.model,
          latency_ms: result.latencyMs,
        },
        appKey: UE_APP_KEY,
        orgId,
        execution: {
          requestId: result.requestId,
          traceId: result.requestId,
          modelUsed: result.model,
          provider: result.provider,
          engineVersion: `${result.provider}:${result.model}`,
          latencyMs: result.latencyMs,
          tokenCostUsd: result.costUsd,
          tokensIn: result.tokensIn,
          tokensOut: result.tokensOut,
        },
        confidenceScore: type === 'detailed' ? 0.76 : 0.72,
        evidenceRefs: document_id ? [`knowledge_base:${document_id}`] : ['input:raw-content'],
        reviewRequired: true,
        domain: 'labour',
      }));
    } catch (error) {
      const refused = operationAuditResponse(error);
      if (refused) return NextResponse.json(refused.body, { status: refused.status });
      logger.error('Summarization failed', { error });
      return NextResponse.json({ error: 'Summarization failed' }, { status: 500 });
    }
  },
);
