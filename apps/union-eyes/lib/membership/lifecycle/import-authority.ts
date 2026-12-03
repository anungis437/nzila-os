/** Existing steward-floor CSV contract, confined to real local canonical membership. No hierarchy/platform title grants. */
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { bindSessionActor } from '@/lib/authority/store/executor'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import type { MembershipImportCandidate } from '@/lib/membership/import-memberships'
import { MemberLifecycleError, type MemberActor } from './service'
// executive/ceo/governance are the existing canonical-membership-role aliases for president/officer.
// Clerk has no steward-floor entry in the existing API guard; this change does not silently introduce one.
export const MEMBERSHIP_IMPORT_SOURCE_ROLES = [
  'admin',
  'president',
  'vice_president',
  'secretary_treasurer',
  'chief_steward',
  'officer',
  'steward',
  'executive',
  'ceo',
  'governance',
] as const
export async function membershipImportAuthorityIn(tx: RLSTx, a: MemberActor) {
  const exec = drizzleExecutor(tx)
  await bindSessionActor(exec, a.actorUserId)
  const rows = (
    await exec.query<{
      user_id: string
      organization_id: string
      role: string
      member_active: boolean
      user_active: boolean
      lifecycle_state: string
    }>('SELECT * FROM user_management.ue_authority_membership_rows($1::uuid,$2::text[])', [
      a.organizationId,
      [a.actorUserId],
    ])
  ).rows
  const live = rows.filter(
    (x) =>
      x.user_id === a.actorUserId &&
      x.organization_id === a.organizationId &&
      x.member_active &&
      x.user_active &&
      x.lifecycle_state === 'active' &&
      (MEMBERSHIP_IMPORT_SOURCE_ROLES as readonly string[]).includes(x.role.toLowerCase()),
  )
  if (live.length !== 1)
    throw new MemberLifecycleError(403, 'Current local membership import authority is required')
  return exec
}

/** Census grants no authority. Lock every affected principal before any roster update or quarantine append. */
export async function lockMembershipImportIn(
  tx: RLSTx,
  a: MemberActor,
  candidates: readonly MembershipImportCandidate[],
) {
  const exec = await membershipImportAuthorityIn(tx, a)
  const external = candidates.flatMap((c) => (c.external ? [c.external] : []))
  const rows = (
    await exec.query<{ id: string; user_id: string }>(
      `SELECT id::text,user_id FROM public.organization_members
     WHERE organization_id=$1::uuid AND (user_id=ANY($2::text[]) OR
       (external_member_source,external_member_id) IN
       (SELECT source,id FROM jsonb_to_recordset($3::jsonb) AS k(source text,id text))) ORDER BY id`,
      [a.organizationId, [...new Set(candidates.map((c) => c.userId))], JSON.stringify(external)],
    )
  ).rows
  await lockAuthorityReadSet(exec, {
    principalUserId: a.actorUserId,
    organizationId: a.organizationId,
    relatedPrincipalIds: [
      ...new Set([...candidates.map((c) => c.userId), ...rows.map((r) => r.user_id)]),
    ],
    resourceIds: rows.map((r) => r.id),
  })
  await membershipImportAuthorityIn(tx, a)
}

/** A previously bound exact source ID survives changed contact data. Only existing canonical tenant memberships qualify. */
export async function canonicalExternalMemberBindingsIn(
  tx: RLSTx,
  a: MemberActor,
  source: string,
  externalIds: readonly string[],
) {
  const exec = await membershipImportAuthorityIn(tx, a),
    ids = [...new Set(externalIds.filter(Boolean))]
  const bindings = new Map<string, string>()
  if (!source || ids.length === 0) return bindings
  const stored = (
    await exec.query<{ external_member_id: string; user_id: string }>(
      `SELECT external_member_id,user_id FROM public.organization_members WHERE organization_id=$1::uuid AND external_member_source=$2 AND external_member_id=ANY($3::text[]) ORDER BY id`,
      [a.organizationId, source, ids],
    )
  ).rows
  const people = [...new Set(stored.map((x) => x.user_id))],
    canonical = new Set<string>()
  for (let offset = 0; offset < people.length; offset += 50) {
    const found = (
      await exec.query<{ user_id: string; organization_id: string }>(
        'SELECT user_id,organization_id FROM user_management.ue_authority_membership_rows($1::uuid,$2::text[])',
        [a.organizationId, people.slice(offset, offset + 50)],
      )
    ).rows
    for (const p of found)
      if (
        p.organization_id === a.organizationId &&
        found.filter((x) => x.user_id === p.user_id).length === 1
      )
        canonical.add(p.user_id)
  }
  for (const row of stored)
    if (
      canonical.has(row.user_id) &&
      stored.filter((x) => x.external_member_id === row.external_member_id).length === 1
    )
      bindings.set(row.external_member_id, row.user_id)
  return bindings
}
