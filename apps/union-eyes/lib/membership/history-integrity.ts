/** Member history is evidence, never membership, standing, assignment or access authority. */
import { randomUUID } from 'node:crypto'
import { and, desc, eq, getTableColumns, lt, or, sql } from 'drizzle-orm'
import { memberHistoryEvents } from '@/db/schema/member-profile-v2-schema'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { bindSessionActor, isPrincipalId, isUuid } from '@/lib/authority/store/executor'

import { canonicalHistoryInstant } from './history-instant'

type Event = Omit<typeof memberHistoryEvents.$inferSelect, 'eventDate'> & { eventDate: string }
// Cast in PostgreSQL before the driver's date decoder can truncate cursor/correction precision.
const eventSelection = {
  ...getTableColumns(memberHistoryEvents),
  eventDate: sql<string>`to_char(${memberHistoryEvents.eventDate} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
}
function exactInstant(value: Date | string): string {
  const instant = canonicalHistoryInstant(value)
  if (!instant) throw new MemberHistoryError(400, 'Invalid history date')
  return instant
}
export class MemberHistoryError extends Error {
  constructor(
    public readonly status: 400 | 403 | 404 | 409,
    message: string,
  ) {
    super(message)
  }
}
type Context = { organizationId: string; actorUserId: string; memberUserId: string }
type Command = Context & {
  operationId: string
  title?: string
  description?: string | null
  visibleToMember?: boolean
}
export type HistoryObservation = Command & { title: string; eventDate: Date | string }
export type HistoryCorrection = Command & { eventId: string; reason: string }

/** The existing auth-owned reader verifies a real live session; no compatibility UUID, email or role claim is an identity. */
async function authorize(tx: RLSTx, input: Context, writing: boolean) {
  if (
    !isUuid(input.organizationId) ||
    !isPrincipalId(input.actorUserId) ||
    !isPrincipalId(input.memberUserId)
  ) {
    throw new MemberHistoryError(400, 'Invalid member history context')
  }
  const exec = drizzleExecutor(tx)
  await bindSessionActor(exec, input.actorUserId)
  const rows = (
    await exec.query<{
      user_id: string
      organization_id: string
      role: string
      member_active: boolean
      user_active: boolean
      lifecycle_state: string
    }>(`SELECT * FROM user_management.ue_authority_membership_rows($1::uuid,$2::text[])`, [
      input.organizationId,
      [...new Set([input.actorUserId, input.memberUserId])],
    ])
  ).rows
  const actor = rows.filter(
    (row) =>
      row.user_id === input.actorUserId &&
      row.organization_id === input.organizationId &&
      row.member_active &&
      row.user_active &&
      row.lifecycle_state === 'active',
  )
  const target = rows.filter(
    (row) => row.user_id === input.memberUserId && row.organization_id === input.organizationId,
  )
  if (actor.length !== 1 || target.length !== 1)
    throw new MemberHistoryError(404, 'Member history not found')
  const administrator = actor[0].role === 'admin'
  if ((writing || input.actorUserId !== input.memberUserId) && !administrator) {
    throw new MemberHistoryError(403, 'Direct organization administration is required')
  }
  return administrator
}

async function lock(tx: RLSTx, input: Context) {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${'ue-member-history:' + input.organizationId + ':' + input.memberUserId},0))`,
  )
}

async function priorOperation(tx: RLSTx, input: Command) {
  if (!isUuid(input.operationId))
    throw new MemberHistoryError(400, 'A valid operation ID is required')
  return (
    await tx
      .select(eventSelection)
      .from(memberHistoryEvents)
      .where(
        and(
          eq(memberHistoryEvents.organizationId, input.organizationId),
          eq(memberHistoryEvents.operationId, input.operationId),
        ),
      )
      .limit(1)
  )[0]
}

function sameOperation(
  existing: Event,
  expected: Pick<
    Event,
    | 'userId'
    | 'actorId'
    | 'eventTitle'
    | 'eventDescription'
    | 'visibleToMember'
    | 'supersedesEventId'
    | 'correctionReason'
    | 'eventDate'
  >,
) {
  if (
    existing.identityState !== 'canonical' ||
    existing.userId !== expected.userId ||
    existing.actorId !== expected.actorId ||
    existing.eventTitle !== expected.eventTitle ||
    existing.eventDescription !== expected.eventDescription ||
    existing.visibleToMember !== expected.visibleToMember ||
    existing.supersedesEventId !== expected.supersedesEventId ||
    existing.correctionReason !== expected.correctionReason ||
    existing.eventDate !== expected.eventDate
  ) {
    throw new MemberHistoryError(
      409,
      'This operation ID already identifies a different history command',
    )
  }
  return existing
}

function title(value: string) {
  if (!value.trim() || value.length > 200)
    throw new MemberHistoryError(400, 'A title of at most 200 characters is required')
  return value.trim()
}

