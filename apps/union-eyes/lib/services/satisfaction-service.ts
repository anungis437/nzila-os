/**
 * Satisfaction Service — "Rate My LRO"
 *
 * Handles post-case-closure satisfaction surveys:
 * - Creating surveys when a claim is resolved/closed
 * - Submitting ratings
 * - Aggregating LRO performance metrics
 * - Dashboard analytics
 */

import { db } from '@/db/db';
import {resolveCaseSurveyPrimary,authorizeCaseSurveyCreation,SurveyAttributionError} from './case-survey-primary';
export {SurveyAttributionError} from './case-survey-primary';
import { satisfactionSurveys, satisfactionSurveyResponded } from '@/db/schema';
import { eq, and, avg, count, desc, sql, inArray } from 'drizzle-orm';
import { logger } from '@/lib/logger';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { ApiError } from '@/lib/api/errors';
import type { RLSTx } from '@/lib/db/with-rls-context';
import type { NewSatisfactionSurvey, SatisfactionSurvey } from '@/db/schema';

// ============================================================================
// Types
// ============================================================================

export interface SatisfactionRatings {
  communicationRating: number;
  responsivenessRating: number;
  knowledgeRating: number;
  advocacyRating: number;
  professionalismRating: number;
  outcomeRating: number;
  feedback?: string;
  wouldRecommend?: boolean;
  isAnonymous?: boolean;
}

export interface LroPerformance {
  lroId: string;
  totalSurveys: number;
  completedSurveys: number;
  avgCommunication: number;
  avgResponsiveness: number;
  avgKnowledge: number;
  avgAdvocacy: number;
  avgProfessionalism: number;
  avgOutcome: number;
  overallAverage: number;
  recommendRate: number;
  /** True when too few responses were completed to show a figure without identifying the people who gave them. */
  suppressed?: boolean;
}

/**
 * Fewest completed responses for which an average is returned. A figure over one or two responses is that response, and a steward
 * who knows which claim the representative handled can name the member, whatever the form said about anonymity.
 */
export const MIN_RESPONSES_FOR_AVERAGES = 5;

/** The member already answered this survey (anonymously); it is not created again. */
export class SurveyAlreadyAnsweredError extends Error {
  constructor() {
    super('This member has already answered the survey for this claim');
    this.name = 'SurveyAlreadyAnsweredError';
  }
}

// ============================================================================
// Survey Lifecycle
// ============================================================================

/**
 * Create a satisfaction survey when a claim is resolved/closed.
 * The survey and its audit record commit together. `actorUserId` is the steward creating it by hand;
 * the claim-closure workflow passes none and is recorded as the system.
 */
export async function createSatisfactionSurvey(
  data: Pick<NewSatisfactionSurvey, 'organizationId'> & { claimId: string; memberId: string; lroId?:string },
  actorUserId?: string
): Promise<SatisfactionSurvey> {
  try {
    return await db.transaction(async (tx) => {
      await authorizeCaseSurveyCreation(tx as unknown as RLSTx,data);
      // Check if survey already exists for this claim+member in this organization
      const existing = await tx.query.satisfactionSurveys.findFirst({
        where: and(
          eq(satisfactionSurveys.organizationId, data.organizationId),
          eq(satisfactionSurveys.claimId, data.claimId),
          eq(satisfactionSurveys.memberId, data.memberId)
        ),
      });

      if (existing) {
        logger.info('Satisfaction survey already exists', { claimId: data.claimId });
        return existing;
      }

      // An anonymous response is held without its member and claim, so the survey row no longer shows that this member answered; the
      // responded record does, and a member who has answered is not sent the survey again.
      const [answered] = await tx
        .select({ id: satisfactionSurveyResponded.id })
        .from(satisfactionSurveyResponded)
        .where(and(eq(satisfactionSurveyResponded.claimId, data.claimId), eq(satisfactionSurveyResponded.memberId, data.memberId)))
        .limit(1);
      if (answered) {
        throw new SurveyAlreadyAnsweredError();
      }

      const attribution=await resolveCaseSurveyPrimary(tx as unknown as RLSTx,data);
      const [survey] = await tx
        .insert(satisfactionSurveys)
        .values({
          ...data,
          lroId:attribution.primaryUserId,
          status: 'pending',
          sentAt: new Date(),
        })
        .returning();

      await persistAtomicAudit(tx as unknown as RLSTx, {
        organizationId: data.organizationId,
        userId: actorUserId ?? 'system:claim-closure',
        action: 'satisfaction.survey.create',
        resourceType: 'satisfaction_surveys',
        resourceId: survey.id,
        details: { claimId: data.claimId, lroId: attribution.primaryUserId },
      });

      logger.info('Created satisfaction survey', { surveyId: survey.id, claimId: data.claimId });
      return survey;
    });
  } catch (error) {
    if (error instanceof SurveyAlreadyAnsweredError || error instanceof SurveyAttributionError) throw error;
    logger.error('Error creating satisfaction survey', { error, data });
    throw new Error('Failed to create satisfaction survey');
  }
}

