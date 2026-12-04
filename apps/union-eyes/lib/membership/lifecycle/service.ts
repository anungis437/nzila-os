import { randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { bindSessionActor, isPrincipalId, isUuid } from '@/lib/authority/store/executor'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { canonicalHistoryInstant } from '@/lib/membership/history-instant'
import { factCommandSchema, type FactCommand, type FactEvent, type LifecycleView } from './contract'

import { MemberLifecycleError } from './errors'
export { MemberLifecycleError } from './errors'
export interface MemberActor {
  organizationId: string
  actorUserId: string
}
export const resultRows = <T>(r: unknown): T[] =>
  (Array.isArray(r) ? r : ((r as { rows?: T[] }).rows ?? [])) as T[]
export async function memberAuthorityIn(
  tx: RLSTx,
  actor: MemberActor,
  memberId: string,
  write: boolean,
) {
  if (!isUuid(memberId) || !isUuid(actor.organizationId) || !isPrincipalId(actor.actorUserId))
    throw new MemberLifecycleError(400, 'Invalid membership context')
  const exec = drizzleExecutor(tx)
  await bindSessionActor(exec, actor.actorUserId)
  const preliminary = (
    await exec.query<{ user_id: string }>(
      'SELECT user_id FROM public.organization_members WHERE organization_id=$1::uuid AND id=$2::uuid',
      [actor.organizationId, memberId],
    )
  ).rows[0]
  if (!preliminary) throw new MemberLifecycleError(404, 'Member not found')
  await lockAuthorityReadSet(exec, {
    principalUserId: actor.actorUserId,
    organizationId: actor.organizationId,
    resourceIds: [memberId],
    relatedPrincipalIds: [preliminary.user_id],
  })
  const [member] = resultRows<{ id: string; userId: string }>(
    await tx.execute(
      sql`SELECT id::text,user_id AS "userId" FROM public.organization_members WHERE organization_id=${actor.organizationId}::uuid AND id=${memberId}::uuid AND user_id=${preliminary.user_id} FOR UPDATE`,
    ),
  )
  if (!member) throw new MemberLifecycleError(409, 'The member identity changed; reload')
  const principals = (
    await exec.query<{
      user_id: string
      role: string
      member_active: boolean
      user_active: boolean
      lifecycle_state: string
    }>('SELECT * FROM user_management.ue_authority_membership_rows($1::uuid,$2::text[])', [
      actor.organizationId,
      [actor.actorUserId, member.userId],
    ])
  ).rows
  const live = principals.filter(
    (p) =>
      p.user_id === actor.actorUserId &&
      p.member_active &&
      p.user_active &&
      p.lifecycle_state === 'active',
  )
  const targets = principals.filter((p) => p.user_id === member.userId)
  if (live.length !== 1 || targets.length !== 1)
    throw new MemberLifecycleError(404, 'Canonical member not found')
  const canManage = live[0].role === 'admin'
  if ((write || actor.actorUserId !== member.userId) && !canManage)
    throw new MemberLifecycleError(
      403,
      'Current organization membership administration is required',
    )
  return { ...member, canManage }
}
const columns =
  sql.raw(`id::text,organization_id::text AS "organizationId",member_user_id AS "memberUserId",facet,value,revision,
 to_char(effective_from AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "effectiveFrom",
 CASE WHEN effective_until IS NULL THEN NULL ELSE to_char(effective_until AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') END AS "effectiveUntil",
 review_state AS "reviewState",evidence_ref AS "evidenceRef",note,recorded_by AS "recordedBy",
 to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt",operation_id::text AS "operationId"`)
export async function readMemberLifecycleIn(
  tx: RLSTx,
  actor: MemberActor,
  memberId: string,
  page = 1,
): Promise<LifecycleView> {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
    throw new MemberLifecycleError(400, 'Invalid history page')
  const member = await memberAuthorityIn(tx, actor, memberId, false)
  const scope = sql`organization_id=${actor.organizationId}::uuid AND member_user_id=${member.userId}`
  // An expired assertion becomes unknown; never revive older standing or representation facts.
  const active = resultRows<FactEvent>(
    await tx.execute(sql`SELECT * FROM
    (SELECT DISTINCT ON(facet) ${columns} FROM public.ue_member_lifecycle_events
     WHERE ${scope} AND effective_from<=transaction_timestamp() ORDER BY facet,effective_from DESC,revision DESC) latest
    WHERE "effectiveUntil" IS NULL OR "effectiveUntil"::timestamptz>transaction_timestamp()`),
  )
  const scheduled = resultRows<FactEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_lifecycle_events WHERE ${scope} AND effective_from>transaction_timestamp() ORDER BY effective_from,facet,revision LIMIT 101`,
    ),
  )
  if (scheduled.length > 100)
    throw new MemberLifecycleError(
      409,
      'Too many future facts; review the record before continuing',
    )
  const history = resultRows<FactEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_lifecycle_events WHERE ${scope} ORDER BY recorded_at DESC,id DESC LIMIT 51 OFFSET ${(page - 1) * 50}`,
    ),
  )
  const heads = resultRows<{ facet: string; revision: number }>(
    await tx.execute(
      sql`SELECT facet,max(revision)::int AS revision FROM public.ue_member_lifecycle_events WHERE ${scope} GROUP BY facet`,
    ),
  )
  return {
    organizationId: actor.organizationId,
    headRevisions: Object.fromEntries(heads.map((x) => [x.facet, x.revision])),
    memberId,
    memberUserId: member.userId,
    canManage: member.canManage,
    accountAccess: 'separate',
    current: active,
    scheduled,
    history: history.slice(0, 50),
    hasMore: history.length > 50,
  }
}
export async function recordMemberFactIn(
  tx: RLSTx,
  actor: MemberActor,
  memberId: string,
  input: FactCommand,
) {
  const parsed = factCommandSchema.safeParse(input)
  if (!parsed.success) throw new MemberLifecycleError(400, 'Invalid membership fact')
  const member = await memberAuthorityIn(tx, actor, memberId, true),
    c = parsed.data
  const prior = resultRows<FactEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_lifecycle_events WHERE organization_id=${actor.organizationId}::uuid AND operation_id=${c.operationId}::uuid`,
    ),
  )[0]
  const expected = {
    memberUserId: member.userId,
    facet: c.facet,
    value: c.value,
    revision: c.expectedRevision + 1,
    effectiveFrom: c.effectiveFrom,
    effectiveUntil: c.effectiveUntil,
    reviewState: c.reviewState,
    evidenceRef: c.evidenceRef,
    note: c.note,
    recordedBy: actor.actorUserId,
  }
  if (prior) {
    const same = Object.entries(expected).every(([k, v]) =>
      k === 'effectiveFrom' || k === 'effectiveUntil'
        ? v === null
          ? prior[k as keyof FactEvent] === null
          : canonicalHistoryInstant(String(prior[k as keyof FactEvent])) ===
            canonicalHistoryInstant(String(v))
        : prior[k as keyof FactEvent] === v,
    )
    if (!same)
      throw new MemberLifecycleError(409, 'This operation already names a different command')
    return { event: prior, replay: true }
  }
  const [head] = resultRows<{ revision: number }>(
    await tx.execute(
      sql`SELECT revision FROM public.ue_member_lifecycle_events WHERE organization_id=${actor.organizationId}::uuid AND member_user_id=${member.userId} AND facet=${c.facet} ORDER BY revision DESC LIMIT 1`,
    ),
  )
  if ((head?.revision ?? 0) !== c.expectedRevision)
    throw new MemberLifecycleError(409, 'The membership facts changed; reload before recording')
  const [event] = resultRows<FactEvent>(
    await tx.execute(sql`INSERT INTO public.ue_member_lifecycle_events(id,organization_id,member_user_id,facet,value,revision,effective_from,effective_until,review_state,evidence_ref,note,recorded_by,operation_id)
    VALUES(${randomUUID()}::uuid,${actor.organizationId}::uuid,${member.userId},${c.facet},${c.value},${c.expectedRevision + 1},${c.effectiveFrom}::timestamptz,${c.effectiveUntil}::timestamptz,${c.reviewState},${c.evidenceRef},${c.note},${actor.actorUserId},${c.operationId}::uuid) RETURNING ${columns}`),
  )
  await persistAtomicAudit(tx, {
    organizationId: actor.organizationId,
    userId: actor.actorUserId,
    action: 'member.lifecycle.fact_recorded',
    resourceType: 'ue_member_lifecycle_events',
    resourceId: event.id,
    details: {
      memberUserId: member.userId,
      facet: c.facet,
      revision: event.revision,
      operationId: c.operationId,
      reviewState: c.reviewState,
    },
  })
  return { event, replay: false }
}

export async function organizationMemberAdminIn(tx: RLSTx, actor: MemberActor, lock = true) {
  const exec = drizzleExecutor(tx)
  await bindSessionActor(exec, actor.actorUserId)
  if (lock)
    await lockAuthorityReadSet(exec, {
      principalUserId: actor.actorUserId,
      organizationId: actor.organizationId,
      resourceIds: [],
    })
  const row = (
    await exec.query<{ allowed: boolean }>(
      "SELECT user_management.auth_business_org_authorized($1::uuid,ARRAY['admin']::text[]) AS allowed",
      [actor.organizationId],
    )
  ).rows[0]
  if (row?.allowed !== true)
    throw new MemberLifecycleError(
      403,
      'Current organization membership administration is required',
    )
  return exec
}
