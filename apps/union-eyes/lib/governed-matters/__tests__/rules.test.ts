import { describe, expect, it } from 'vitest'
import { MATTER_TYPES, MATTER_TYPE_KEYS } from '../definitions'
import { admitAct, governedMatterPolicySchema, isClosed, rosterOf, type RecordedAct } from '../rules'

const opened = (payload: Record<string, unknown> = {}): RecordedAct => ({
  act: 'opened', revision: 1, payload: { openedBy: 'handler-a', openerRole: 'handler', ...payload },
})
const policy = governedMatterPolicySchema.parse({
  schema: 'ue.governed-matters.v1',
  types: {
    internal_discipline: { decisions: { decided: { mandateKind: 'governance_review', power: 'matter:discipline:decide' } } },
    final_binding_decision: { decisions: { decision_recorded: { mandateKind: 'executive_office', power: 'matter:binding:record' } } },
    human_rights_notice: { decisions: {} },
  },
})
const base = {
  evidenceRef: null as string | null,
  actorRole: 'handler' as string | null,
  actorIsOpener: true,
  decisionMandateId: null as string | null,
  policy,
  openingPayload: {} as Record<string, unknown>,
}

describe('governed matter act admission', () => {
  it('defines each governed matter type once, bound to the requirement it serves', () => {
    expect(MATTER_TYPE_KEYS.length).toBe(13)
    for (const key of MATTER_TYPE_KEYS) expect(MATTER_TYPES[key].requirement).toMatch(/^UEQ-/)
  })

  it('refuses a decision when the organization adopted no authority for it, and when no mandate is named', () => {
    const type = MATTER_TYPES.jurisdiction_dispute
    const r = admitAct({ ...base, type, history: [opened()], act: 'decided', payload: { outcome: 'claimant', reasons: 'Recorded reasons' } })
    expect(r).toEqual({ ok: false, refusal: 'DECISION_AUTHORITY_NOT_ADOPTED' })
    const discipline = MATTER_TYPES.internal_discipline
    const history = [opened(), { act: 'hearing_scheduled', revision: 2, payload: {} }, { act: 'hearing_held', revision: 3, payload: {} }]
    expect(admitAct({ ...base, type: discipline, history, act: 'decided', payload: { outcome: 'reprimand', reasons: 'Found on the evidence' } }))
      .toEqual({ ok: false, refusal: 'DECISION_MANDATE_REQUIRED' })
    expect(admitAct({ ...base, type: discipline, history, act: 'decided', payload: { outcome: 'reprimand', reasons: 'Found on the evidence' }, decisionMandateId: 'm' }))
      .toMatchObject({ ok: true, decision: { mandateKind: 'governance_review', power: 'matter:discipline:decide' } })
  })

  it('keeps the order of a procedure: a discipline decision needs a hearing, an appeal needs a decision', () => {
    const type = MATTER_TYPES.internal_discipline
    expect(admitAct({ ...base, type, history: [opened()], act: 'decided', payload: { outcome: 'reprimand', reasons: 'x y z' }, decisionMandateId: 'm' }))
      .toMatchObject({ ok: false, refusal: 'OUT_OF_SEQUENCE' })
    expect(admitAct({ ...base, type, history: [opened()], act: 'appealed', payload: { grounds: 'Procedural unfairness' } }))
      .toMatchObject({ ok: false, refusal: 'OUT_OF_SEQUENCE' })
  })

  it('a statutory notice cannot be filed before it is served, and service needs evidence', () => {
    const type = MATTER_TYPES.human_rights_notice
    expect(admitAct({ ...base, type, history: [opened()], act: 'notice_filed', payload: { filedDay: '2026-03-01', forumRef: 'tribunal' }, evidenceRef: 'filing-1' }))
      .toMatchObject({ ok: false, refusal: 'OUT_OF_SEQUENCE' })
    expect(admitAct({ ...base, type, history: [opened()], act: 'notice_served', payload: { servedDay: '2026-02-01', method: 'registered mail' } }))
      .toEqual({ ok: false, refusal: 'EVIDENCE_REQUIRED' })
  })

  it('restricts the remedies of a policy grievance and never decides an outcome itself', () => {
    const type = MATTER_TYPES.final_binding_decision
    const payload = { decisionDay: '2026-04-01', decisionMakerRef: 'arbitrator', remedies: ['compensation'], summary: 'Award recorded' }
    const policyGrievance = { ...base, type, history: [opened()], act: 'decision_recorded', evidenceRef: 'award-1', decisionMandateId: 'm', openingPayload: { grievanceKind: 'policy' } }
    expect(admitAct({ ...policyGrievance, payload })).toMatchObject({ ok: false, refusal: 'REMEDY_NOT_PERMITTED', detail: 'compensation' })
    expect(admitAct({ ...policyGrievance, payload: { ...payload, remedies: ['declaration'] } })).toMatchObject({ ok: true })
    expect(admitAct({ ...policyGrievance, openingPayload: { grievanceKind: 'individual' }, payload })).toMatchObject({ ok: true })
  })

  it('only a designated handler records classified material in a restricted investigation', () => {
    const type = MATTER_TYPES.restricted_investigation
    const input = { ...base, type, history: [opened()], act: 'material_received', evidenceRef: 'doc-1', payload: { classification: 'classified', description: 'Investigation report' } }
    expect(admitAct({ ...input, actorRole: 'representative', actorIsOpener: false })).toEqual({ ok: false, refusal: 'HANDLER_REQUIRED' })
    expect(admitAct({ ...input, actorRole: 'handler' })).toMatchObject({ ok: true })
  })

  it('a closed matter accepts nothing but a governed reopening', () => {
    const type = MATTER_TYPES.human_rights_notice
    const history = [opened(), { act: 'notice_served', revision: 2, payload: {} }, { act: 'notice_filed', revision: 3, payload: {} }]
    expect(isClosed(history, type)).toBe(true)
    expect(admitAct({ ...base, type, history, act: 'note_recorded', payload: { note: 'Late note' } })).toEqual({ ok: false, refusal: 'MATTER_CLOSED' })
    expect(admitAct({ ...base, type, history, act: 'reopened', payload: { reason: 'New evidence' } })).toEqual({ ok: false, refusal: 'DECISION_AUTHORITY_NOT_ADOPTED' })
    expect(admitAct({ ...base, type, history: [opened()], act: 'reopened', payload: { reason: 'Not closed' } })).toEqual({ ok: false, refusal: 'NOT_REOPENABLE' })
  })

  it('derives the roster from recorded acts: grants and revocations, the opener first', () => {
    const roster = rosterOf([
      opened(),
      { act: 'party_granted', revision: 2, payload: { principalUserId: 'member-b', role: 'subject' } },
      { act: 'party_granted', revision: 3, payload: { principalUserId: 'body-c', role: 'body_member' } },
      { act: 'party_revoked', revision: 4, payload: { principalUserId: 'body-c', role: 'body_member' } },
    ])
    expect([...roster.entries()]).toEqual([['handler-a', 'handler'], ['member-b', 'subject']])
  })

  it('refuses a policy that names an unknown type or an act that is not a decision', () => {
    expect(governedMatterPolicySchema.safeParse({ schema: 'ue.governed-matters.v1', types: { nonsense: { decisions: {} } } }).success).toBe(false)
    expect(governedMatterPolicySchema.safeParse({
      schema: 'ue.governed-matters.v1',
      types: { internal_discipline: { decisions: { hearing_held: { mandateKind: 'governance_review', power: 'matter:x' } } } },
    }).success).toBe(false)
  })
})