/**
 * Get a satisfaction survey by ID
 */
export async function getSatisfactionSurvey(id: string): Promise<SatisfactionSurvey | null> {
  const survey = await db.query.satisfactionSurveys.findFirst({
    where: eq(satisfactionSurveys.id, id),
  });
  return survey ?? null;
}

/**
 * A survey belongs to the member it was sent to: it is returned only to that member, within their organization.
 */
export async function getOwnSatisfactionSurvey(
  id: string,
  memberId: string,
  organizationId: string
): Promise<SatisfactionSurvey | null> {
  const survey = await db.query.satisfactionSurveys.findFirst({
    where: and(
      eq(satisfactionSurveys.id, id),
      eq(satisfactionSurveys.memberId, memberId),
      eq(satisfactionSurveys.organizationId, organizationId)
    ),
  });
  return survey ?? null;
}

/**
 * Get pending surveys for a member
 */
export async function getPendingSurveys(memberId: string, organizationId: string): Promise<SatisfactionSurvey[]> {
  return db
    .select()
    .from(satisfactionSurveys)
    .where(
      and(
        eq(satisfactionSurveys.memberId, memberId),
        eq(satisfactionSurveys.organizationId, organizationId),
        eq(satisfactionSurveys.status, 'pending')
      )
    )
    .orderBy(desc(satisfactionSurveys.sentAt));
}

/**
 * Get survey for a specific claim (for the member)
 */
export async function getSurveyForClaim(
  claimId: string,
  memberId: string
): Promise<SatisfactionSurvey | null> {
  const survey = await db.query.satisfactionSurveys.findFirst({
    where: and(
      eq(satisfactionSurveys.claimId, claimId),
      eq(satisfactionSurveys.memberId, memberId)
    ),
  });
  return survey ?? null;
}

/**
 * Submit satisfaction ratings
 */
