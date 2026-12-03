/**
 * Answering a survey (DEF-0B5-SURVEY-ANSWERS-HAVE-NO-ROUTE).
 *
 * GET  /api/communications/surveys/:surveyId/submissions — the open survey's questions, and whether the caller has already submitted.
 * POST /api/communications/surveys/:surveyId/submissions — one complete submission: the response and its answers in one transaction.
 *
 * Tenant-scoped: the survey must be the caller's organization's, open and published. The answers are checked against the survey's own
 * questions (lib/surveys/survey-submission.ts). The response row and every answer commit with one audit record, or none do.
 *
 * One response per member: on a survey that does not allow several responses, a member who has a completed response is refused (409); the check
 * and the insert run under a per-survey, per-member transaction lock, so two concurrent submissions cannot both pass it.
 *
 * Anonymity: on an anonymous survey the response stores no user, name, e-mail, address or agent, and the audit record names no actor. A survey
 * that is anonymous AND allows one response per member is refused with 501: enforcing "once" needs a record that the member took part, kept
 * apart from the anonymous response, and no such participation ledger exists. Storing the member on the response would break the anonymity the
 * survey promises, so the route does neither.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withApi } from '@/lib/api/with-api';
import { ApiError } from '@/lib/api/errors';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { ANONYMOUS_ACTOR } from '@/lib/api/crud-factory';
import { surveys, surveyQuestions, surveyResponses, surveyAnswers } from '@/db/schema';
import { checkSubmission } from '@/lib/surveys/survey-submission';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const answerSchema = z.object({
  questionId: z.string().regex(UUID, 'questionId must be a valid id'),
  answerText: z.string().max(10_000).optional(),
  answerNumber: z.number().finite().optional(),
  answerChoices: z.array(z.string().min(1).max(200)).max(100).optional(),
  answerOther: z.string().max(10_000).optional(),
}).strict();

const submissionSchema = z.object({
  answers: z.array(answerSchema).min(1).max(500),
  timeSpentSeconds: z.number().int().min(0).max(86_400).optional(),
}).strict();

type Survey = typeof surveys.$inferSelect;

/** The caller's organization's survey, open for answers now; anything else is answered as the survey being unavailable. */
async function openSurvey(tx: RLSTx, organizationId: string, surveyId: string): Promise<Survey> {
  const [survey] = await tx.select().from(surveys).where(and(eq(surveys.id, surveyId), eq(surveys.organizationId, organizationId))).limit(1);
  if (!survey) throw ApiError.notFound('Survey not found');
  if (survey.status !== 'active' && survey.status !== 'published') throw ApiError.forbidden('Survey is not accepting responses');
  const now = Date.now();
  if (!survey.publishedAt || survey.publishedAt.getTime() > now || (survey.closesAt && survey.closesAt.getTime() <= now)) {
    throw ApiError.forbidden('Survey is not open');
  }
  return survey;
}

const questionsOf = (tx: RLSTx, organizationId: string, surveyId: string) =>
  tx.select().from(surveyQuestions)
    .where(and(eq(surveyQuestions.surveyId, surveyId), eq(surveyQuestions.organizationId, organizationId)))
    .orderBy(asc(surveyQuestions.orderIndex));

/** Only an identified survey can say whether this member already answered; an anonymous one keeps no link to the member. */
async function completedBy(tx: RLSTx, organizationId: string, surveyId: string, userId: string): Promise<boolean> {
  const [row] = await tx.select({ id: surveyResponses.id }).from(surveyResponses).where(and(
    eq(surveyResponses.organizationId, organizationId),
    eq(surveyResponses.surveyId, surveyId),
    eq(surveyResponses.userId, userId),
    eq(surveyResponses.status, 'completed'),
  )).limit(1);
  return Boolean(row);
}

function surveyIdOf(params: Record<string, string> | undefined): string {
  const surveyId = params?.surveyId;
  if (typeof surveyId !== 'string' || !UUID.test(surveyId)) throw ApiError.badRequest('Invalid survey identifier');
  return surveyId;
}

