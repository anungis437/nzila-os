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
    expect(MATTER_TYPE_KEYS.length).toBe(21)
    for (const key of MATTER_TYPE_KEYS) expect(MATTER_TYPES[key].requirement).toMatch(/^UEQ-/)
  })

  it('keeps board and national-executive responsibilities in distinct authority domains', () => {
    const shared = { schema: 'ue.governed-matters.v1', types: { board_resolution: { decisions: {
      board_decided: { mandateKind: 'executive_office', power: 'approve' }, executive_decided: { mandateKind: 'executive_office', power: 'approve' } } } } }
    const parsed = governedMatterPolicySchema.safeParse(shared)
    expect(parsed.success).toBe(false)
    expect(JSON.stringify(parsed.error?.issues)).toContain('must be decided under different mandate kinds')
    const separated = { schema: 'ue.governed-matters.v1', types: { board_resolution: { decisions: {
      board_decided: { mandateKind: 'governance_review', power: 'issue_finding' }, executive_decided: { mandateKind: 'executive_office', power: 'approve' } } } } }
    expect(governedMatterPolicySchema.safeParse(separated).success).toBe(true)
    const type = MATTER_TYPES.board_resolution
    const openedAs = (responsibility: string, equityGrantRef: string | null = null) => ({ act: 'opened', revision: 1, payload: { responsibility, summary: 'Synthetic resolution', equityGrantRef } })
    const policy = governedMatterPolicySchema.parse(separated)
    const decide = (responsibility: string, act: string, outcome: string, grant: string | null = null) =>
      admitAct({ ...base, type, policy, history: [openedAs(responsibility, grant)], openingPayload: openedAs(responsibility, grant).payload, act, payload: { outcome, reasons: 'Recorded reasons' }, decisionMandateId: 'm' })
    expect(decide('board', 'board_decided', 'adopted')).toMatchObject({ ok: true, decision: { mandateKind: 'governance_review' } })
    expect(decide('board', 'executive_decided', 'adopted')).toMatchObject({ ok: false, refusal: 'PRECONDITION_FAILED' })
    expect(decide('national_executive', 'board_decided', 'adopted')).toMatchObject({ ok: false, refusal: 'PRECONDITION_FAILED' })
    expect(decide('national_executive', 'executive_decided', 'adopted')).toMatchObject({ ok: true, decision: { mandateKind: 'executive_office' } })
    expect(decide('equity_grant_review', 'board_decided', 'grant_revoked', 'grant-1')).toMatchObject({ ok: true })
    expect(decide('equity_grant_review', 'board_decided', 'adopted', 'grant-1')).toMatchObject({ ok: false, refusal: 'PRECONDITION_FAILED' })
    expect(type.opening.safeParse({ responsibility: 'equity_grant_review', summary: 'Review', equityGrantRef: null }).success).toBe(false)
  })

  it('an excluded-management appointment must end after it starts, and both its decisions need adopted authority', () => {
    const type = MATTER_TYPES.excluded_management_appointment
    const opening = { position: 'Acting manager', reason: 'Temporary vacancy', effectiveFromDay: '2026-07-01' }
    expect(type.opening.safeParse({ ...opening, effectiveUntilDay: '2026-06-30' }).success).toBe(false)
    expect(type.opening.safeParse({ ...opening, effectiveUntilDay: '2026-09-30' }).success).toBe(true)
    expect(Object.keys((type.opening as unknown as { shape: object }).shape)).toEqual(['position', 'reason', 'effectiveFromDay', 'effectiveUntilDay'])
    const suspend = { officeMandateIds: ['11111111-1111-4111-8111-111111111111'], reasons: 'Appointment to management' }
    expect(admitAct({ ...base, type, history: [opened()], act: 'offices_suspended', payload: suspend, decisionMandateId: 'm' }))
      .toEqual({ ok: false, refusal: 'DECISION_AUTHORITY_NOT_ADOPTED' })
    expect(admitAct({ ...base, type, history: [opened()], act: 'reinstated', payload: { reasons: 'Appointment ended' }, decisionMandateId: 'm' }))
      .toMatchObject({ ok: false, refusal: 'OUT_OF_SEQUENCE' })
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

describe('democratic governance matters', () => {
  const withParams = (type: string, parameters: Record<string, number>, decisions: Record<string, { mandateKind: 'executive_office'; power: string }> = {}) =>
    governedMatterPolicySchema.parse({ schema: 'ue.governed-matters.v1', types: { [type]: { decisions, parameters } } })
  const admit = (type: string, history: RecordedAct[], act: string, payload: Record<string, unknown>, opening: Record<string, unknown>, policyIn: ReturnType<typeof withParams> | null, extra: Partial<Parameters<typeof admitAct>[0]> = {}) =>
    admitAct({ ...base, type: MATTER_TYPES[type], history, act, payload, openingPayload: opening, policy: policyIn, ...extra })

  it('a meeting enforces the adopted notice period and quorum, and a special meeting its declared agenda', () => {
    const opening = { meetingKind: 'special', meetingDay: '2026-06-10', noticeGivenDay: '2026-06-05', agendaItems: ['Strike mandate'] }
    expect(admit('general_meeting', [opened(opening)], 'quorum_recorded', { present: '40' }, opening, null)).toMatchObject({ refusal: 'PRECONDITION_FAILED', detail: /noticeDays/ })
    const policyIn = withParams('general_meeting', { noticeDays: 7, quorum: 25 })
    expect(admit('general_meeting', [opened(opening)], 'quorum_recorded', { present: '40' }, opening, policyIn)).toMatchObject({ detail: /less than 7 days/ })
    const timely = { ...opening, noticeGivenDay: '2026-05-30' }
    expect(admit('general_meeting', [opened(timely)], 'quorum_recorded', { present: '20' }, timely, policyIn)).toMatchObject({ detail: /quorum of 25/ })
    expect(admit('general_meeting', [opened(timely)], 'quorum_recorded', { present: '30' }, timely, policyIn)).toMatchObject({ ok: true })
    const held = [opened(timely), { act: 'quorum_recorded', revision: 2, payload: { present: '30' } }]
    expect(admit('general_meeting', held, 'motion_recorded', { agendaItem: 'Dues increase', motion: 'Raise dues', outcome: 'carried' }, timely, policyIn))
      .toMatchObject({ detail: /declared agenda/ })
  })

  it('a convention credentials delegates once, closes resolutions at the adopted deadline and only to credentialed delegates', () => {
    const opening = { conventionDay: '2026-09-20', agendaItems: ['Resolutions'] }
    const policyIn = withParams('convention', { resolutionDeadlineDays: 30, quorum: 1 })
    const credentialed = [opened(opening), { act: 'delegate_credentialed', revision: 2, payload: { delegateUserId: 'd-1', seat: 'delegate', eligibilitySessionId: '0b0e5b9e-0c1a-4f6e-8d2a-3e4f5a6b7c8d' } }]
    expect(admit('convention', credentialed, 'delegate_credentialed', { delegateUserId: 'd-1', seat: 'alternate', eligibilitySessionId: '0b0e5b9e-0c1a-4f6e-8d2a-3e4f5a6b7c8d' }, opening, policyIn, { evidenceRef: 'c' }))
      .toMatchObject({ detail: /already credentialed/ })
    const resolution = { resolutionRef: 'R-1', submittedDay: '2026-09-01', submittedByUserId: 'd-1', text: 'Be it resolved' }
    expect(admit('convention', credentialed, 'resolution_submitted', resolution, opening, policyIn)).toMatchObject({ detail: /30 days/ })
    expect(admit('convention', credentialed, 'resolution_submitted', { ...resolution, submittedDay: '2026-08-01', submittedByUserId: 'x-9' }, opening, policyIn))
      .toMatchObject({ detail: /credentialed delegate/ })
    expect(admit('convention', credentialed, 'resolution_submitted', { ...resolution, submittedDay: '2026-08-01' }, opening, policyIn)).toMatchObject({ ok: true })
    expect(admit('convention', credentialed, 'quorum_recorded', { present: '2' }, opening, policyIn)).toMatchObject({ detail: /more delegates present/ })
  })

  it('an election never mixes methods, acclaims only a sole nominee, records results after the window and appeals within the adopted period', () => {
    const opening = { office: 'President', method: 'electronic', timeZone: 'America/Toronto', windowOpensAt: '2026-10-01T13:00:00.000Z', windowClosesAt: '2026-10-03T21:00:00.000Z' }
    const nominated = [opened(opening), { act: 'nomination_recorded', revision: 2, payload: { nomineeUserId: 'n-1', nominatorRef: 'x' } }]
    expect(admit('election_conduct', nominated, 'paper_count_recorded', { countedAt: '2026-10-04T00:00:00.000Z', tally: ['n-1: 10'] }, opening, null, { evidenceRef: 'e' }))
      .toMatchObject({ detail: /never mixed/ })
    const policyIn = withParams('election_conduct', { appealDays: 10 }, { acclamation_declared: { mandateKind: 'executive_office', power: 'approve' }, result_recorded: { mandateKind: 'executive_office', power: 'approve' } })
    const two = [...nominated, { act: 'nomination_recorded', revision: 3, payload: { nomineeUserId: 'n-2', nominatorRef: 'y' } }]
    expect(admit('election_conduct', two, 'acclamation_declared', { electedUserId: 'n-1', reasons: 'Unopposed' }, opening, policyIn, { decisionMandateId: 'm' }))
      .toMatchObject({ detail: /exactly one nominee/ })
    expect(admit('election_conduct', nominated, 'acclamation_declared', { electedUserId: 'n-1', reasons: 'Unopposed' }, opening, policyIn, { decisionMandateId: 'm' })).toMatchObject({ ok: true })
    const result = { electedUserId: 'n-1', tieResolution: 'none', reasons: 'Most votes' }
    expect(admit('election_conduct', two, 'result_recorded', result, opening, policyIn, { decisionMandateId: 'm', now: new Date('2026-10-02T00:00:00Z') }))
      .toMatchObject({ detail: /after the voting window/ })
    const decidedHistory = [...two, { act: 'result_recorded', revision: 4, payload: result, recordedAt: '2026-10-04T00:00:00.000Z' }]
    expect(admit('election_conduct', decidedHistory, 'appeal_recorded', { grounds: 'Irregular count' }, opening, policyIn, { now: new Date('2026-10-20T00:00:00Z') }))
      .toMatchObject({ detail: /appeal window has closed/ })
    expect(admit('election_conduct', decidedHistory, 'appeal_recorded', { grounds: 'Irregular count' }, opening, policyIn, { now: new Date('2026-10-08T00:00:00Z') })).toMatchObject({ ok: true })
  })

  it('a vacancy is filled only after its declaration, by a nominee; a committee acts only within its term', () => {
    const opening = { office: 'Treasurer', summary: 'Resignation' }
    expect(admit('office_vacancy', [opened(opening)], 'nomination_recorded', { nomineeUserId: 'n-1', nominatorRef: 'x' }, opening, null)).toMatchObject({ refusal: 'OUT_OF_SEQUENCE' })
    const notVacant = [opened(opening), { act: 'vacancy_declared', revision: 2, payload: { outcome: 'not_vacant' } }]
    expect(admit('office_vacancy', notVacant, 'nomination_recorded', { nomineeUserId: 'n-1', nominatorRef: 'x' }, opening, null)).toMatchObject({ detail: /not declared/ })
    const committee = { committee: 'Bylaws', terms: 'Review the bylaws', termEndsDay: '2026-01-31' }
    expect(admit('committee', [opened(committee)], 'member_appointed', { memberUserId: 'm-1' }, committee, null, { now: new Date('2026-02-01T12:00:00Z') }))
      .toMatchObject({ detail: /term has ended/ })
  })
})