export async function submitSatisfactionRatings(
  surveyId: string,
  memberId: string,
  ratings: SatisfactionRatings,
  organizationId?: string
): Promise<SatisfactionSurvey> {
  try {
    // Verify ownership
    const survey = await getSatisfactionSurvey(surveyId);
    if (!survey || (organizationId && survey.organizationId !== organizationId)) throw new Error('Survey not found');
    if (survey.memberId !== memberId) throw new Error('Not authorized to submit this survey');
    if (survey.status === 'completed') throw new Error('Survey already completed');
    // A survey offered anonymously stays anonymous unless the member explicitly chooses a named response.
    const anonymous = ratings.isAnonymous ?? survey.isAnonymous === true;

    // Calculate overall score
    const ratingValues = [
      ratings.communicationRating,
      ratings.responsivenessRating,
      ratings.knowledgeRating,
      ratings.advocacyRating,
      ratings.professionalismRating,
      ratings.outcomeRating,
    ];
    const overallScore = (ratingValues.reduce((a, b) => a + b, 0) / ratingValues.length).toFixed(2);

    const updated = await db.transaction(async (tx) => {
      const completionFields = {
          communicationRating: ratings.communicationRating,
          responsivenessRating: ratings.responsivenessRating,
          knowledgeRating: ratings.knowledgeRating,
          advocacyRating: ratings.advocacyRating,
          professionalismRating: ratings.professionalismRating,
          outcomeRating: ratings.outcomeRating,
          overallScore,
          feedback: ratings.feedback,
          wouldRecommend: ratings.wouldRecommend,
          isAnonymous: anonymous,
          status: 'completed',
          completedAt: new Date(),
          updatedAt: new Date(),
        };
      const [row] = await tx
        .update(satisfactionSurveys)
        .set(completionFields)
        .where(
          and(
            eq(satisfactionSurveys.id, surveyId),
            eq(satisfactionSurveys.memberId, memberId),
            eq(satisfactionSurveys.organizationId, survey.organizationId),
            inArray(satisfactionSurveys.status, ['pending', 'sent'])
          )
        )
        .returning();
      if (!row) throw new Error('Survey already completed');
      // The database unlinks and re-keys a completed anonymous response (platform 0050, db/auth/survey-anonymity-authority.ts).
      // A database that returns it still linked has no such protection, so the answer is refused and rolled back.
      if (anonymous && (row.memberId !== null || row.claimId !== null || row.id === surveyId)) {
        throw ApiError.capabilityUnavailable('Anonymous responses require the database anonymity protection, which is not installed.');
      }

      // The record names the survey and its outcome, not the ratings or the free text. An anonymous answer names neither the
      // survey nor the claim, so the record cannot lead back from the held response to the member.
      await persistAtomicAudit(tx as unknown as RLSTx, {
        organizationId: survey.organizationId,
        userId: memberId,
        action: 'satisfaction.survey.submit',
        resourceType: 'satisfaction_surveys',
        resourceId: anonymous ? null : surveyId,
        details: anonymous ? { anonymous: true } : { claimId: survey.claimId },
      });
      return row;
    });

    logger.info('Satisfaction survey completed', anonymous ? { anonymous: true } : { surveyId, overallScore });
    return updated;
  } catch (error) {
    logger.error('Error submitting satisfaction ratings', { error, surveyId });
    throw error;
  }
}

/**
 * Decline a satisfaction survey
 */
export async function declineSurvey(
  surveyId: string,
  memberId: string,
  organizationId?: string
): Promise<SatisfactionSurvey> {
  const survey = await getSatisfactionSurvey(surveyId);
  if (!survey || (organizationId && survey.organizationId !== organizationId)) throw new Error('Survey not found');
  if (survey.memberId !== memberId) throw new Error('Not authorized');

  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(satisfactionSurveys)
      .set({ status: 'declined', updatedAt: new Date() })
      .where(
        and(
          eq(satisfactionSurveys.id, surveyId),
          eq(satisfactionSurveys.memberId, memberId),
          eq(satisfactionSurveys.organizationId, survey.organizationId),
          inArray(satisfactionSurveys.status, ['pending', 'sent'])
        )
      )
      .returning();
    if (!updated) throw new Error('Survey can no longer be declined');

    await persistAtomicAudit(tx as unknown as RLSTx, {
      organizationId: survey.organizationId,
      userId: memberId,
      action: 'satisfaction.survey.decline',
      resourceType: 'satisfaction_surveys',
      resourceId: surveyId,
      details: { claimId: survey.claimId },
    });
    return updated;
  });
}

// ============================================================================
// LRO Performance Analytics
// ============================================================================

/**
 * Get LRO performance metrics (aggregated ratings)
 */
