/** Invented browser-transport fixtures only; no authority or source-admission qualification. */
export const ORG = '11111111-1111-4111-8111-111111111111'
export const ID = '33333333-3333-4333-8333-333333333333'
export const SOURCE_ID = '55555555-5555-4555-8555-555555555555'
export const CBA = 'cccccccc-0000-4000-8000-000000000001'
export const source = {
  id: SOURCE_ID,
  kind: 'policy',
  title: 'Invented test policy',
  edition: '1',
  language: 'en',
  reference: 'Synthetic clause 1',
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  supersedesSourceId: null,
}
export function rule() {
  return {
    id: ID,
    key: 'sample-a/standard',
    version: 1,
    status: 'draft',
    origin: 'imported',
    source,
    applicability: {
      regime: 'invented',
      procedureRoute: 'individual',
      employerIds: '*',
      bargainingGroups: '*',
      classifications: '*',
    },
    effectiveFrom: '2026-01-01',
    effectiveTo: null,
    draftedBy: 'drafter',
    reviewedBy: null as string | null,
    adoptedBy: null as string | null,
    contentDigest: 'a'.repeat(64),
    stages: [{ key: 'L1', level: 1, label: 'First stage', waivable: false, isFinal: true }],
    transitions: [],
    clocks: [
      {
        key: 'Filing.V1',
        kind: 'filing_limit',
        stageKey: 'L1',
        triggerEvent: 'Notice/Received',
        receiptMode: 'occurrence',
        days: 10,
        calendar: {
          mode: 'calendar_days',
          weekendDays: [],
          holidays: 'not_applicable',
          rollForward: 'none',
        },
        holidayCalendarKey: null,
        pausable: false,
        extension: {
          permitted: false,
          mutualAgreementRequired: false,
          parentParticipationRequired: false,
          maxTotalCalendarDays: null,
        },
        sourceClause: 'Synthetic clause 1',
      },
    ],
    requiredDeterminations: ['Decision.A'],
    distinctDecisionMakerPerLevel: false,
    workflow: {
      policyApprovalOffices: ['regional_steward', 'arbitration_counsel'],
      statusStages: { submitted: 'L1', filed: 'L1', assigned: 'L1' },
      statusClocks: { submitted: ['Filing.V1'], filed: ['Filing.V1'] },
    },
  }
}
export const calendar = {
  id: '77777777-7777-4777-8777-777777777777',
  calendarKey: 'calendar/test',
  version: 1,
  status: 'reviewed',
  origin: 'human_authored',
  sourceReference: 'Synthetic source',
  coverageFrom: '2026-01-01',
  coverageTo: '2026-12-31',
  days: [],
  contentDigest: 'b'.repeat(64),
  draftedBy: 'calendar-author',
  reviewedBy: 'calendar-reviewer',
  adoptedBy: null,
}
export const envelope = (data: unknown) =>
  new Response(
    JSON.stringify({ success: true, data: { data }, timestamp: '2026-11-29T00:00:00Z' }),
    { headers: { 'content-type': 'application/json' } },
  )
