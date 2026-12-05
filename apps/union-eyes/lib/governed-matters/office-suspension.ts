/**
 * Office suspension by an excluded-management appointment (UEQ-GOV-20). While a member's offices are suspended and not yet
 * reinstated, their membership title opens no route that requires more than membership: the title stays on the canonical
 * membership, but the office it names is not exercisable.
 *
 * Measured in the member's own tenant transaction: the member is a permanent party of the matter that suspends them, so the
 * matter is visible to exactly this check.
 */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'

export async function officeSuspendedIn(tx: RLSTx, organizationId: string, userId: string): Promise<boolean> {
  const result = (await tx.execute(sql`SELECT EXISTS(SELECT FROM public.ue_governed_matters m
      WHERE m.organization_id = ${organizationId}::uuid AND m.matter_type = 'excluded_management_appointment'
        AND m.subject_member_user_id = ${userId}
        AND (SELECT count(*) FILTER (WHERE a.act = 'offices_suspended') - count(*) FILTER (WHERE a.act = 'reinstated')
               FROM public.ue_governed_matter_acts a WHERE a.organization_id = m.organization_id AND a.matter_id = m.id) > 0) AS suspended`)) as unknown
  const row = (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? []))[0] as { suspended?: boolean } | undefined
  if (typeof row?.suspended !== 'boolean') throw new Error('office suspension could not be read')
  return row.suspended
}
