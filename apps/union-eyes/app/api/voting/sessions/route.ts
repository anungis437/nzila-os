import { votingSessionTitleSchema } from '@/lib/voting/session-input';
/**
 * Voting sessions collection route
 * GET  /api/voting/sessions — list sessions with filtering
 * POST /api/voting/sessions — create a new session
 */
import { sessionGovernanceSchema } from '@/lib/voting/decision-rule';
import { withApi, z } from '@/lib/api/framework';
import {
  listVotingSessions,
  createVotingSession,
} from '@/lib/services/voting-service';
import { db } from '@/db/db';
import { votingOptions, votes as votesTable } from '@/db/schema';
import { inArray, count } from 'drizzle-orm';
import { buildUnionEvidencePack } from '@/lib/evidence';
import { logger } from '@/lib/logger';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';

export const dynamic = 'force-dynamic';

export const GET = withApi(
  {
    rlsOrgContext: true,
    auth: { required: true, minRole: 'member' },
    openapi: {
      tags: ['Governance'],
      summary: 'List voting sessions',
      description: 'Returns paginated voting sessions with optional status/type filters.',
    },
  },
  async ({ request, organizationId }) => {
    const url = new URL(request.url);
    const status = url.searchParams.get('status')?.split(',') ?? undefined;
    const type = url.searchParams.get('type') ?? undefined;
    const pageRaw = Number.parseInt(url.searchParams.get('page') ?? '1', 10);
    const limitRaw = Number.parseInt(url.searchParams.get('limit') ?? '20', 10);
    const page = Number.isFinite(pageRaw) && pageRaw > 0 ? pageRaw : 1;
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 20;

    // A listing or enrichment failure is an error response: an empty list or option-less sessions would read as "no ballots".
    const result = await listVotingSessions(
      {
        organizationId: organizationId ?? undefined,
        status,
        type,
      },
      { page, limit }
    );

    const normalizedResult = {
      ...result,
      total: typeof result.total === 'bigint' ? Number(result.total) : result.total,
    };

    // Enrich sessions with options and vote counts
    const sessionIds = normalizedResult.sessions.map((s) => s.id);
    if (sessionIds.length > 0) {
      const [options, voteCounts] = await Promise.all([
        db.select().from(votingOptions)
          .where(inArray(votingOptions.sessionId, sessionIds))
          .orderBy(votingOptions.orderIndex),
        db.select({
          optionId: votesTable.optionId,
          count: count(),
        }).from(votesTable)
          .where(inArray(votesTable.sessionId, sessionIds))
          .groupBy(votesTable.optionId),
      ]);

      const voteCountMap = Object.fromEntries(
        voteCounts.map((vc) => [vc.optionId, Number(vc.count)])
      );

      const optionsBySession: Record<string, typeof options> = {};
      for (const opt of options) {
        if (!optionsBySession[opt.sessionId]) optionsBySession[opt.sessionId] = [];
        optionsBySession[opt.sessionId].push(opt);
      }

      const enriched = normalizedResult.sessions.map((s) => {
        const opts = optionsBySession[s.id] || [];
        const totalVotes = opts.reduce((sum, o) => sum + (voteCountMap[o.id] || 0), 0);
        return {
          ...s,
          options: opts.map((o) => ({
            id: o.id,
            text: o.text,
            description: o.description,
            orderIndex: o.orderIndex,
          })),
          // Participation only. Per-option tallies are an officer-level view of a closed session
          // (GET /api/voting/sessions/[id]/results); no live or final count is disclosed here.
          totalVotes,
          resultsWithheld: true,
        };
      });

      return { ...normalizedResult, sessions: enriched };
    }

    return normalizedResult;
  }
);

export const POST = withApi(
  {
    auth: { required: true, minRole: 'steward' },
    body: z.object({
      title: votingSessionTitleSchema,
      description: z.string().optional(),
      type: z.enum(['convention', 'ratification', 'special_vote', 'election', 'strike_authorization', 'bylaw_amendment', 'policy', 'pulse_check']),
      meetingType: z.enum(['convention', 'ratification', 'emergency', 'special', 'general_membership', 'annual_general_meeting', 'special_meeting', 'executive_board']),
      startTime: z.string().datetime().optional(),
      endTime: z.string().datetime().optional(),
      allowAnonymous: z.boolean().optional().default(true),
      requiresQuorum: z.boolean().optional().default(true),
      quorumThreshold: z.number().min(0).max(100).optional().default(50),
      /** The adopted decision threshold and conduct rules, fixed with the draft (lib/voting/decision-rule.ts). */
      governance: sessionGovernanceSchema.optional(),
    }).refine(
      (b) => !['ratification', 'strike_authorization'].includes(b.type) || b.allowAnonymous !== false,
      { message: 'A ratification or strike vote is secret', path: ['allowAnonymous'] },
    ),
    openapi: {
      tags: ['Governance'],
      summary: 'Create voting session',
      description: 'Create a new voting session. Requires steward role.',
    },
    successStatus: 201,
  },
  async ({ body, userId, organizationId }) => {
    const session = await withRLSContext({ organizationId: organizationId! }, async (tx) => {
      const { governance, ...terms } = body;
      const created = await createVotingSession({
        ...terms,
        ...(governance ? { settings: governance } : {}),
        organizationId: organizationId!,
        createdBy: userId!,
        startTime: body.startTime ? new Date(body.startTime) : undefined,
        endTime: body.endTime ? new Date(body.endTime) : undefined,
      });
      await persistAtomicAudit(tx, {
        organizationId: organizationId!,
        userId: userId!,
        action: 'voting_session.create',
        resourceType: 'voting_sessions',
        resourceId: created.id,
        details: { type: body.type, meetingType: body.meetingType },
      });
      return created;
    });

    // Evidence: democratic governance audit trail
    buildUnionEvidencePack({
      actionType: 'VOTING_SESSION_CREATED',
      orgId: organizationId!,
      actorId: userId!,
      artifacts: [{ type: 'voting_session', data: { sessionId: session.id, type: body.type, meetingType: body.meetingType } }],
    }).catch((err) => logger.warn('Evidence pack failed', { error: String(err), actionType: 'VOTING_SESSION_CREATED' }))

    return session;
  }
);
