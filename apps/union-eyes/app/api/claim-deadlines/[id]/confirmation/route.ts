/** Primary deadline namespace fixes the real source; the service resolves and authorizes its public claim parent. */
import { withApi, ApiError, zUUID } from '@/lib/api/framework'
import { DeadlineConfirmationInputSchema } from '@/lib/cases/deadline-confirmation-contract'
import { confirmDeadline, overrideDeadline, supersedeDeadline } from '@/lib/services/deadline-confirmation-service'
import { isCalendarDay } from '@/lib/deadline-engine/deadline-day'
export const dynamic = 'force-dynamic'
export const POST = withApi({ auth: { required: true }, entitlement: 'grievance_case_suite', body: DeadlineConfirmationInputSchema,
  openapi: { tags: ['Cases'], summary: 'Confirm, override or supersede a primary case deadline' },
}, async ({ organizationId, userId, params, body }) => {
  if (!organizationId || !userId) throw ApiError.forbidden('Organization context required')
  if (!zUUID.safeParse(params.id).success) throw ApiError.notFound('Deadline')
  const base = { organizationId, actorId: userId, deadlineId: params.id, sourceTable: 'claim_deadlines' as const }
  const result = body.action === 'confirm' ? await confirmDeadline(base) : body.action === 'supersede' ? await supersedeDeadline(base)
    : await overrideDeadline({ ...base, overrideDueDate: isCalendarDay(body.overrideDueDate) ? body.overrideDueDate : new Date(body.overrideDueDate), overrideReason: body.overrideReason })
  if (!result) throw ApiError.notFound('Deadline')
  return { data: result }
})
