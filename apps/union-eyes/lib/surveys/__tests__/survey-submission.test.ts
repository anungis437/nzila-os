import { beforeEach, describe, expect, it, vi } from 'vitest'

// DEF-0B5-SURVEY-ANSWERS-HAVE-NO-ROUTE: a member can submit answers to an open survey of their organization, once unless the survey allows more,
// checked against the survey's own questions, with the response and every answer committed with one audit record; an anonymous survey stores no
// identity, and one that also promises "once per member" is refused with 501 rather than storing who answered.
const m = vi.hoisted(() => ({
  config: { GET: null, POST: null } as Record<string, Record<string, unknown> | null>,
  handlers: {} as Record<string, (ctx: Record<string, unknown>) => Promise<unknown>>,
  survey: [] as Array<Record<string, unknown>>,
  questions: [] as Array<Record<string, unknown>>,
  completed: [] as Array<Record<string, unknown>>,
  inserts: [] as Array<{ values: unknown }>,
  audits: [] as Array<Record<string, unknown>>,
  locks: 0,
  rlsContexts: [] as Array<Record<string, unknown>>,
}))

vi.mock('@/lib/api/with-api', () => ({
  withApi: (config: Record<string, unknown>, handler: (ctx: Record<string, unknown>) => Promise<unknown>) => {
    const method = config.body ? 'POST' : 'GET'
    m.config[method] = config
    m.handlers[method] = handler
    return handler
  },
}))
vi.mock('@/lib/api/crud-factory', () => ({ ANONYMOUS_ACTOR: 'anonymous' }))
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: async (_tx: unknown, entry: Record<string, unknown>) => { m.audits.push(entry) } }))
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (ctx: Record<string, unknown>, work: (tx: unknown) => Promise<unknown>) => {
    m.rlsContexts.push(ctx)
    let selects = 0
    const tx = {
      execute: async () => { m.locks += 1 },
      select: () => {
        const which = selects++
        const chain = {
          from: () => chain,
          where: () => chain,
          // First select: the survey; ordered select: the questions; the other limited select: the caller's completed response.
          orderBy: async () => m.questions,
          limit: async () => (which === 0 ? m.survey : m.completed),
        }
        return chain
      },
      insert: () => ({
        values: (values: unknown) => {
          m.inserts.push({ values })
          return { returning: async () => [{ id: 'response-1' }], then: (resolve: (v: unknown) => void) => resolve(undefined) }
        },
      }),
    }
    return work(tx)
  },
}))

import { checkSubmission, type SurveyQuestionRow } from '@/lib/surveys/survey-submission'
import { ApiError, ErrorCode } from '@/lib/api/errors'

const ORG = '11111111-1111-4111-8111-111111111111'
const SURVEY = '22222222-2222-4222-8222-222222222222'
const Q1 = '33333333-3333-4333-8333-333333333333'
const Q2 = '44444444-4444-4444-8444-444444444444'
const Q3 = '55555555-5555-4555-8555-555555555555'

const question = (id: string, questionType: string, extra: Partial<SurveyQuestionRow> = {}): SurveyQuestionRow => ({
  id, questionType, required: false, choices: null, allowOther: false, minChoices: null, maxChoices: null, ratingMin: 1, ratingMax: 5, minLength: null, maxLength: null, ...extra,
})

