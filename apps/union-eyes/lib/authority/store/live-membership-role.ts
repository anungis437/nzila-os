/** A role is an eligibility fact from canonical identity membership, never the business roster mirror.
 * V2 uses the existing session-scoped reader on this same tenant transaction; no raw identity privilege is granted. */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { currentStateContextEnabled } from '@/lib/auth/canonical-bootstrap'

export async function liveMembershipRoleIn(
  tx: RLSTx,
  organizationId: string,
  userId: string,
): Promise<string | null> {
  const statement = currentStateContextEnabled()
    ? sql`SELECT user_id, organization_id::text, role, member_active, user_active, lifecycle_state
        FROM user_management.ue_authority_membership_rows(${organizationId}::uuid, ARRAY[${userId}]::text[])`
    : sql`SELECT m.user_id, m.organization_id::text, m.role, m.is_active AS member_active, u.is_active AS user_active, u.lifecycle_state
        FROM user_management.organization_users m JOIN user_management.users u ON u.user_id = m.user_id
        WHERE m.organization_id = ${organizationId}::uuid AND m.user_id = ${userId}`
  const result = (await tx.execute(statement)) as unknown
  const rows = (
    Array.isArray(result) ? result : ((result as { rows?: unknown[] })?.rows ?? [])
  ) as Array<{
    user_id: string
    organization_id: string
    role: string
    member_active: boolean
    user_active: boolean
    lifecycle_state: string
  }>
  if (rows.length !== 1) return null
  const row = rows[0]
  return row.user_id === userId &&
    row.organization_id === organizationId &&
    row.member_active === true &&
    row.user_active === true &&
    row.lifecycle_state === 'active'
    ? row.role
    : null
}
