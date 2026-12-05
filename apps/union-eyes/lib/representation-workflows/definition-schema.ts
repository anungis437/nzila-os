/** Browser-safe documentary record schemas shared by API and staff forms. */
import { z } from 'zod'
import { isCalendarDay } from '@/lib/deadline-engine/deadline-day'

const day = z.string().refine(isCalendarDay, 'must be a calendar day (YYYY-MM-DD)')
const ref = z.string().trim().min(1).max(200)
const text = z.string().trim().min(5).max(2000)

// ---------------------------------------------------------------------------------------------------------------------------
// Group participants

export const ParticipantInputSchema = z
  .object({
    memberUserId: ref,
    employerPortionRef: ref,
    consentForm: z.enum(['written_signature', 'electronic_signature', 'alternate_compliant_form']),
    consentEvidenceRef: ref,
    consentedAt: z.string().datetime({ offset: true }),
  })
  .strict()

export const WithdrawalInputSchema = z
  .object({ reason: text, evidenceRef: ref.nullable() })
  .strict()

export const RECORD_PAYLOAD_SCHEMAS = {
  employer_initiated_filing: z
    .object({
      employerRef: ref,
      employerCaseRef: ref,
      receivedOnDay: day,
      form: z.enum(['written', 'electronic', 'alternate_compliant_form']),
      employerAcknowledgementRef: ref.nullable(),
      summary: text,
    })
    .strict(),
  policy_filing: z
    .object({
      routeToFinalLevel: z.literal(true),
      requiredApprovals: z.number().int().min(1).max(10).optional(),
      summary: text,
    })
    .strict(),
  filing_approval: z
    .object({ decision: z.literal('approve'), note: z.string().trim().max(2000).nullable() })
    .strict(),
  final_level_handoff: z
    .object({
      signedOnDay: day,
      signingDelegationId: z.string().uuid(),
      receivingComponentRef: ref,
      packetDocumentRefs: z.array(ref).min(1).max(200),
      summary: text,
    })
    .strict(),
  handoff_receipt: z
    .object({ receivedOnDay: day, note: z.string().trim().max(2000).nullable() })
    .strict(),
  abandonment_review: z.object({
    outcome: z.enum(['confirm_abandonment', 'resume_escalation', 'reopen']),
    beyondControlRecordId: z.string().uuid().nullable(),
    mandateId: z.string().uuid(), evidenceRef: ref, note: text,
  }).strict().refine(value => value.outcome === 'confirm_abandonment' || value.beyondControlRecordId !== null,
    'resuming or reopening requires the exact reviewed beyond-control finding'),
  adjudicability_finding: z.object({
    decision: z.enum(['eligible', 'not_adjudicable']),
    mandateId: z.string().uuid(), evidenceRef: ref, note: text,
  }).strict(),
  adjudication_approval: z.object({ mandateId: z.string().uuid(), evidenceRef: ref, note: text }).strict(),
  adjudication_representation: z.object({ mandateId: z.string().uuid(), evidenceRef: ref, note: text }).strict(),
  abandonment: z
    .object({
      basis: z.enum(['written_abandonment', 'missed_escalation_finding']),
      evidenceRef: ref,
      missedDeadlineId: z.string().uuid().nullable(),
      note: text,
    })
    .strict()
    .refine(
      (a) => a.basis !== 'missed_escalation_finding' || a.missedDeadlineId !== null,
      'a missed-escalation finding names the deadline that was missed',
    ).refine(a => a.basis !== 'written_abandonment' || a.missedDeadlineId === null,
      'written abandonment is supported by its document, not an inferred missed deadline'),
  beyond_control_exception: z
    .object({ reason: text, evidenceRef: ref, affectedDeadlineId: z.string().uuid().nullable() })
    .strict(),
} as const

export type RecordKind = keyof typeof RECORD_PAYLOAD_SCHEMAS
export const RECORD_KINDS = Object.keys(RECORD_PAYLOAD_SCHEMAS) as RecordKind[]