describe('checking a submission against the survey\'s questions', () => {
  const questions = [
    question(Q1, 'single_choice', { required: true, choices: [{ id: 'a', text: 'A', order: 1 }, { id: 'b', text: 'B', order: 2 }] }),
    question(Q2, 'rating'),
    question(Q3, 'text', { maxLength: 20 }),
  ]

  it('accepts valid answers and shapes the rows', () => {
    expect(checkSubmission(questions, [{ questionId: Q1, answerChoices: ['a'] }, { questionId: Q2, answerNumber: 4 }, { questionId: Q3, answerText: ' fine ' }])).toEqual({
      ok: true,
      answers: [
        { questionId: Q1, answerText: null, answerNumber: null, answerChoices: ['a'], answerOther: null },
        { questionId: Q2, answerText: null, answerNumber: '4', answerChoices: null, answerOther: null },
        { questionId: Q3, answerText: 'fine', answerNumber: null, answerChoices: null, answerOther: null },
      ],
    })
  })

  it('refuses a question of another survey, a question answered twice, a missing required answer and out-of-range values', () => {
    const cases: Array<[string, Parameters<typeof checkSubmission>[1]]> = [
      ['foreign question', [{ questionId: '66666666-6666-4666-8666-666666666666', answerText: 'x' }, { questionId: Q1, answerChoices: ['a'] }]],
      ['twice', [{ questionId: Q1, answerChoices: ['a'] }, { questionId: Q1, answerChoices: ['b'] }]],
      ['required missing', [{ questionId: Q2, answerNumber: 3 }]],
      ['unknown choice', [{ questionId: Q1, answerChoices: ['z'] }]],
      ['two choices on single', [{ questionId: Q1, answerChoices: ['a', 'b'] }]],
      ['other not allowed', [{ questionId: Q1, answerChoices: [], answerOther: 'mine' }]],
      ['rating out of range', [{ questionId: Q1, answerChoices: ['a'] }, { questionId: Q2, answerNumber: 9 }]],
      ['rating not whole', [{ questionId: Q1, answerChoices: ['a'] }, { questionId: Q2, answerNumber: 2.5 }]],
      ['text too long', [{ questionId: Q1, answerChoices: ['a'] }, { questionId: Q3, answerText: 'x'.repeat(21) }]],
      ['wrong answer shape', [{ questionId: Q1, answerChoices: ['a'] }, { questionId: Q3, answerNumber: 3 }]],
    ]
    for (const [label, answers] of cases) expect(checkSubmission(questions, answers), label).toMatchObject({ ok: false })
  })

  it('refuses a survey with no questions and a question type it cannot interpret', () => {
    expect(checkSubmission([], [{ questionId: Q1, answerText: 'x' }])).toMatchObject({ ok: false })
    expect(checkSubmission([question(Q1, 'matrix')], [{ questionId: Q1, answerText: 'x' }])).toMatchObject({ ok: false, message: expect.stringContaining('matrix') })
  })

  it('enforces the choice counts of a multiple-choice question', () => {
    const multi = [question(Q1, 'multiple_choice', { choices: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], minChoices: 2, maxChoices: 2, allowOther: true })]
    expect(checkSubmission(multi, [{ questionId: Q1, answerChoices: ['a'] }])).toMatchObject({ ok: false })
    expect(checkSubmission(multi, [{ questionId: Q1, answerChoices: ['a', 'b', 'c'] }])).toMatchObject({ ok: false })
    expect(checkSubmission(multi, [{ questionId: Q1, answerChoices: ['a'], answerOther: 'mine' }])).toMatchObject({ ok: true })
  })
})

