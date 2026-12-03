/** Canonical member history: append observations/corrections; never overwrite or delete evidence. */
import { z } from 'zod'
import { HistoryInstantSchema } from '@/lib/membership/history-instant'
import { withApi, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { isPrincipalId } from '@/lib/authority/store/executor'
import {
  correctMemberHistory,
  MemberHistoryError,
  readMemberHistory,
  recordMemberHistory,
} from '@/lib/membership/history-integrity'

export const dynamic = 'force-dynamic'
const observation = z
  .object({
    action: z.literal('record'),
    operationId: z.string().uuid(),
    title: z.string().trim().min(1).max(200),
    description: z.string().max(4000).nullable().optional(),
    eventDate: HistoryInstantSchema,
    visibleToMember: z.boolean().optional(),
  })
  .strict()
const correction = z
  .object({
    action: z.literal('correct'),
    operationId: z.string().uuid(),
    eventId: z.string().uuid(),
    reason: z.string().trim().min(1).max(1000),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().max(4000).nullable().optional(),
    visibleToMember: z.boolean().optional(),
  })
  .strict()
const command = z.discriminatedUnion('action', [observation, correction])

function translate(error: unknown): never {
  if (error instanceof MemberHistoryError) {
    if (error.status === 400) throw ApiError.badRequest(error.message)
    if (error.status === 403) throw ApiError.forbidden(error.message)
    if (error.status === 404) throw ApiError.notFound('Member history')
    throw ApiError.conflict(error.message)
  }
  throw error
}

export const GET = withApi(
  { auth: { required: true, minRole: 'member' } },
  async ({ params, request, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    if (!isPrincipalId(params.id)) throw ApiError.badRequest('Invalid member identity')
    const url = new URL(request.url)
    const rawLimit = url.searchParams.get('limit') ?? '50'
    if (!/^\d+$/.test(rawLimit)) throw ApiError.badRequest('Invalid page size')
    const limit = Number(rawLimit)
    const beforeDate = url.searchParams.get('beforeDate')
    const beforeId = url.searchParams.get('beforeId')
    if (Boolean(beforeDate) !== Boolean(beforeId))
      throw ApiError.badRequest('A complete history cursor is required')
    if (beforeDate && !HistoryInstantSchema.safeParse(beforeDate).success)
      throw ApiError.badRequest('Invalid history cursor')
    const include = url.searchParams.get('includeSuperseded')
    if (include !== null && include !== 'true' && include !== 'false')
      throw ApiError.badRequest('Invalid history mode')
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        readMemberHistory(tx, {
          organizationId,
          actorUserId: userId,
          memberUserId: params.id,
          limit,
          includeSuperseded: include === 'true',
          ...(beforeDate && beforeId ? { before: { date: beforeDate, id: beforeId } } : {}),
        }),
      )
    } catch (error) {
      return translate(error)
    }
  },
)

export const POST = withApi(
  { auth: { required: true, minRole: 'member' } },
  async ({ params, request, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    if (!isPrincipalId(params.id)) throw ApiError.badRequest('Invalid member identity')
    let body: unknown
    try {
      body = await request.json()
    } catch {
      throw ApiError.badRequest('Invalid JSON')
    }
    const parsed = command.safeParse(body)
    if (!parsed.success) throw ApiError.badRequest('Invalid history command')
    const context = { organizationId, actorUserId: userId, memberUserId: params.id }
    try {
      return await withRLSContext({ organizationId }, (tx) =>
        parsed.data.action === 'record'
          ? recordMemberHistory(tx, {
              ...context,
              ...parsed.data,
              eventDate: parsed.data.eventDate,
            })
          : correctMemberHistory(tx, { ...context, ...parsed.data }),
      )
    } catch (error) {
      return translate(error)
    }
  },
)

const immutable = async () => {
  throw ApiError.conflict(
    'History is retained. Append an audited correction through the history command instead.',
  )
}
export const PATCH = withApi({ auth: { required: true, minRole: 'member' } }, immutable)
export const DELETE = withApi({ auth: { required: true, minRole: 'member' } }, immutable)
