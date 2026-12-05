import { describe, it, expect } from 'vitest'
import {
  participantFromForm,
  withdrawalFromForm,
  recordFromForm,
  representationUrl,
  RepresentationView,
} from '../model'
const UUID = 'aaaaaaaa-0000-4000-8000-000000000001'
const form = (values: Record<string, string>) => {
  const result = new FormData()
  for (const [k, v] of Object.entries(values)) result.set(k, v)
  return result
}
describe('staff documentary forms and actual API contracts', () => {
  it('does not infer consent time, offset or form and preserves recorded participant evidence', () => {
    const data = {
      memberUserId: 'actual-member',
      employerPortionRef: 'workplace-north',
      consentForm: 'alternate_compliant_form',
      consentEvidenceRef: 'written-consent-123',
      consentedAt: '2026-11-29T15:30',
      consentedAtOffset: '-05:00',
    }
    expect(participantFromForm(form(data))).toMatchObject({
      memberUserId: 'actual-member',
      consentForm: 'alternate_compliant_form',
      consentEvidenceRef: 'written-consent-123',
      consentedAt: '2026-11-29T15:30:00-05:00',
    })
    for (const missing of ['consentedAtOffset', 'consentedAt', 'consentEvidenceRef', 'consentForm'])
      expect(() => participantFromForm(form({ ...data, [missing]: '' }))).toThrow()
  })
  it('keeps withdrawal evidence optional and requires the actual reason', () => {
    expect(withdrawalFromForm(form({ reason: 'Participant asked to withdraw' }))).toEqual({
      reason: 'Participant asked to withdraw',
      evidenceRef: null,
    })
    expect(() => withdrawalFromForm(form({ reason: '' }))).toThrow()
  })
  it.each([
    [
      'employer_initiated_filing',
      {
        employerRef: 'employer',
        employerCaseRef: 'EMP-17',
        receivedOnDay: '2026-11-29',
        form: 'alternate_compliant_form',
        summary: 'Actual employer-initiated record',
      },
      null,
    ],
    ['policy_filing', { summary: 'Actual policy filing' }, null],
    ['filing_approval', { parentRecordId: UUID, note: 'My actual approval' }, UUID],
    [
      'final_level_handoff',
      {
        signedOnDay: '2026-11-29',
        signingDelegationId: UUID,
        receivingComponentRef: 'component',
        packetDocumentRefs: 'doc1\ndoc2',
        summary: 'Actual signed handoff',
      },
      null,
    ],
    ['handoff_receipt', { parentRecordId: UUID, receivedOnDay: '2026-11-29' }, UUID],
    [
      'abandonment',
      {
        basis: 'written_abandonment',
        evidenceRef: 'actual-written-evidence',
        note: 'Human finding on the record',
      },
      null,
    ],
    [
      'beyond_control_exception',
      { reason: 'Actual hospitalisation circumstance', evidenceRef: 'actual-evidence' },
      null,
    ],
  ] as const)('translates %s using the existing exact payload schema', (kind, fields, parent) => {
    const result = recordFromForm(kind, form(fields))
    expect(result.kind).toBe(kind)
    expect(result.parentRecordId).toBe(parent)
    if (kind === 'policy_filing') {
      expect(result.payload).toEqual({ routeToFinalLevel: true, summary: 'Actual policy filing' })
      expect(result.payload).not.toHaveProperty('requiredApprovals')
    }
    if (kind === 'filing_approval') expect(result.payload).not.toHaveProperty('actorOffice')
  })
  it('requires an actual missed deadline for missed-escalation findings and refuses nonexistent calendar days', () => {
    expect(() =>
      recordFromForm(
        'abandonment',
        form({
          basis: 'missed_escalation_finding',
          evidenceRef: 'doc',
          note: 'Human reason on actual source',
        }),
      ),
    ).toThrow()
    expect(() =>
      recordFromForm(
        'handoff_receipt',
        form({ parentRecordId: UUID, receivedOnDay: '2026-02-30' }),
      ),
    ).toThrow()
  })
  it('never invents a primary representation alias or action permissions', () => {
    expect(representationUrl(UUID, 'group-participants')).toBe(
      `/api/grievances/${UUID}/group-participants`,
    )
    expect(() => representationUrl('wrong', 'handoff-packets')).toThrow()
    expect(() => RepresentationView.parse({ records: [], approvals: [], handoffs: [] })).toThrow()
  })
})