export async function recordMemberHistory(tx: RLSTx, input: HistoryObservation) {
  await authorize(tx, input, true)
  const eventDate = exactInstant(input.eventDate)
  if (new Date(eventDate).getTime() > Date.now()) {
    throw new MemberHistoryError(
      400,
      'The observation date must be a valid date in the past or present',
    )
  }
  const expected = {
    userId: input.memberUserId,
    actorId: input.actorUserId,
    eventTitle: title(input.title),
    eventDescription: input.description ?? null,
    visibleToMember: input.visibleToMember ?? true,
    supersedesEventId: null,
    correctionReason: null,
    eventDate,
  }
  await lock(tx, input)
  const prior = await priorOperation(tx, input)
  if (prior) return { event: sameOperation(prior, expected), repeated: true }
  const [event] = await tx
    .insert(memberHistoryEvents)
    .values({
      ...expected,
      eventDate: sql`${expected.eventDate}::timestamptz`,
      organizationId: input.organizationId,
      id: randomUUID(),
      createdAt: sql`transaction_timestamp()`,
      updatedAt: sql`transaction_timestamp()`,
      identityState: 'canonical',
      operationId: input.operationId,
      eventType: 'membership_observation',
      eventCategory: 'membership',
      isPublic: false,
      createdBy: input.actorUserId,
    })
    .returning(eventSelection)
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId,
    userId: input.actorUserId,
    action: 'member.history_event.record',
    resourceType: 'member_history_events',
    resourceId: event.id,
    details: {
      memberUserId: input.memberUserId,
      operationId: input.operationId,
      visibleToMember: event.visibleToMember,
    },
  })
  return { event, repeated: false }
}

export async function correctMemberHistory(tx: RLSTx, input: HistoryCorrection) {
  await authorize(tx, input, true)
  if (!isUuid(input.eventId) || !input.reason.trim() || input.reason.length > 1000) {
    throw new MemberHistoryError(
      400,
      'The exact history event and a correction reason are required',
    )
  }
  await lock(tx, input)
  const [parent] = await tx
    .select(eventSelection)
    .from(memberHistoryEvents)
    .where(
      and(
        eq(memberHistoryEvents.id, input.eventId),
        eq(memberHistoryEvents.organizationId, input.organizationId),
        eq(memberHistoryEvents.userId, input.memberUserId),
        eq(memberHistoryEvents.identityState, 'canonical'),
      ),
    )
    .limit(1)
  // An unresolved legacy UUID is never linked merely because its text happens to match an account ID.
  if (!parent) throw new MemberHistoryError(404, 'History event not found')
  const expected = {
    userId: parent.userId,
    actorId: input.actorUserId,
    eventTitle: input.title === undefined ? parent.eventTitle : title(input.title),
    eventDescription: input.description === undefined ? parent.eventDescription : input.description,
    visibleToMember: input.visibleToMember ?? parent.visibleToMember,
    supersedesEventId: parent.id,
    correctionReason: input.reason.trim(),
    eventDate: parent.eventDate,
  }
  const prior = await priorOperation(tx, input)
  if (prior) return { event: sameOperation(prior, expected), repeated: true }
  const [successor] = await tx
    .select({ id: memberHistoryEvents.id })
    .from(memberHistoryEvents)
    .where(eq(memberHistoryEvents.supersedesEventId, parent.id))
    .limit(1)
  if (successor)
    throw new MemberHistoryError(409, 'This event already has a correction; use the current event')
  const [event] = await tx
    .insert(memberHistoryEvents)
    .values({
      ...expected,
      eventDate: sql`${expected.eventDate}::timestamptz`,
      organizationId: input.organizationId,
      id: randomUUID(),
      createdAt: sql`transaction_timestamp()`,
      updatedAt: sql`transaction_timestamp()`,
      identityState: 'canonical',
      operationId: input.operationId,
      eventType: parent.eventType,
      eventCategory: parent.eventCategory,
      eventData: parent.eventData,
      metadata: parent.metadata,
      isPublic: false,
      createdBy: input.actorUserId,
    })
    .returning(eventSelection)
  await persistAtomicAudit(tx, {
    organizationId: input.organizationId,
    userId: input.actorUserId,
    action: 'member.history_event.correct',
    resourceType: 'member_history_events',
    resourceId: event.id,
    details: {
      memberUserId: input.memberUserId,
      supersedesEventId: parent.id,
      operationId: input.operationId,
      reason: input.reason.trim(),
      visibleToMember: event.visibleToMember,
    },
  })
  return { event, repeated: false }
}

export async function readMemberHistory(
  tx: RLSTx,
  input: Context & {
    limit: number
    includeSuperseded?: boolean
    before?: { date: Date | string; id: string }
  },
) {
  const administrator = await authorize(tx, input, false)
  if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100)
    throw new MemberHistoryError(400, 'Invalid page size')
  if (input.includeSuperseded && !administrator)
    throw new MemberHistoryError(403, 'Historical corrections require records administration')
  const conditions = [
    eq(memberHistoryEvents.organizationId, input.organizationId),
    eq(memberHistoryEvents.userId, input.memberUserId),
    eq(memberHistoryEvents.identityState, 'canonical'),
  ]
  if (!input.includeSuperseded)
    conditions.push(
      sql`NOT EXISTS (SELECT 1 FROM member_history_events successor WHERE successor.supersedes_event_id=${memberHistoryEvents.id})`,
    )
  if (!administrator) conditions.push(eq(memberHistoryEvents.visibleToMember, true))
  if (input.before) {
    if (!isUuid(input.before.id)) throw new MemberHistoryError(400, 'Invalid history cursor')
    const before = sql`${exactInstant(input.before.date)}::timestamptz`
    conditions.push(
      or(
        lt(memberHistoryEvents.eventDate, before),
        and(eq(memberHistoryEvents.eventDate, before), lt(memberHistoryEvents.id, input.before.id)),
      )!,
    )
  }
  const events = await tx
    .select(eventSelection)
    .from(memberHistoryEvents)
    .where(and(...conditions))
    .orderBy(desc(memberHistoryEvents.eventDate), desc(memberHistoryEvents.id))
    .limit(input.limit + 1)
  const hasNext = events.length > input.limit
  const page = events.slice(0, input.limit)
  const last = page.at(-1)
  return {
    events: page,
    nextCursor: hasNext && last ? { date: last.eventDate, id: last.id } : null,
  }
}
