/** Browser-only representation contracts. Staff record source evidence; no consent, office, approval or date is invented. */
import { z } from 'zod'
import {
  ParticipantInputSchema,
  WithdrawalInputSchema,
  RECORD_PAYLOAD_SCHEMAS,
  type RecordKind,
} from '../definition-schema'
import { text, optional, lines } from '@/lib/procedural-rules/client/model'
const id = z.string().uuid(),
  ref = z.string().min(1),
  count = z.number().int().nonnegative()
export const ParticipantView = z.object({
  id,
  member_user_id: ref,
  employer_portion_ref: ref,
  consent_form: z.enum(['written_signature', 'electronic_signature', 'alternate_compliant_form']),
  consent_evidence_ref: ref,
  consented_at: z.string(),
  withdrawn_at: z.string().nullable(),
  withdrawal_reason: z.string().nullable(),
})
const readiness = {
  readyToFile: z.boolean(),
  reasons: z.array(z.string()),
  activeParticipants: count,
  withdrawnParticipants: count,
  employerPortion: z.string().nullable(),
}
export const GroupView = z.object({
  isGroupGrievance: z.boolean(),
  participants: z.array(ParticipantView),
  ...readiness,
  permissions: z.object({ canManage: z.boolean() }),
})
export const ParticipantAnswer = z.object({ participantId: id, ...readiness })
export const RecordView = z.object({
  id,
  record_kind: z.enum([
    'employer_initiated_filing',
    'policy_filing',
    'filing_approval',
    'final_level_handoff',
    'handoff_receipt',
    'abandonment',
    'beyond_control_exception',
    'abandonment_review', 'adjudicability_finding', 'adjudication_approval', 'adjudication_representation',
  ]),
  parent_record_id: id.nullable(),
  actor_office: z.string().nullable(),
  payload: z.record(z.string(), z.unknown()),
  recorded_by: ref,
  recorded_at: z.string(),
})
const ApprovalView = z.object({
  recordId: id,
  required: count,
  approvals: count,
  distinctOffices: count,
  approved: z.boolean(),
})
export const RepresentationView = z.object({
  records: z.array(RecordView),
  approvals: z.array(ApprovalView),
  handoffs: z.array(z.object({ recordId: id, received: z.boolean() })),
  currentFilingReadiness: z.object({ readyToFile: z.boolean(), reasons: z.array(z.string()) }),
  permissions: z.object({
    canManage: z.boolean(),
    canAssemblePacket: z.boolean(),
    executiveOffice: z.string().nullable(),
    canSignHandoff: z.boolean(),
    approvableRecordIds: z.array(id),
    receivableRecordIds: z.array(id),
  }),
})
export const RecordAnswer = z.object({
  recordId: id,
  kind: RecordView.shape.record_kind,
  approvals: z.array(ApprovalView),
})
const ContentPolicy = z.object({
  mode: z.enum(['limited', 'internal']),
  artifact: z.literal('admitted_document_reference_manifest'),
  recipientCanReadInternal: z.boolean(),
  purpose: z.enum(['final_level_handoff', 'recipient_snapshot']),
})
export const PacketManifestView = z.object({
  version: ref,
  packetId: id,
  grievanceId: id,
  recipientUserId: ref,
  handoffRecordId: id.nullable(),
  assembledBy: ref,
  packetSha256: z.string().regex(/^[a-f0-9]{64}$/),
  contentPolicy: ContentPolicy.optional(),
  sections: z.array(z.object({ name: ref, count, sha256: z.string() })),
  documents: z.object({
    included: z.array(
      z
        .object({
          documentId: id,
          class: ref,
          basis: ref,
          contentSha256: z.string().nullable(),
          versionId: id.optional(),
          versionNo: z.number().optional(),
        })
        .passthrough(),
    ),
    withheld: z.array(
      z.object({
        documentId: id,
        class: ref,
        reason: ref,
        requiredAuthority: z.string().nullable(),
      }),
    ),
  }),
})
export const PacketAnswer = z.object({ packetId: id, manifest: PacketManifestView })
export const PacketList = z.array(
  z.object({
    id,
    recipient_user_id: ref,
    assembled_by: ref,
    assembled_at: z.string(),
    packet_sha256: z.string(),
    included_documents: count,
    withheld_documents: count,
    manifest: PacketManifestView,
  }),
)
export type GroupDisplay = z.infer<typeof GroupView>
export type RepresentationDisplay = z.infer<typeof RepresentationView>
export type PacketDisplay = z.infer<typeof PacketList>
export function representationUrl(
  grievanceId: string,
  collection: 'group-participants' | 'representation-records' | 'handoff-packets',
) {
  return `/api/grievances/${id.parse(grievanceId)}/${collection}`
}
export function participantFromForm(form: FormData) {
  const local = text(form, 'consentedAt'),
    offset = text(form, 'consentedAtOffset')
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(local) ||
    !/^([+-](0[0-9]|1[0-4]):[0-5][0-9]|Z)$/.test(offset) ||
    /^[+-]14:(?!00)/.test(offset)
  )
    throw new Error(
      'Enter the recorded consent time and UTC offset / Entrez l’heure du consentement et son décalage UTC consignés',
    )
  return ParticipantInputSchema.parse({
    memberUserId: text(form, 'memberUserId'),
    employerPortionRef: text(form, 'employerPortionRef'),
    consentForm: text(form, 'consentForm'),
    consentEvidenceRef: text(form, 'consentEvidenceRef'),
    consentedAt: local + (local.length === 16 ? ':00' : '') + offset,
  })
}
export const withdrawalFromForm = (form: FormData) =>
  WithdrawalInputSchema.parse({
    reason: text(form, 'reason'),
    evidenceRef: optional(form, 'evidenceRef'),
  })