export async function getLroPerformance(
  lroId: string,
  organizationId?: string
): Promise<LroPerformance> {
  try {
    const conditions = [
      eq(satisfactionSurveys.lroId, lroId),
      eq(satisfactionSurveys.status, 'completed'),
    ];
    if (organizationId) {
      conditions.push(eq(satisfactionSurveys.organizationId, organizationId));
    }

    const [metrics] = await db
      .select({
        totalSurveys: count(),
        avgCommunication: avg(satisfactionSurveys.communicationRating),
        avgResponsiveness: avg(satisfactionSurveys.responsivenessRating),
        avgKnowledge: avg(satisfactionSurveys.knowledgeRating),
        avgAdvocacy: avg(satisfactionSurveys.advocacyRating),
        avgProfessionalism: avg(satisfactionSurveys.professionalismRating),
        avgOutcome: avg(satisfactionSurveys.outcomeRating),
      })
      .from(satisfactionSurveys)
      .where(and(...conditions));

    // Get recommend rate
    const [recommendMetrics] = await db
      .select({
        total: count(),
        recommended: sql<number>`COUNT(*) FILTER (WHERE ${satisfactionSurveys.wouldRecommend} = true)`,
      })
      .from(satisfactionSurveys)
      .where(and(...conditions, sql`${satisfactionSurveys.wouldRecommend} IS NOT NULL`));

    const n = (v: string | null) => parseFloat(v ?? '0');

    if (metrics.totalSurveys < MIN_RESPONSES_FOR_AVERAGES) {
      return {
        lroId,
        totalSurveys: metrics.totalSurveys,
        completedSurveys: metrics.totalSurveys,
        avgCommunication: 0,
        avgResponsiveness: 0,
        avgKnowledge: 0,
        avgAdvocacy: 0,
        avgProfessionalism: 0,
        avgOutcome: 0,
        overallAverage: 0,
        recommendRate: 0,
        suppressed: true,
      };
    }

    const avgValues = [
      n(metrics.avgCommunication),
      n(metrics.avgResponsiveness),
      n(metrics.avgKnowledge),
      n(metrics.avgAdvocacy),
      n(metrics.avgProfessionalism),
      n(metrics.avgOutcome),
    ];
    const overallAverage = avgValues.reduce((a, b) => a + b, 0) / (avgValues.length || 1);

    return {
      lroId,
      totalSurveys: metrics.totalSurveys,
      completedSurveys: metrics.totalSurveys,
      avgCommunication: n(metrics.avgCommunication),
      avgResponsiveness: n(metrics.avgResponsiveness),
      avgKnowledge: n(metrics.avgKnowledge),
      avgAdvocacy: n(metrics.avgAdvocacy),
      avgProfessionalism: n(metrics.avgProfessionalism),
      avgOutcome: n(metrics.avgOutcome),
      overallAverage: parseFloat(overallAverage.toFixed(2)),
      recommendRate: recommendMetrics.total > 0
        ? parseFloat(((recommendMetrics.recommended / recommendMetrics.total) * 100).toFixed(1))
        : 0,
    };
  } catch (error) {
    logger.error('Error getting LRO performance', { error, lroId });
    throw new Error('Failed to get LRO performance');
  }
}

/**
 * Get all LRO performance rankings for an organization
 */
export async function getOrganizationLroRankings(
  organizationId: string
): Promise<LroPerformance[]> {
  try {
    const lros = await db
      .selectDistinct({ lroId: satisfactionSurveys.lroId })
      .from(satisfactionSurveys)
      .where(
        and(
          eq(satisfactionSurveys.organizationId, organizationId),
          eq(satisfactionSurveys.status, 'completed')
        )
      );

    const performances = await Promise.all(
      lros.map(({ lroId }) => getLroPerformance(lroId, organizationId))
    );

    // Sort by overall average descending
    // A representative with too few responses is listed without a figure, after the ranked ones.
    performances.sort((a, b) => Number(a.suppressed ?? false) - Number(b.suppressed ?? false) || b.overallAverage - a.overallAverage);

    return performances;
  } catch (error) {
    logger.error('Error getting organization LRO rankings', { error, organizationId });
    throw new Error('Failed to get LRO rankings');
  }
}
