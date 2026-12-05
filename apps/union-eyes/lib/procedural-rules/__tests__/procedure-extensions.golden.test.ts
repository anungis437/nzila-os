/**
 * Golden tests for the procedure engine's empowered decisions, governed pauses, per-level and non-response clocks and
 * separate procedure tracks. Expected days are worked by hand from the 2027 synthetic calendar (2027-03-01 is a Monday;
 * 2027-04-02 is a synthetic designated holiday). Regimes are invented.
 */
import { describe, expect, it } from 'vitest'
import { calculateProceduralDeadline, type ProceduralCalculationInput } from '../engine'
import { FACT_PAYLOAD_SCHEMAS, RuleDefinitionSchema } from '../definition-schema'
import type { ClockRule, ExtensionRecord, RuleSet } from '../types'
import { CALENDAR_ROLL, SYNTHETIC_HOLIDAYS_2027, clock, matterA, regimeA } from './synthetic-regimes'

const TZ = 'America/Toronto'
const MANDATE = '00000000-0000-4000-8000-0000000000aa'
const decisionAuthority = { power: 'procedure.extension.decide', sourceInstrument: 'Synthetic statute s. 7 (invented)' }

function run(over: Partial<ProceduralCalculationInput> = {}) {
  return calculateProceduralDeadline({
    ruleSets: [regimeA()],
    holidayCalendars: [SYNTHETIC_HOLIDAYS_2027],
    matter: matterA(),
    referenceDay: '2027-03-01',
    clockKey: 'reply_l1',
    triggers: [{ event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' }],
    pauses: [],
    extensions: [],
    timeZone: TZ,
    ...over,
  })
}
const dueDay = (over: Partial<ProceduralCalculationInput> = {}) => {
  const r = run(over)
  if (r.status !== 'computed') throw new Error(`expected a date, got ${JSON.stringify(r.exceptions)}`)
  return r.dueDay
}
const code = (over: Partial<ProceduralCalculationInput> = {}) => {
  const r = run(over)
  if (r.status !== 'exception') throw new Error(`expected an exception, got ${r.dueDay}`)
  return r.exceptions[0].code
}
const withReply = (extension: Partial<ClockRule['extension']>, rs: Partial<RuleSet> = {}) => {
  const base = regimeA(rs)
  return [{ ...base, clocks: base.clocks.map((c) => (c.key === 'reply_l1' ? { ...c, extension: { ...c.extension, ...extension } } : c)) }]
}
const ext = (over: Partial<ExtensionRecord>): ExtensionRecord => ({
  id: 'x1', agreedOnDay: '2027-03-10', unionPartyRef: 'union-rep', employerPartyRef: 'employer-rep', parentPartyRef: null, form: 'written', ...over,
})

describe('non-response escalation and per-level reply clocks (REP-08, REP-09)', () => {
  const rs = regimeA({
    clocks: [
      ...regimeA().clocks,
      clock({ key: 'nonresponse_l1', kind: 'non_response_escalation', triggerEvent: 'presentation', receiptMode: 'receipt', days: 20 }),
      clock({ key: 'reply_l2', kind: 'employer_reply', stageKey: 'L2', triggerEvent: 'presentation_l2', receiptMode: 'receipt', days: 15, calendar: CALENDAR_ROLL }),
      clock({ key: 'reply_l3', kind: 'employer_reply', stageKey: 'L3', triggerEvent: 'presentation_l3', receiptMode: 'receipt', days: 30, calendar: CALENDAR_ROLL }),
    ],
  })
  const triggers = [
    { event: 'presentation', receivedAt: '2027-03-01T15:00:00Z' },
    { event: 'presentation_l2', receivedAt: '2027-03-01T15:00:00Z' },
    { event: 'presentation_l3', receivedAt: '2027-03-01T15:00:00Z' },
  ]
  it('counts the reply and the non-response escalation separately from the same presentation', () => {
    const reply = run({ ruleSets: [rs], triggers, clockKey: 'reply_l1' })
    const nonResponse = run({ ruleSets: [rs], triggers, clockKey: 'nonresponse_l1' })
    expect(reply.status === 'computed' && reply.dueDay).toBe('2027-03-15')
    expect(nonResponse.status === 'computed' && nonResponse.dueDay).toBe('2027-03-29')
    expect(reply.evidence.clock?.kind).toBe('employer_reply')
    expect(nonResponse.evidence.clock?.kind).toBe('non_response_escalation')
  })
  it('resolves each level its own reply period and keeps it distinct from member escalation', () => {
    expect(dueDay({ ruleSets: [rs], triggers, clockKey: 'reply_l2' })).toBe('2027-03-16')
    expect(dueDay({ ruleSets: [rs], triggers, clockKey: 'reply_l3' })).toBe('2027-03-31')
    const kinds = Object.fromEntries(rs.clocks.map((c) => [c.key, [c.kind, c.stageKey]]))
    expect(kinds).toMatchObject({ reply_l2: ['employer_reply', 'L2'], reply_l3: ['employer_reply', 'L3'], escalate_l1: ['member_escalation', 'L1'] })
  })
})

describe('extension application and empowered decision (FED-06)', () => {
  const decided = withReply({ decisionAuthority })
  it('an application alone extends nothing and leaves the deadline under review', () => {
    expect(code({ ruleSets: decided, extensions: [ext({ applicationDay: '2027-03-09', additionalDays: 5 })] })).toBe('extension_decision_pending')
    expect(code({ ruleSets: decided, extensions: [ext({ additionalDays: 5 })] })).toBe('extension_decision_required')
  })
  it('a refusal is recorded and changes nothing; a grant moves the deadline', () => {
    const refused = ext({ applicationDay: '2027-03-09', additionalDays: 5, decision: { kind: 'refused', decidedOnDay: '2027-03-10', mandateId: MANDATE } })
    expect(dueDay({ ruleSets: decided, extensions: [refused] })).toBe('2027-03-15')
    const granted = ext({ applicationDay: '2027-03-09', additionalDays: 5, decision: { kind: 'granted', decidedOnDay: '2027-03-10', mandateId: MANDATE } })
    expect(dueDay({ ruleSets: decided, extensions: [granted] })).toBe('2027-03-22')
  })
  it('a decision must name its mandate and cannot precede the application', () => {
    expect(code({ ruleSets: decided, extensions: [ext({ additionalDays: 5, decision: { kind: 'granted', decidedOnDay: '2027-03-10' } })] })).toBe('extension_decision_required')
    expect(code({ ruleSets: decided, extensions: [ext({ applicationDay: '2027-03-12', additionalDays: 5, decision: { kind: 'granted', decidedOnDay: '2027-03-10', mandateId: MANDATE } })] })).toBe('extension_invalid')
  })
  it('a late grant counts only where the instrument permits it and the decision says so', () => {
    const late = ext({ agreedOnDay: '2027-03-20', newDueDay: '2027-03-26', applicationDay: '2027-03-19', decision: { kind: 'granted', decidedOnDay: '2027-03-20', permittedLate: true, mandateId: MANDATE } })
    expect(dueDay({ ruleSets: withReply({ decisionAuthority, lateGrantPermitted: true }), extensions: [late] })).toBe('2027-03-26')
    expect(code({ ruleSets: decided, extensions: [late] })).toBe('extension_after_expiry')
    expect(code({ ruleSets: withReply({ decisionAuthority, lateGrantPermitted: true }), extensions: [{ ...late, decision: { ...late.decision!, permittedLate: false } }] })).toBe('extension_after_expiry')
    // Without the application/decision model nothing late is ever accepted.
    expect(code({ extensions: [ext({ agreedOnDay: '2027-03-20', newDueDay: '2027-03-26' })] })).toBe('extension_after_expiry')
  })
  it('an application made in time preserves a decision made after expiry', () => {
    const preserved = withReply({ decisionAuthority, timelyApplicationPreserves: true })
    const timely = ext({ agreedOnDay: '2027-03-18', newDueDay: '2027-03-25', applicationDay: '2027-03-12', decision: { kind: 'granted', decidedOnDay: '2027-03-18', mandateId: MANDATE } })
    expect(dueDay({ ruleSets: preserved, extensions: [timely] })).toBe('2027-03-25')
    expect(code({ ruleSets: preserved, extensions: [{ ...timely, applicationDay: '2027-03-16' }] })).toBe('extension_after_expiry')
  })
})

describe('joint mediation and empowered abeyance (FED-09)', () => {
  const governed = [regimeA({ pauseGovernance: { kinds: ['joint_mediation', 'abeyance'], abeyanceAuthority: { power: 'procedure.abeyance.grant', sourceInstrument: 'Synthetic Art. 18.9 (invented)' } } })]
  const pause = (over: Record<string, unknown>) => ({ id: 'p1', startDay: '2027-03-03', endDay: '2027-03-05', reason: 'Synthetic', authority: 'synthetic-office', ...over })
  it('admits only the pauses the rule set names, each with what it requires', () => {
    expect(code({ ruleSets: governed, pauses: [pause({ kind: 'other' })] })).toBe('pause_not_permitted')
    expect(code({ ruleSets: governed, pauses: [pause({ kind: 'joint_mediation', unionPartyRef: 'union-rep' })] })).toBe('pause_party_missing')
    expect(code({ ruleSets: governed, pauses: [pause({ kind: 'abeyance' })] })).toBe('pause_authority_required')
  })
  it('a joint mediation request or a granted abeyance stops the clock; an open one leaves no date until resumption is recorded', () => {
    expect(dueDay({ ruleSets: governed, pauses: [pause({ kind: 'joint_mediation', unionPartyRef: 'union-rep', employerPartyRef: 'employer-rep' })] }) > '2027-03-15').toBe(true)
    expect(dueDay({ ruleSets: governed, pauses: [pause({ kind: 'abeyance', mandateId: MANDATE })] }) > '2027-03-15').toBe(true)
    expect(code({ ruleSets: governed, pauses: [pause({ kind: 'abeyance', mandateId: MANDATE, endDay: null })] })).toBe('clock_paused')
  })
})

describe('separate procedure tracks (FED-08, REP-18)', () => {
  const directive = regimeA({
    id: 'rs-directive', key: 'synthetic-a/directive',
    applicability: { ...regimeA().applicability, procedureRoute: 'directive' },
    stages: [
      { key: 'D1', level: 1, label: 'Directive first step', waivable: false, isFinal: false, decisionAuthorityRef: 'Synthetic directive officer' },
      { key: 'D2', level: 2, label: 'Directive final step', waivable: false, isFinal: true, decisionAuthorityRef: 'Synthetic deputy head' },
    ],
    transitions: [{ from: 'D1', to: 'D2', kind: 'escalate' }],
    clocks: [clock({ key: 'reply_l1', stageKey: 'D1', receiptMode: 'receipt', days: 20 })],
  })
  it('a directive matter follows its own adopted track and step authorities, never the ordinary one', () => {
    const r = run({ ruleSets: [regimeA(), directive], matter: matterA({ procedureRoute: 'directive' }) })
    expect(r.status === 'computed' && r.dueDay).toBe('2027-03-29')
    expect(r.evidence.ruleSet?.key).toBe('synthetic-a/directive')
    expect(directive.stages.map((s) => s.decisionAuthorityRef)).toEqual(['Synthetic directive officer', 'Synthetic deputy head'])
  })
  it('a statutory classification matter follows its own adopted forum and deadline, and an ordinary matter never uses it', () => {
    const classification = regimeA({
      id: 'rs-classification', key: 'synthetic-a/statutory-classification',
      applicability: { ...regimeA().applicability, procedureRoute: 'statutory_classification' },
      stages: [{ key: 'C1', level: 1, label: 'Classification review', waivable: false, isFinal: true, decisionAuthorityRef: 'Synthetic classification board' }],
      transitions: [],
      clocks: [clock({ key: 'reply_l1', stageKey: 'C1', receiptMode: 'receipt', days: 40 })],
    })
    const r = run({ ruleSets: [regimeA(), directive, classification], matter: matterA({ procedureRoute: 'statutory_classification' }) })
    expect(r.evidence.ruleSet?.key).toBe('synthetic-a/statutory-classification')
    const ordinary = run({ ruleSets: [regimeA(), classification], matter: matterA() })
    expect(ordinary.evidence.ruleSet?.key).not.toBe('synthetic-a/statutory-classification')
  })
  it('a statutory classification matter with no adopted track gets no date rather than the ordinary track', () => {
    expect(code({ ruleSets: [regimeA(), directive], matter: matterA({ procedureRoute: 'statutory_classification' }) })).toBe('no_applicable_rule_set')
  })
})

describe('definitions refuse an empowered decision without its authority', () => {
  const base = { stages: regimeA().stages, transitions: [], requiredDeterminations: [], distinctDecisionMakerPerLevel: false }
  const clockDef = (extension: Record<string, unknown>) => ({ ...clock({ key: 'reply_l1' }), extension: { permitted: true, mutualAgreementRequired: true, parentParticipationRequired: false, maxTotalCalendarDays: null, ...extension } })
  it('validates late grants, abeyance authority and joint mediation parties', () => {
    expect(RuleDefinitionSchema.safeParse({ ...base, clocks: [clockDef({ lateGrantPermitted: true })] }).success).toBe(false)
    expect(RuleDefinitionSchema.safeParse({ ...base, clocks: [clockDef({ lateGrantPermitted: true, decisionAuthority })] }).success).toBe(true)
    expect(RuleDefinitionSchema.safeParse({ ...base, clocks: [clockDef({})], pauseGovernance: { kinds: ['abeyance'], abeyanceAuthority: null } }).success).toBe(false)
    expect(FACT_PAYLOAD_SCHEMAS.pause.safeParse({ startDay: '2027-03-03', endDay: null, reason: 'Synthetic', authority: 'x', kind: 'joint_mediation', unionPartyRef: 'u' }).success).toBe(false)
    expect(FACT_PAYLOAD_SCHEMAS.pause.safeParse({ startDay: '2027-03-03', endDay: null, reason: 'Synthetic', authority: 'x', kind: 'abeyance' }).success).toBe(false)
  })
})
