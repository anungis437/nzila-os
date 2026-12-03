import { z } from 'zod'
import { isCalendarDay } from '@/lib/deadline-engine/deadline-day'
export const DeadlineConfirmationInputSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('confirm') }).strict(),
  z.object({ action: z.literal('override'), overrideDueDate: z.union([z.string().datetime({ offset: true }), z.string().refine(isCalendarDay, 'must be an existing calendar day')]), overrideReason: z.string().trim().min(1).max(1000) }).strict(),
  z.object({ action: z.literal('supersede') }).strict(),
])
