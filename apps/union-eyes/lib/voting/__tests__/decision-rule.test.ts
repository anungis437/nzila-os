import { describe, expect, it } from 'vitest'
import { conductSchema, decideOutcome, decisionRuleSchema, type DecisionRule } from '../decision-rule'

const twoThirds: DecisionRule = { base: 'votes_cast', numerator: 2, denominator: 3, comparison: 'at_least', sourceInstrument: 'Synthetic bylaw art. 4' }
const majority: DecisionRule = { base: 'votes_cast', numerator: 1, denominator: 2, comparison: 'greater_than', sourceInstrument: 'Synthetic bylaw art. 4' }
const quorum = { required: true, thresholdPercent: 50 }
const tally = (a: number, b: number) => [{ optionId: 'yes', voteCount: a }, { optionId: 'no', voteCount: b }]

describe('voting decision rule', () => {
  it('never presumes a majority without an adopted rule', () => {
    expect(decideOutcome({ options: tally(9, 1), eligibleVoters: 10, quorum, rule: null, conduct: null })).toMatchObject({ outcome: 'no_adopted_rule', leadingOptionId: null })
  })

  it('decides a supermajority exactly at and just below the adopted threshold, in integers', () => {
    expect(decideOutcome({ options: tally(20, 10), eligibleVoters: 40, quorum, rule: twoThirds, conduct: null })).toMatchObject({ outcome: 'carried', leadingOptionId: 'yes', thresholdMet: true })
    expect(decideOutcome({ options: tally(19, 10), eligibleVoters: 40, quorum, rule: twoThirds, conduct: null })).toMatchObject({ outcome: 'not_carried', reasons: ['THRESHOLD_NOT_MET'] })
  })

  it('a simple majority of exactly half does not carry', () => {
    expect(decideOutcome({ options: [{ optionId: 'yes', voteCount: 5 }, { optionId: 'no', voteCount: 4 }, { optionId: 'abstain', voteCount: 1 }], eligibleVoters: 10, quorum, rule: majority, conduct: null }).outcome).toBe('not_carried')
  })

  it('a threshold of eligible voters counts the absent', () => {
    const ofEligible = { ...majority, base: 'eligible_voters' as const }
    expect(decideOutcome({ options: tally(30, 5), eligibleVoters: 70, quorum, rule: ofEligible, conduct: null }).outcome).toBe('not_carried')
    expect(decideOutcome({ options: tally(36, 5), eligibleVoters: 70, quorum, rule: ofEligible, conduct: null }).outcome).toBe('carried')
  })

  it('turnout quorum is checked before the threshold', () => {
    expect(decideOutcome({ options: tally(4, 0), eligibleVoters: 10, quorum, rule: majority, conduct: null })).toMatchObject({ outcome: 'no_quorum', quorumMet: false })
  })

  it('ties follow the adopted tie rule; an unopposed candidacy is acclaimed only when the organization adopted acclamation', () => {
    const conduct = conductSchema.parse({ method: 'electronic', timeZone: 'America/Toronto', appealWindowDays: 14, tieRule: 'runoff', acclamationWhenUnopposed: true })
    expect(decideOutcome({ options: tally(5, 5), eligibleVoters: 10, quorum, rule: majority, conduct }).outcome).toBe('tie_runoff_required')
    expect(decideOutcome({ options: tally(5, 5), eligibleVoters: 10, quorum, rule: majority, conduct: { ...conduct, tieRule: 'refer_to_adopted_procedure' } }).outcome).toBe('tie_referred')
    expect(decideOutcome({ options: [{ optionId: 'only', voteCount: 0 }], eligibleVoters: 10, quorum, rule: majority, conduct }).outcome).toBe('acclaimed')
    expect(decideOutcome({ options: [{ optionId: 'only', voteCount: 0 }], eligibleVoters: 10, quorum, rule: majority, conduct: { ...conduct, acclamationWhenUnopposed: false } }).outcome).toBe('no_votes')
  })

  it('refuses an impossible threshold and an unknown time zone', () => {
    expect(decisionRuleSchema.safeParse({ ...twoThirds, numerator: 4 }).success).toBe(false)
    expect(conductSchema.safeParse({ method: 'electronic', timeZone: 'Mars/Olympus', appealWindowDays: 1, tieRule: 'runoff', acclamationWhenUnopposed: false }).success).toBe(false)
  })
})
