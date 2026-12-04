/**
 * How a voting session is conducted and decided, fixed in the draft session's settings and locked once it opens
 * (session-lifecycle.ts). Nothing here activates live voting or certifies a result.
 *
 *   conduct   → one method only (`electronic` in this system, or `external` for a paper or provider-run vote whose
 *               certified result is imported, never mixed), the organization's IANA time zone, the appeal window and the
 *               tie rule the organization adopted.
 *   decision  → the adopted threshold: a fraction of votes cast or of eligible voters a winning option must reach, on
 *               top of any turnout quorum. With no adopted rule the outcome is `no_adopted_rule`, never a presumed majority.
 */
import { z } from 'zod'

const zone = z.string().min(3).max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone: tz })
    return true
  } catch {
    return false
  }
}, 'must be an IANA time zone')

export const decisionRuleSchema = z
  .object({
    base: z.enum(['votes_cast', 'eligible_voters']),
    numerator: z.number().int().min(1).max(1000),
    denominator: z.number().int().min(1).max(1000),
    /** Strictly greater than the fraction (a majority of 1/2 means more than half), or at least it (e.g. two thirds). */
    comparison: z.enum(['greater_than', 'at_least']),
    sourceInstrument: z.string().trim().min(3).max(500),
  })
  .strict()
  .refine((r) => r.numerator <= r.denominator, 'the threshold cannot exceed the whole')
export type DecisionRule = z.infer<typeof decisionRuleSchema>

export const conductSchema = z
  .object({
    method: z.enum(['electronic', 'external']),
    timeZone: zone,
    appealWindowDays: z.number().int().min(0).max(365),
    tieRule: z.enum(['refer_to_adopted_procedure', 'runoff']),
    acclamationWhenUnopposed: z.boolean(),
  })
  .strict()
export type Conduct = z.infer<typeof conductSchema>

export const sessionGovernanceSchema = z.object({ decisionRule: decisionRuleSchema.optional(), conduct: conductSchema.optional() }).strict()

export interface TallyOption {
  optionId: string
  voteCount: number
}
export type DecisionOutcome = 'carried' | 'not_carried' | 'tie_referred' | 'tie_runoff_required' | 'no_quorum' | 'acclaimed' | 'no_adopted_rule' | 'no_votes'
export interface Decision {
  outcome: DecisionOutcome
  leadingOptionId: string | null
  thresholdMet: boolean | null
  quorumMet: boolean
  reasons: string[]
}

/** Pure: decides a closed tally against the session's adopted rule. Certification stays a separate human act. */
export function decideOutcome(input: {
  options: readonly TallyOption[]
  eligibleVoters: number
  quorum: { required: boolean; thresholdPercent: number }
  rule: DecisionRule | null
  conduct: Conduct | null
}): Decision {
  const cast = input.options.reduce((sum, o) => sum + o.voteCount, 0)
  const turnout = input.eligibleVoters > 0 ? (cast / input.eligibleVoters) * 100 : 0
  const quorumMet = !input.quorum.required || (input.eligibleVoters > 0 && turnout >= input.quorum.thresholdPercent)
  if (input.options.length === 1 && input.conduct?.acclamationWhenUnopposed)
    return { outcome: 'acclaimed', leadingOptionId: input.options[0].optionId, thresholdMet: null, quorumMet, reasons: ['UNOPPOSED'] }
  if (!input.rule) return { outcome: 'no_adopted_rule', leadingOptionId: null, thresholdMet: null, quorumMet, reasons: ['NO_ADOPTED_DECISION_RULE'] }
  if (cast === 0) return { outcome: 'no_votes', leadingOptionId: null, thresholdMet: false, quorumMet, reasons: ['NO_VOTES_CAST'] }
  if (!quorumMet) return { outcome: 'no_quorum', leadingOptionId: null, thresholdMet: null, quorumMet, reasons: ['QUORUM_NOT_MET'] }
  const sorted = [...input.options].sort((a, b) => b.voteCount - a.voteCount)
  if (sorted.length > 1 && sorted[0].voteCount === sorted[1].voteCount) {
    const runoff = input.conduct?.tieRule === 'runoff'
    return { outcome: runoff ? 'tie_runoff_required' : 'tie_referred', leadingOptionId: null, thresholdMet: false, quorumMet, reasons: ['TIE'] }
  }
  const base = input.rule.base === 'votes_cast' ? cast : input.eligibleVoters
  // Integer comparison: votes * denominator against base * numerator, with no floating-point rounding.
  const lhs = sorted[0].voteCount * input.rule.denominator
  const rhs = base * input.rule.numerator
  const thresholdMet = input.rule.comparison === 'greater_than' ? lhs > rhs : lhs >= rhs
  return {
    outcome: thresholdMet ? 'carried' : 'not_carried',
    leadingOptionId: sorted[0].optionId,
    thresholdMet,
    quorumMet,
    reasons: thresholdMet ? [] : ['THRESHOLD_NOT_MET'],
  }
}
