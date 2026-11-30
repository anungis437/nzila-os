import {sqlIn} from '@/lib/db/sql-in'
/** Non-destructive resolution: bind an unbound stable source key to one existing canonical membership. Never merge people. */
import { membershipImportAuthorityIn } from './import-authority'
import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'drizzle-orm'
import type { z } from 'zod'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { importMemberships } from '@/lib/membership/import-memberships'
import {
  identityReviewDecisionSchema,
  identityReviewRequestSchema,
  type IdentityReviewEvent,
} from './contract'
import {
  MemberLifecycleError,
  organizationMemberAdminIn,
  resultRows,
  type MemberActor,
} from './service'
const columns = sql.raw(
  `id::text,review_id::text AS "reviewId",organization_id::text AS "organizationId",revision,status,origin,source_system AS "sourceSystem",external_member_id AS "externalMemberId",review_digest AS "reviewDigest",candidate_member_ids::text[] AS "candidateMemberIds",selected_member_id::text AS "selectedMemberId",evidence_ref AS "evidenceRef",note,recorded_by AS "recordedBy",to_char(recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "recordedAt",operation_id::text AS "operationId"`,
)
type Candidate = {
  id: string
  userId: string
  name: string
  email: string
  source: string | null
  externalId: string | null
}
async function candidatesIn(tx: RLSTx, a: MemberActor, ids: string[]) {
  return resultRows<Candidate>(
    await tx.execute(
      sql`SELECT id::text,user_id AS "userId",name,email,external_member_source AS source,external_member_id AS "externalId" FROM public.organization_members WHERE organization_id=${a.organizationId}::uuid AND ${sqlIn(sql`id`, ids)} ORDER BY id`,
    ),
  )
}
async function append(tx: RLSTx, a: MemberActor, r: Omit<IdentityReviewEvent, 'recordedAt'>) {
  const [event] = resultRows<IdentityReviewEvent>(
    await tx.execute(sql`INSERT INTO public.ue_member_identity_review_events(id,review_id,organization_id,revision,status,origin,source_system,external_member_id,review_digest,candidate_member_ids,selected_member_id,evidence_ref,note,recorded_by,operation_id)
 VALUES(${r.id}::uuid,${r.reviewId}::uuid,${a.organizationId}::uuid,${r.revision},${r.status},${r.origin},${r.sourceSystem},${r.externalMemberId},${r.reviewDigest},${sql.param(r.candidateMemberIds)}::uuid[],${r.selectedMemberId}::uuid,${r.evidenceRef},${r.note},${a.actorUserId},${r.operationId}::uuid) RETURNING ${columns}`),
  )
  await persistAtomicAudit(tx, {
    organizationId: a.organizationId,
    userId: a.actorUserId,
    action: 'member.identity_review.' + r.status,
    resourceType: 'ue_member_identity_review_events',
    resourceId: event.id,
    details: {
      reviewId: event.reviewId,
      reviewDigest: event.reviewDigest,
      selectedMemberId: event.selectedMemberId,
      operationId: event.operationId,
      noIdentityMerge: true,
    },
  })
  return { event, replay: false }
}
export async function openMemberIdentityReviewIn(
  tx: RLSTx,
  a: MemberActor,
  input: z.infer<typeof identityReviewRequestSchema>,
  origin: 'manual' | 'import' = 'manual',
) {
  const c = identityReviewRequestSchema.safeParse(input)
  if (!c.success) throw new MemberLifecycleError(400, 'Invalid identity review')
  const exec =
      origin === 'import'
        ? await membershipImportAuthorityIn(tx, a)
        : await organizationMemberAdminIn(tx, a, false),
    v = c.data
  const candidates = await candidatesIn(tx, a, v.candidateMemberIds)
  if (candidates.length !== v.candidateMemberIds.length)
    throw new MemberLifecycleError(404, 'A candidate membership was not found')
  await lockAuthorityReadSet(exec, {
    principalUserId: a.actorUserId,
    organizationId: a.organizationId,
    resourceIds: v.candidateMemberIds,
    relatedPrincipalIds: [],
  })
  if (origin === 'import') await membershipImportAuthorityIn(tx, a)
  else await organizationMemberAdminIn(tx, a, false)
  const digest = createHash('sha256')
    .update(
      JSON.stringify({
        sourceSystem: v.sourceSystem,
        externalMemberId: v.externalMemberId,
        candidateMemberIds: [...v.candidateMemberIds].sort(),
        evidenceRef: v.evidenceRef,
        note: v.note,
      }),
    )
    .digest('hex')
  const [prior] = resultRows<IdentityReviewEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_identity_review_events WHERE organization_id=${a.organizationId}::uuid AND operation_id=${v.operationId}::uuid`,
    ),
  )
  if (prior) {
    if (
      prior.status !== 'opened' ||
      prior.origin !== origin ||
      prior.reviewDigest !== digest ||
      prior.recordedBy !== a.actorUserId
    )
      throw new MemberLifecycleError(
        409,
        'This operation already names a different identity review',
      )
    return { event: prior, replay: true }
  }
  return append(tx, a, {
    id: randomUUID(),
    reviewId: randomUUID(),
    organizationId: a.organizationId,
    revision: 1,
    status: 'opened',
    origin,
    sourceSystem: v.sourceSystem,
    externalMemberId: v.externalMemberId,
    reviewDigest: digest,
    candidateMemberIds: [...v.candidateMemberIds].sort(),
    selectedMemberId: null,
    evidenceRef: v.evidenceRef,
    note: v.note,
    recordedBy: a.actorUserId,
    operationId: v.operationId,
  })
}
export async function decideMemberIdentityReviewIn(
  tx: RLSTx,
  a: MemberActor,
  reviewId: string,
  input: z.infer<typeof identityReviewDecisionSchema>,
) {
  const c = identityReviewDecisionSchema.safeParse(input)
  if (!c.success) throw new MemberLifecycleError(400, 'Invalid identity decision')
  const exec = await organizationMemberAdminIn(tx, a, false),
    v = c.data
  const [root] = resultRows<IdentityReviewEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_identity_review_events WHERE organization_id=${a.organizationId}::uuid AND review_id=${reviewId}::uuid ORDER BY revision DESC LIMIT 1`,
    ),
  )
  if (!root) throw new MemberLifecycleError(404, 'Identity review not found')
  const nextCandidates =
    v.decision === 'review_candidates' ? [...v.candidateMemberIds!].sort() : root.candidateMemberIds
  const candidates = await candidatesIn(tx, a, nextCandidates),
    selected = candidates.find((x) => x.id === v.selectedMemberId)
  if (candidates.length !== nextCandidates.length)
    throw new MemberLifecycleError(404, 'A candidate membership was not found')
  if (v.decision === 'resolve' && !selected)
    throw new MemberLifecycleError(409, 'Choose one recorded candidate')
  await lockAuthorityReadSet(exec, {
    principalUserId: a.actorUserId,
    organizationId: a.organizationId,
    resourceIds: [...new Set([...root.candidateMemberIds, ...nextCandidates])],
    relatedPrincipalIds: selected ? [selected.userId] : [],
  })
  await organizationMemberAdminIn(tx, a, false)
  if (selected) {
    const current = (await candidatesIn(tx, a, [selected.id]))[0]
    if (!current || current.userId !== selected.userId)
      throw new MemberLifecycleError(409, 'The candidate identity changed; reload')
  }
  const [prior] = resultRows<IdentityReviewEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_identity_review_events WHERE organization_id=${a.organizationId}::uuid AND operation_id=${v.operationId}::uuid`,
    ),
  )
  if (prior) {
    if (
      prior.reviewId !== reviewId ||
      prior.revision !== v.expectedRevision + 1 ||
      prior.status !==
        (v.decision === 'resolve'
          ? 'resolved'
          : v.decision === 'review_candidates'
            ? 'opened'
            : 'rejected') ||
      (v.decision === 'review_candidates' &&
        JSON.stringify(prior.candidateMemberIds) !== JSON.stringify(nextCandidates)) ||
      prior.selectedMemberId !== v.selectedMemberId ||
      prior.evidenceRef !== v.evidenceRef ||
      prior.note !== v.note ||
      prior.recordedBy !== a.actorUserId
    )
      throw new MemberLifecycleError(409, 'This operation already names a different resolution')
    return { event: prior, replay: true }
  }
  const [head] = resultRows<IdentityReviewEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_identity_review_events WHERE organization_id=${a.organizationId}::uuid AND review_id=${reviewId}::uuid ORDER BY revision DESC LIMIT 1`,
    ),
  )
  if (head.status !== 'opened' || head.revision !== v.expectedRevision)
    throw new MemberLifecycleError(409, 'The identity review changed; reload')
  if (selected) {
    const canonical = (
      await exec.query<{ user_id: string }>(
        'SELECT user_id FROM user_management.ue_authority_membership_rows($1::uuid,$2::text[]) WHERE user_id=$3',
        [a.organizationId, [selected.userId], selected.userId],
      )
    ).rows
    if (canonical.length !== 1)
      throw new MemberLifecycleError(
        409,
        'The selected roster row has no canonical member identity',
      )
    const outcome = await importMemberships(tx, a.organizationId, [
      {
        line: 1,
        userId: selected.userId,
        name: selected.name,
        email: selected.email,
        external: { source: root.sourceSystem, id: root.externalMemberId },
      },
    ])
    if (outcome.inserted || outcome.conflicts.length)
      throw new MemberLifecycleError(
        409,
        'The stable identity is already bound differently; no merge was performed',
      )
  }
  return append(tx, a, {
    ...root,
    id: randomUUID(),
    revision: head.revision + 1,
    status:
      v.decision === 'resolve'
        ? 'resolved'
        : v.decision === 'review_candidates'
          ? 'opened'
          : 'rejected',
    candidateMemberIds: nextCandidates,
    reviewDigest:
      v.decision === 'review_candidates'
        ? createHash('sha256')
            .update(
              JSON.stringify({
                sourceSystem: root.sourceSystem,
                externalMemberId: root.externalMemberId,
                candidateMemberIds: nextCandidates,
                evidenceRef: v.evidenceRef,
                note: v.note,
              }),
            )
            .digest('hex')
        : head.reviewDigest,
    selectedMemberId: v.selectedMemberId,
    evidenceRef: v.evidenceRef,
    note: v.note,
    recordedBy: a.actorUserId,
    operationId: v.operationId,
  })
}
export async function readMemberIdentityReviewsIn(tx: RLSTx, a: MemberActor, page = 1) {
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000)
    throw new MemberLifecycleError(400, 'Invalid identity review page')
  const exec = await organizationMemberAdminIn(tx, a)
  const events = resultRows<IdentityReviewEvent>(
    await tx.execute(
      sql`SELECT ${columns} FROM public.ue_member_identity_review_events WHERE organization_id=${a.organizationId}::uuid ORDER BY recorded_at DESC,id DESC LIMIT 101 OFFSET ${(page - 1) * 100}`,
    ),
  )
  const memberships = resultRows<{
    id: string
    userId: string
    name: string
    source: string | null
    externalId: string | null
  }>(
    await tx.execute(
      sql`SELECT id::text,user_id AS "userId",name,external_member_source AS source,external_member_id AS "externalId" FROM public.organization_members WHERE organization_id=${a.organizationId}::uuid ORDER BY id LIMIT 201 OFFSET ${(page - 1) * 200}`,
    ),
  )
  const canonical = new Set<string>()
  for (let offset = 0; offset < memberships.length; offset += 50) {
    const ids = memberships.slice(offset, offset + 50).map((x) => x.userId)
    for (const m of (
      await exec.query<{ user_id: string }>(
        'SELECT user_id FROM user_management.ue_authority_membership_rows($1::uuid,$2::text[])',
        [a.organizationId, ids],
      )
    ).rows)
      canonical.add(m.user_id)
  }
  const counts = resultRows<{ source: string | null; members: number; bound: number }>(
    await tx.execute(
      sql`SELECT external_member_source AS source,count(*)::int AS members,count(external_member_id)::int AS bound FROM public.organization_members WHERE organization_id=${a.organizationId}::uuid GROUP BY external_member_source ORDER BY external_member_source NULLS FIRST`,
    ),
  )
  return {
    organizationId: a.organizationId,
    events: events.slice(0, 100),
    hasMoreEvents: events.length > 100,
    candidates: memberships
      .slice(0, 200)
      .map((m) => ({ ...m, canonicalIdentity: canonical.has(m.userId) })),
    hasMoreCandidates: memberships.length > 200,
    sourceCounts: counts,
    page,
    noIdentityMerge: true,
  }
}