export function recordFromForm(kind: RecordKind, form: FormData) {
  const payload: Record<RecordKind, () => unknown> = {
    employer_initiated_filing: () => ({
      employerRef: text(form, 'employerRef'),
      employerCaseRef: text(form, 'employerCaseRef'),
      receivedOnDay: text(form, 'receivedOnDay'),
      form: text(form, 'form'),
      employerAcknowledgementRef: optional(form, 'employerAcknowledgementRef'),
      summary: text(form, 'summary'),
    }),
    policy_filing: () => ({ routeToFinalLevel: true, summary: text(form, 'summary') }),
    filing_approval: () => ({ decision: 'approve', note: optional(form, 'note') }),
    final_level_handoff: () => ({
      signedOnDay: text(form, 'signedOnDay'),
      signingDelegationId: text(form, 'signingDelegationId'),
      receivingComponentRef: text(form, 'receivingComponentRef'),
      packetDocumentRefs: lines(text(form, 'packetDocumentRefs')),
      summary: text(form, 'summary'),
    }),
    handoff_receipt: () => ({
      receivedOnDay: text(form, 'receivedOnDay'),
      note: optional(form, 'note'),
    }),
    abandonment_review: () => ({ outcome: text(form, 'outcome'), beyondControlRecordId: optional(form, 'beyondControlRecordId'),
      mandateId: text(form, 'mandateId'), evidenceRef: text(form, 'evidenceRef'), note: text(form, 'note') }),
    adjudicability_finding: () => ({ decision: text(form, 'decision'), mandateId: text(form, 'mandateId'),
      evidenceRef: text(form, 'evidenceRef'), note: text(form, 'note') }),
    adjudication_approval: () => ({ mandateId: text(form, 'mandateId'), evidenceRef: text(form, 'evidenceRef'), note: text(form, 'note') }),
    adjudication_representation: () => ({ mandateId: text(form, 'mandateId'), evidenceRef: text(form, 'evidenceRef'), note: text(form, 'note') }),
    abandonment: () => ({
      basis: text(form, 'basis'),
      evidenceRef: text(form, 'evidenceRef'),
      missedDeadlineId: optional(form, 'missedDeadlineId'),
      note: text(form, 'note'),
    }),
    beyond_control_exception: () => ({
      reason: text(form, 'reason'),
      evidenceRef: text(form, 'evidenceRef'),
      affectedDeadlineId: optional(form, 'affectedDeadlineId'),
    }),
  }
  return {
    kind,
    payload: RECORD_PAYLOAD_SCHEMAS[kind].parse(payload[kind]()),
    parentRecordId:
      ['filing_approval', 'handoff_receipt', 'abandonment_review', 'adjudication_approval', 'adjudication_representation'].includes(kind)
        ? id.parse(text(form, 'parentRecordId'))
        : null,
  }
}