describe('POST /api/communications/surveys/:surveyId/submissions', () => {
  const open = (extra: Record<string, unknown> = {}) => ({
    id: SURVEY, organizationId: ORG, status: 'published', publishedAt: new Date(Date.now() - 1000), closesAt: null, allowAnonymous: false, allowMultipleResponses: false, thankYouMessage: null, ...extra,
  })
  const body = { answers: [{ questionId: Q1, answerChoices: ['yes'] }] }
  const call = (params: Record<string, string> = { surveyId: SURVEY }) => m.handlers.POST({ body, params, organizationId: ORG, userId: 'member-1' })
  const rejection = async (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error as InstanceType<typeof ApiError>)

  beforeEach(async () => {
    m.survey = [open()]
    m.questions = [question(Q1, 'yes_no', { required: true }) as unknown as Record<string, unknown>]
    m.completed = []
    m.inserts = []
    m.audits = []
    m.locks = 0
    m.rlsContexts = []
    await import('@/app/api/communications/surveys/[surveyId]/submissions/route')
  })

  it('is a member route with a strict body', () => {
    expect((m.config.POST!.auth as { minRole: string }).minRole).toBe('member')
    const schema = m.config.POST!.body as { safeParse: (v: unknown) => { success: boolean } }
    expect(schema.safeParse(body).success).toBe(true)
    for (const bad of [{ answers: [] }, { ...body, userId: 'someone' }, { answers: [{ questionId: Q1, answerText: 'x', responseId: 'r' }] }, { answers: [{ questionId: 'nope' }] }]) {
      expect(schema.safeParse(bad).success, JSON.stringify(bad)).toBe(false)
    }
  })

  it('records the identified response and its answers with one audit record naming the questions, never the answers', async () => {
    const result = await call() as { data: { responseId: string; answered: number } }
    expect(result.data).toMatchObject({ responseId: 'response-1', answered: 1 })
    expect(m.locks).toBe(1)
    expect(m.inserts[0].values).toMatchObject({ organizationId: ORG, surveyId: SURVEY, userId: 'member-1', status: 'completed', ipAddress: null, userAgent: null })
    expect(m.inserts[1].values).toEqual([expect.objectContaining({ organizationId: ORG, responseId: 'response-1', questionId: Q1, answerChoices: ['yes'] })])
    expect(m.audits).toEqual([expect.objectContaining({ action: 'survey.response.submitted', userId: 'member-1', resourceId: 'response-1', details: { surveyId: SURVEY, answeredQuestionIds: [Q1], anonymous: false } })])
    expect(JSON.stringify(m.audits)).not.toContain('"yes"')
  })

  it('refuses a second response from the same member when the survey allows one', async () => {
    m.completed = [{ id: 'earlier' }]
    expect((await rejection(call()))?.code).toBe(ErrorCode.CONFLICT)
    expect(m.inserts).toEqual([])
    expect(m.audits).toEqual([])
  })

  it('stores no identity on an anonymous survey that allows several responses, and audits no actor', async () => {
    m.survey = [open({ allowAnonymous: true, allowMultipleResponses: true })]
    await call()
    expect(m.locks).toBe(0)
    expect(m.inserts[0].values).toMatchObject({ userId: null, respondentEmail: null, respondentName: null, ipAddress: null, userAgent: null })
    expect(m.audits[0]).toMatchObject({ userId: 'anonymous', details: expect.objectContaining({ anonymous: true }) })
  })

  it('answers 501 for an anonymous survey limited to one response per member, and stores nothing', async () => {
    m.survey = [open({ allowAnonymous: true, allowMultipleResponses: false })]
    expect((await rejection(call()))?.code).toBe(ErrorCode.NOT_IMPLEMENTED)
    expect(m.inserts).toEqual([])
  })

  it('refuses another organization\'s or an unopened survey, a malformed id and invalid answers, and stores nothing', async () => {
    m.survey = []
    expect((await rejection(call()))?.code).toBe(ErrorCode.NOT_FOUND)
    m.survey = [open({ status: 'draft' })]
    expect((await rejection(call()))?.code).toBe(ErrorCode.FORBIDDEN)
    m.survey = [open({ closesAt: new Date(Date.now() - 1000) })]
    expect((await rejection(call()))?.code).toBe(ErrorCode.FORBIDDEN)
    expect((await rejection(call({ surveyId: 'not-a-uuid' })))?.code).toBe(ErrorCode.VALIDATION_ERROR)
    m.survey = [open()]
    m.questions = [question(Q2, 'yes_no') as unknown as Record<string, unknown>]
    expect((await rejection(call()))?.code).toBe(ErrorCode.VALIDATION_ERROR)
    expect(m.inserts).toEqual([])
    expect(m.audits).toEqual([])
  })

  it('serves an open survey\'s questions, and says whether an identified member already answered', async () => {
    m.completed = [{ id: 'earlier' }]
    const read = await m.handlers.GET({ params: { surveyId: SURVEY }, organizationId: ORG, userId: 'member-1' }) as { questions: unknown[]; alreadySubmitted: boolean | null }
    expect(read.questions).toHaveLength(1)
    expect(read.alreadySubmitted).toBe(true)
    m.survey = [open({ allowAnonymous: true })]
    expect((await m.handlers.GET({ params: { surveyId: SURVEY }, organizationId: ORG, userId: 'member-1' }) as { alreadySubmitted: unknown }).alreadySubmitted).toBeNull()
  })
})
