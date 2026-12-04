import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { PLATFORM_ORGANIZATION_ID } from '@/lib/authority/platform-organization'
import { liveMembershipRoleIn } from '@/lib/authority/store/live-membership-role'
import { OperationalControlError, type OperationalActor } from './control-contract'

/** Canonical live membership, serialized with membership lifecycle writers. No case-content authority. */
export async function requireOperationalAdministrator(
  tx: RLSTx,
  actor: OperationalActor,
  related: string[] = [],
) {
  const ids = [...new Set([actor.userId, ...related])].sort()
  for (const userId of ids)
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`ue.case-mail.principal:${userId}`},0))`,
    )
  const result = await tx.execute(
    sql`SELECT NULLIF(current_setting('app.current_user_id',true),'') AS actor`,
  )
  const row = (
    Array.isArray(result) ? result : (result as unknown as { rows: Array<{ actor: string }> }).rows
  )[0] as { actor: string } | undefined
  if (row?.actor !== actor.userId) throw new OperationalControlError('forbidden')
  const allowed = (role: string | null) =>
    role !== null &&
    (actor.organizationId === PLATFORM_ORGANIZATION_ID
      ? role === 'executive'
      : ['admin', 'president'].includes(role))
  const role = await liveMembershipRoleIn(tx, actor.organizationId, actor.userId)
  if (!allowed(role)) throw new OperationalControlError('forbidden')
  for (const userId of related) {
    const relatedRole = await liveMembershipRoleIn(tx, actor.organizationId, userId)
    if (!allowed(relatedRole)) throw new OperationalControlError('owner_unavailable')
  }
}