export const GET = withApi(
  {
    auth: { required: true, minRole: 'member' },
    requireOrg: true,
    rlsOrgContext: true,
    openapi: { tags: ['Surveys'], summary: 'The questions of an open survey, for the member answering it' },
  },
  async ({ params, organizationId, userId }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required');
    const surveyId = surveyIdOf(params as Record<string, string>);
    return withRLSContext({ organizationId, userId }, async (tx) => {
      const survey = await openSurvey(tx, organizationId, surveyId);
      const questions = await questionsOf(tx, organizationId, surveyId);
      return {
        survey: {
          id: survey.id,
          title: survey.title,
          description: survey.description,
          welcomeMessage: survey.welcomeMessage,
          thankYouMessage: survey.thankYouMessage,
          allowAnonymous: survey.allowAnonymous,
          allowMultipleResponses: survey.allowMultipleResponses,
          closesAt: survey.closesAt,
        },
        questions: questions.map((q) => ({
          id: q.id, questionText: q.questionText, questionType: q.questionType, description: q.description, orderIndex: q.orderIndex,
          section: q.section, required: q.required, choices: q.choices, allowOther: q.allowOther, minChoices: q.minChoices, maxChoices: q.maxChoices,
          ratingMin: q.ratingMin, ratingMax: q.ratingMax, ratingMinLabel: q.ratingMinLabel, ratingMaxLabel: q.ratingMaxLabel, minLength: q.minLength,
          maxLength: q.maxLength, placeholder: q.placeholder, showIf: q.showIf,
        })),
        // An anonymous survey keeps no link between the member and a response, so it cannot say; null is "not known", not "no".
        alreadySubmitted: survey.allowAnonymous ? null : await completedBy(tx, organizationId, surveyId, userId),
      };
    });
  },
);

export const POST = withApi(
  {
    auth: { required: true, minRole: 'member' },
    requireOrg: true,
    rlsOrgContext: true,
    body: submissionSchema,
    openapi: { tags: ['Surveys'], summary: 'Submit answers to an open survey, once per member unless the survey allows more' },
  },
  async ({ body, params, organizationId, userId }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required');
    const surveyId = surveyIdOf(params as Record<string, string>);
    return withRLSContext({ organizationId, userId }, async (tx) => {
      const survey = await openSurvey(tx, organizationId, surveyId);
      if (survey.allowAnonymous && !survey.allowMultipleResponses) {
        throw ApiError.notImplemented(
          'One response per member on an anonymous survey needs a participation record kept apart from the response; none exists, so this survey cannot be answered yet.',
        );
      }
      if (!survey.allowMultipleResponses) {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`survey-submission:${organizationId}:${surveyId}:${userId}`}::text, 0))`);
        if (await completedBy(tx, organizationId, surveyId, userId)) throw ApiError.conflict('You have already answered this survey');
      }

      const checked = checkSubmission(await questionsOf(tx, organizationId, surveyId), body.answers);
      if (!checked.ok) throw ApiError.badRequest(checked.message);

      const now = new Date();
      const [response] = await tx.insert(surveyResponses).values({
        organizationId,
        surveyId,
        userId: survey.allowAnonymous ? null : userId,
        respondentEmail: null,
        respondentName: null,
        ipAddress: null,
        userAgent: null,
        status: 'completed',
        startedAt: now,
        completedAt: now,
        timeSpentSeconds: body.timeSpentSeconds ?? null,
      }).returning({ id: surveyResponses.id });
      await tx.insert(surveyAnswers).values(checked.answers.map((answer) => ({ ...answer, organizationId, responseId: response.id, answeredAt: now })));

      await persistAtomicAudit(tx, {
        organizationId,
        userId: survey.allowAnonymous ? ANONYMOUS_ACTOR : userId,
        action: 'survey.response.submitted',
        resourceType: 'survey_responses',
        resourceId: response.id,
        // Which questions were answered, never what was answered.
        details: { surveyId, answeredQuestionIds: checked.answers.map((answer) => answer.questionId), anonymous: survey.allowAnonymous },
      });
      return { data: { responseId: response.id, surveyId, answered: checked.answers.length, thankYouMessage: survey.thankYouMessage } };
    });
  },
);
