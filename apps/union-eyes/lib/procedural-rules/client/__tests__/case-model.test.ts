import { describe, expect, it } from 'vitest'
import {
  procedureCaseUrl,
  procedureFactFromForm,
  procedureBindingFromForm,
  CaseProcedureView,
} from '../model'
const form = (values: Record<string, string>) => {
  const data = new FormData()
  for (const [k, v] of Object.entries(values)) data.set(k, v)
  return data
}
it('keeps identical public IDs on distinct primary and formal namespaces', () => {
  const id = 'aaaaaaaa-0000-4000-8000-000000000001'
  expect(procedureCaseUrl('claim', id)).toBe(`/api/cases/${id}/procedure`)
  expect(procedureCaseUrl('grievance', id)).toBe(`/api/grievances/${id}/procedure`)
  expect(() => procedureCaseUrl('claim', 'not-a-public-id')).toThrow()
})
it('requires an explicit recorded offset and preserves it rather than applying browser-local time', () => {
  const values = {
    event: 'Notice/Received',
    receivedAt: '2027-03-15T10:15',
    receivedAtOffset: '-04:00',
  }
  expect(procedureFactFromForm('trigger', form(values)).payload).toMatchObject({
    receivedAt: '2027-03-15T10:15:00-04:00',
  })
  expect(() =>
    procedureFactFromForm('trigger', form({ ...values, receivedAtOffset: '' })),
  ).toThrow()
  expect(() =>
    procedureFactFromForm('trigger', form({ ...values, receivedAtOffset: '+14:30' })),
  ).toThrow()
})
it('never turns an absent extension count into a source-backed zero or invented party', () => {
  const values = {
    clockKey: 'Filing.V1',
    agreedOnDay: '2027-03-15',
    form: 'Signed letter',
    extensionMode: 'additionalDays',
    additionalDays: '',
  }
  expect(() => procedureFactFromForm('extension', form(values))).toThrow()
  expect(
    procedureFactFromForm('extension', form({ ...values, additionalDays: '5' })).payload,
  ).toMatchObject({
    additionalDays: 5,
    unionPartyRef: null,
    employerPartyRef: null,
    parentPartyRef: null,
  })
  expect(
    procedureFactFromForm('extension', form({ ...values, additionalDays: '5' })).payload,
  ).not.toHaveProperty('newDueDay')
})
it('preserves explicit determinations while refusing contradictions rather than guessing assent', () => {
  const data = form({ 'determination.Recorded.A': 'false', confirmedDeterminations: 'Extra.B' })
  expect(procedureBindingFromForm(data, ['Recorded.A']).determinations).toEqual({
    'Recorded.A': false,
    'Extra.B': true,
  })
  data.set('confirmedDeterminations', 'Recorded.A')
  expect(() => procedureBindingFromForm(data, ['Recorded.A'])).toThrow(/contradictory/)
})
it('requires typed server permissions on a private procedure answer', () => {
  expect(
    CaseProcedureView.safeParse({ binding: null, facts: [], exceptions: [], deadlines: [] })
      .success,
  ).toBe(false)
})

describe('empowered procedural facts from the console form', () => {
  it('builds an extension decision and a governed pause, and refuses an abeyance without its mandate', async () => {
    const { procedureFactFromForm } = await import('../model')
    const form = (entries: Record<string, string>) => { const f = new FormData(); for (const [k, v] of Object.entries(entries)) f.set(k, v); return f }
    const ext = procedureFactFromForm('extension', form({ extensionMode: 'additionalDays', additionalDays: '5', agreedOnDay: '2027-03-10', form: 'written', clockKey: 'reply_l1', unionPartyRef: 'u', employerPartyRef: 'e', applicationDay: '2027-03-09', decisionKind: 'granted', decidedOnDay: '2027-03-10', decisionMandateId: '00000000-0000-4000-8000-0000000000aa', permittedLate: 'on' }))
    expect(ext.payload).toMatchObject({ applicationDay: '2027-03-09', decision: { kind: 'granted', decidedOnDay: '2027-03-10', permittedLate: true, mandateId: '00000000-0000-4000-8000-0000000000aa' } })
    const pause = procedureFactFromForm('pause', form({ startDay: '2027-03-03', reason: 'Synthetic', authority: 'x', pauseKind: 'joint_mediation', pauseUnionPartyRef: 'u', pauseEmployerPartyRef: 'e' }))
    expect(pause.payload).toMatchObject({ kind: 'joint_mediation', unionPartyRef: 'u', employerPartyRef: 'e' })
    expect(() => procedureFactFromForm('pause', form({ startDay: '2027-03-03', reason: 'Synthetic', authority: 'x', pauseKind: 'abeyance' }))).toThrow()
  })
})
