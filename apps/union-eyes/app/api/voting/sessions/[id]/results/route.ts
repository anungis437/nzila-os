/**
 * Voting results route
 * GET /api/voting/sessions/[id]/results — calculate and return results
 */
import { withApi } from '@/lib/api/framework';
import { ApiError } from '@/lib/api/errors';
import {
  calculateResults,
  calculateRankedChoiceResults,
  getSessionStatistics,
  getVotingSessionById,
} from '@/lib/services/voting-service';
import { decideOutcome, sessionGovernanceSchema } from '@/lib/voting/decision-rule';
import { externalResultSchema } from '@/lib/voting/external-vote-record';

export const dynamic = 'force-dynamic';

export const GET = withApi(
  {
    rlsOrgContext: true,
    // Tallies are an officer-level, post-close view. Members receive the
    // participation endpoint only; no live count is observable.
    auth: { required: true, minRole: 'officer' },
    openapi: {
      tags: ['Governance'],
      summary: 'Get voting results',
      description: 'Return aggregate results for a closed voting session in the caller\'s organization. Results are not certified.',
    },
  },
  async ({ params, organizationId }) => {
    const sessionId = params.id;

    const session = await getVotingSessionById(sessionId);
    if (!session || !organizationId || session.organizationId !== organizationId) {
      throw ApiError.notFound('Voting session');
    }

    const header = {
      id: session.id,
      title: session.title,
      status: session.status,
      type: session.type,
    };
    if (session.status !== 'closed') {
      return { session: header, results: null, statistics: null, rankedChoiceResults: null, resultsWithheld: true, certification: 'NOT_CERTIFIED' };
    }

    // An externally conducted vote is decided on its imported certified counts; it has no ballots here.
    const external = externalResultSchema.safeParse((session.metadata as Record<string, unknown> | null)?.externalResult);
    if (external.success) {
      const governance = sessionGovernanceSchema.safeParse(session.settings ?? {});
      const decision = decideOutcome({
        options: external.data.options.map((o) => ({ optionId: o.label, voteCount: o.votes })),
        eligibleVoters: external.data.eligibleVoters,
        quorum: { required: session.requiresQuorum !== false, thresholdPercent: session.quorumThreshold ?? 50 },
        rule: governance.success ? governance.data.decisionRule ?? null : null,
        conduct: governance.success ? governance.data.conduct ?? null : null,
      });
      return { session: header, results: null, statistics: null, rankedChoiceResults: null, externalResult: external.data, decision, resultsWithheld: false, certification: 'EXTERNALLY_CERTIFIED_RECORDED' };
    }

    // Calculate results based on session type
    const results = await calculateResults(sessionId);
    const statistics = await getSessionStatistics(sessionId);

    // Include ranked-choice results if applicable
    let rankedChoiceResults: Record<string, unknown> | null = null;
    if (session.type === 'convention') {
      try {
        rankedChoiceResults = { ...(await calculateRankedChoiceResults(sessionId)) };
      } catch { /* Not enough data for IRV */ }
    }

    // The decision applies the rule adopted with the draft; a session without one is never presumed decided by majority.
    const governance = sessionGovernanceSchema.safeParse(session.settings ?? {});
    const decision = decideOutcome({
      options: results.options.map((o) => ({ optionId: o.optionId, voteCount: o.voteCount })),
      eligibleVoters: session.totalEligibleVoters ?? 0,
      quorum: { required: session.requiresQuorum !== false, thresholdPercent: session.quorumThreshold ?? 50 },
      rule: governance.success ? governance.data.decisionRule ?? null : null,
      conduct: governance.success ? governance.data.conduct ?? null : null,
    });

    return {
      session: header,
      results,
      statistics,
      rankedChoiceResults,
      decision: governance.success ? decision : { ...decision, outcome: 'no_adopted_rule', reasons: ['SESSION_GOVERNANCE_INVALID'] },
      resultsWithheld: false,
      certification: 'NOT_CERTIFIED',
    };
  }
);
