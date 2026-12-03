/**
 * Validating a survey submission against the survey's own questions (DEF-0B5-SURVEY-ANSWERS-HAVE-NO-ROUTE).
 *
 * Pure: the route loads the questions and the survey settings; this decides whether the answers are acceptable and shapes the survey_answers
 * rows. The six declared question types (db/schema/domains/communications/surveys.ts QuestionType) are supported; a question of any other type
 * cannot be answered and refuses the submission rather than storing an answer nobody can interpret.
 */
export interface SurveyQuestionRow {
  id: string;
  questionType: string;
  required: boolean;
  choices: unknown;
  allowOther: boolean;
  minChoices: number | null;
  maxChoices: number | null;
  ratingMin: number | null;
  ratingMax: number | null;
  minLength: number | null;
  maxLength: number | null;
  showIf?: unknown;
}

export interface SubmittedAnswer {
  questionId: string;
  answerText?: string;
  answerNumber?: number;
  answerChoices?: string[];
  answerOther?: string;
}

export interface AnswerValues {
  questionId: string;
  answerText: string | null;
  answerNumber: string | null;
  answerChoices: string[] | null;
  answerOther: string | null;
}

export type SubmissionCheck = { ok: true; answers: AnswerValues[] } | { ok: false; message: string };

const TEXT_LIMIT = 10_000;

function choiceIds(choices: unknown): string[] {
  if (!Array.isArray(choices)) return [];
  return choices
    .map((choice) => (choice && typeof choice === 'object' ? (choice as { id?: unknown }).id : choice))
    .filter((id): id is string => typeof id === 'string' && id.length > 0);
}

const blank = (answer: SubmittedAnswer) =>
  (answer.answerText === undefined || answer.answerText.trim() === '') &&
  answer.answerNumber === undefined &&
  (answer.answerChoices === undefined || answer.answerChoices.length === 0) &&
  (answer.answerOther === undefined || answer.answerOther.trim() === '');

function checkOne(question: SurveyQuestionRow, answer: SubmittedAnswer): AnswerValues | string {
  const values: AnswerValues = { questionId: question.id, answerText: null, answerNumber: null, answerChoices: null, answerOther: null };
  switch (question.questionType) {
    case 'text':
    case 'textarea': {
      if (answer.answerNumber !== undefined || answer.answerChoices !== undefined || answer.answerOther !== undefined) return 'a text question takes answerText only';
      const text = (answer.answerText ?? '').trim();
      const max = Math.min(question.maxLength ?? TEXT_LIMIT, TEXT_LIMIT);
      if (question.minLength !== null && text.length < question.minLength) return `the answer is shorter than ${question.minLength} characters`;
      if (text.length > max) return `the answer is longer than ${max} characters`;
      values.answerText = text;
      return values;
    }
    case 'rating': {
      if (answer.answerText !== undefined || answer.answerChoices !== undefined || answer.answerOther !== undefined) return 'a rating question takes answerNumber only';
      const value = answer.answerNumber;
      const min = question.ratingMin ?? 1;
      const max = question.ratingMax ?? 10;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return `the rating must be a whole number from ${min} to ${max}`;
      values.answerNumber = String(value);
      return values;
    }
    case 'yes_no':
    case 'single_choice':
    case 'multiple_choice': {
      if (answer.answerText !== undefined || answer.answerNumber !== undefined) return 'a choice question takes answerChoices (and answerOther where allowed)';
      const allowed = question.questionType === 'yes_no' ? ['yes', 'no'] : choiceIds(question.choices);
      const picked = answer.answerChoices ?? [];
      if (new Set(picked).size !== picked.length) return 'a choice is repeated';
      if (picked.some((id) => !allowed.includes(id))) return 'a choice is not one of the question\'s choices';
      const other = answer.answerOther?.trim() ?? '';
      if (other && (!question.allowOther || question.questionType === 'yes_no')) return 'the question does not accept another answer';
      if (other.length > TEXT_LIMIT) return 'the other answer is too long';
      const count = picked.length + (other ? 1 : 0);
      if (question.questionType !== 'multiple_choice' && count !== 1) return 'exactly one choice is expected';
      if (question.questionType === 'multiple_choice') {
        if (count < Math.max(1, question.minChoices ?? 1)) return `at least ${Math.max(1, question.minChoices ?? 1)} choice(s) are expected`;
        if (question.maxChoices !== null && count > question.maxChoices) return `at most ${question.maxChoices} choice(s) are allowed`;
      }
      values.answerChoices = picked;
      values.answerOther = other || null;
      return values;
    }
    default:
      return `questions of type ${question.questionType} cannot be answered`;
  }
}

/**
 * Every answer names a question of this survey once; every required question is answered; an optional question left blank stores nothing.
 */
export function checkSubmission(questions: SurveyQuestionRow[], answers: SubmittedAnswer[]): SubmissionCheck {
  if (questions.length === 0) return { ok: false, message: 'This survey has no questions to answer' };
  const byId = new Map(questions.map((question) => [question.id, question]));
  const seen = new Set<string>();
  const rows: AnswerValues[] = [];
  for (const answer of answers) {
    const question = byId.get(answer.questionId);
    if (!question) return { ok: false, message: `questionId ${answer.questionId} is not a question of this survey` };
    if (seen.has(answer.questionId)) return { ok: false, message: `questionId ${answer.questionId} is answered twice` };
    seen.add(answer.questionId);
    if (blank(answer)) continue;
    const checked = checkOne(question, answer);
    if (typeof checked === 'string') return { ok: false, message: `questionId ${answer.questionId}: ${checked}` };
    rows.push(checked);
  }
  const answered = new Set(rows.map((row) => row.questionId));
  // A question shown only on a condition (show_if) is not enforced as required: whether it was shown is not evaluated here.
  const missing = questions.filter((question) => question.required && !question.showIf && !answered.has(question.id)).map((question) => question.id);
  if (missing.length > 0) return { ok: false, message: `Required questions are not answered: ${missing.join(', ')}` };
  if (rows.length === 0) return { ok: false, message: 'No question is answered' };
  return { ok: true, answers: rows };
}
