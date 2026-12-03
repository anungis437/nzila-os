import { z } from 'zod'
import { isCalendarDay } from '@/lib/deadline-engine/deadline-day'

/** Only records created with an explicit member-disclosure decision use this server-owned classification. */
export const MEMBER_VISIBLE_DEADLINE_TYPE = 'ue_case_member_deadline_v1'

const day = z.string().refine(isCalendarDay, 'Invalid calendar day')
export const CreateCaseDeadline = z.object({ id: z.guid(), title: z.string().trim().min(1).max(200), dueDay: day }).strict()
const change = { id: z.guid(), version: z.string().min(1).max(80) }
export const ChangeCaseDeadline = z.discriminatedUnion('action', [
  z.object({ ...change, action: z.literal('reschedule'), dueDay: day }).strict(),
  z.object({ ...change, action: z.literal('complete') }).strict(),
  z.object({ ...change, action: z.literal('cancel') }).strict(),
])


export type CreateCaseDeadlineInput = z.infer<typeof CreateCaseDeadline>
export type ChangeCaseDeadlineInput = z.infer<typeof ChangeCaseDeadline>

export const CaseDeadlineWireSchema=z.object({
  id:z.guid(),title:z.string(),dueAt:z.string().datetime(),dueDay:day,status:z.enum(['pending','completed','cancelled']),version:z.string().min(1),
  canManage:z.boolean(),reminderHoldReason:z.enum(['procedural_review_required','primary_archived','legacy_confirmation_required','delivery_reconciliation_required']).nullable(),
}).strict()
export type CaseDeadlineWire=z.infer<typeof CaseDeadlineWireSchema>
export const CaseDeadlinesAnswerSchema=z.object({
  caseId:z.guid(),sourceKind:z.enum(['claim','grievance']),deadlines:z.array(CaseDeadlineWireSchema).max(200),
  canManage:z.boolean(),timeZone:z.string().min(1).max(120),remindersAvailable:z.boolean(),truncated:z.boolean(),
}).strict()
export type CaseDeadlinesAnswer=z.infer<typeof CaseDeadlinesAnswerSchema>
