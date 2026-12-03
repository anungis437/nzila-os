/** Invented browser transport records only; authority/source/calculation behaviour is not mocked into qualification. */
import { rule, ORG } from './admin-fixtures'
export const CASE_ID = 'aaaaaaaa-0000-4000-8000-000000000001'
export const BINDING = 'bbbbbbbb-0000-4000-8000-000000000001'
export const FACT = 'dddddddd-0000-4000-8000-000000000001'
export const EXCEPTION = 'eeeeeeee-0000-4000-8000-000000000001'
export const DEADLINE = 'ffffffff-0000-4000-8000-000000000001'
export function caseRecord() {
  return {
    binding: {
      id: BINDING,
      agreement_id: null,
      regime: 'invented',
      procedure_route: 'individual',
      employer_ref: 'recorded-employer',
      bargaining_group: 'group-a',
      classification: 'class-a',
      matter_category: null,
      reference_day: '2027-03-01',
      determinations: { 'Decision.A': true },
    },
    facts: [
      {
        id: FACT,
        fact_kind: 'trigger',
        payload: { event: 'Notice/Received', receivedAt: '2027-03-15T10:15:00-04:00' },
        recorded_by: 'staff-test',
        recorded_at: '2027-03-15T14:16:00Z',
        voided_at: null as string | null,
        voided_by: null as string | null,
        void_reason: null as string | null,
      },
    ],
    exceptions: [] as Array<{
      id: string
      clock_key: string
      codes: string[]
      evidence_digest: string
      status: string
      raised_at: string
      resolved_by: string | null
      resolved_at: string | null
      resolution: string | null
    }>,
    deadlines: [] as Array<{
      id: string
      deadline_type: string
      due_date: string
      calculated_due_date: string | null
      confirmation_status: string
      status: string
      evidence_digest: string
    }>,
    permissions: { canManage: true, primaryArchived: false, canReadRuleLibrary: true },
  }
}
export const libraryRule = () => ({
  ...rule(),
  status: 'adopted',
  reviewedBy: 'human-reviewer',
  adoptedBy: 'human-adopter',
})
export { ORG }
