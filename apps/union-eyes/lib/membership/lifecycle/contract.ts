/** Documentary membership facts are independent of account, case, office, bargaining and voting authority. */
import { z } from 'zod'
import { HistoryInstantSchema, canonicalHistoryInstant } from '@/lib/membership/history-instant'

export const factValues = {
  represented_worker: ['represented', 'not_represented', 'unknown'],
  membership_card: ['recorded', 'not_recorded', 'withdrawn', 'unknown'],
  standing: ['in_standing', 'exception_recorded', 'not_in_standing', 'unknown'],
  representation_rights: ['recorded', 'restricted', 'requires_review', 'unknown'],
  democratic_rights: ['recorded', 'restricted', 'requires_review', 'unknown'],
  membership_status: [
    'pending',
    'active',
    'on_leave',
    'suspended',
    'inactive',
    'retired',
    'unknown',
  ],
  membership_category: ['regular', 'student', 'term', 'casual', 'workforce_adjusted', 'unknown'],
} as const
export const factKinds = Object.keys(factValues) as Array<keyof typeof factValues>
export type FactKind = keyof typeof factValues
const ref = z.string().trim().min(1).max(200)
export const factCommandSchema = z
  .object({
    operationId: z.uuid(),
    facet: z.enum(factKinds as [FactKind, ...FactKind[]]),
    value: z.string(),
    expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    effectiveFrom: HistoryInstantSchema,
    effectiveUntil: HistoryInstantSchema.nullable(),
    reviewState: z.enum(['documented', 'requires_review']),
    evidenceRef: ref,
    note: z.string().trim().max(2000).nullable(),
  })
  .strict()
  .superRefine((v, c) => {
    if (!(factValues[v.facet] as readonly string[]).includes(v.value))
      c.addIssue({ code: 'custom', message: 'Unsupported fact value', path: ['value'] })
    if (
      v.effectiveUntil &&
      (canonicalHistoryInstant(v.effectiveUntil) ?? '') <=
        (canonicalHistoryInstant(v.effectiveFrom) ?? '')
    )
      c.addIssue({
        code: 'custom',
        message: 'The end must follow the start',
        path: ['effectiveUntil'],
      })
  })
export type FactCommand = z.infer<typeof factCommandSchema>
export interface FactEvent {
  id: string
  organizationId: string
  memberUserId: string
  facet: FactKind
  value: string
  revision: number
  effectiveFrom: string
  effectiveUntil: string | null
  reviewState: 'documented' | 'requires_review'
  evidenceRef: string
  note: string | null
  recordedBy: string
  recordedAt: string
  operationId: string
}
export interface LifecycleView {
  organizationId: string
  memberId: string
  memberUserId: string
  canManage: boolean
  accountAccess: 'separate'
  headRevisions: Partial<Record<FactKind, number>>
  current: Array<FactEvent>
  scheduled: Array<FactEvent>
  history: FactEvent[]
  hasMore: boolean
}
export const transferActions = [
  'destination_confirmed',
  'source_reviewed',
  'completed',
  'disputed',
  'appealed',
  'resolved',
  'cancelled',
] as const
export const transferRequestSchema = z
  .object({
    operationId: z.uuid(),
    memberId: z.uuid(),
    destinationOrganizationId: z.uuid(),
    effectiveFrom: HistoryInstantSchema,
    evidenceRef: ref,
    consentEvidenceRef: ref,
    note: z.string().trim().max(2000).nullable(),
  })
  .strict()
export const transferActionSchema = z
  .object({
    operationId: z.uuid(),
    action: z.enum(transferActions),
    expectedRevision: z.number().int().positive(),
    evidenceRef: ref,
    note: z.string().trim().max(2000).nullable(),
  })
  .strict()
export type TransferRequest = z.infer<typeof transferRequestSchema>
export type TransferAction = z.infer<typeof transferActionSchema>
export interface TransferEvent {
  id: string
  transferId: string
  sourceOrganizationId: string
  destinationOrganizationId: string
  memberUserId: string
  revision: number
  action: 'requested' | (typeof transferActions)[number]
  effectiveFrom: string
  evidenceRef: string
  consentEvidenceRef: string
  note: string | null
  recordedBy: string
  recordedAt: string
  operationId: string
}

export const identityReviewRequestSchema = z
  .object({
    operationId: z.uuid(),
    sourceSystem: z.string().trim().min(1).max(100),
    externalMemberId: z.string().trim().min(1).max(255),
    candidateMemberIds: z
      .array(z.uuid())
      .min(0)
      .max(20)
      .refine((v) => new Set(v).size === v.length, 'Duplicate candidate'),
    evidenceRef: ref,
    note: z.string().trim().max(2000).nullable(),
  })
  .strict()
export const identityReviewDecisionSchema = z
  .object({
    operationId: z.uuid(),
    expectedRevision: z.number().int().positive(),
    decision: z.enum(['resolve', 'reject', 'review_candidates']),
    candidateMemberIds: z
      .array(z.uuid())
      .min(1)
      .max(20)
      .refine((v) => new Set(v).size === v.length, 'Duplicate candidate')
      .optional(),
    selectedMemberId: z.uuid().nullable(),
    evidenceRef: ref,
    note: z.string().trim().max(2000).nullable(),
  })
  .strict()
  .superRefine((v, c) => {
    if ((v.decision === 'review_candidates') !== (v.candidateMemberIds !== undefined))
      c.addIssue({
        code: 'custom',
        message: 'Only a candidate review supplies a new candidate set',
      })
    if ((v.decision === 'resolve') !== (v.selectedMemberId !== null))
      c.addIssue({
        code: 'custom',
        message: 'A resolution selects one actual candidate; rejection selects none',
      })
  })
export interface IdentityReviewEvent {
  id: string
  reviewId: string
  organizationId: string
  revision: number
  status: 'opened' | 'resolved' | 'rejected'
  origin: 'manual' | 'import'
  sourceSystem: string
  externalMemberId: string
  reviewDigest: string
  candidateMemberIds: string[]
  selectedMemberId: string | null
  evidenceRef: string
  note: string | null
  recordedBy: string
  recordedAt: string
  operationId: string
}
