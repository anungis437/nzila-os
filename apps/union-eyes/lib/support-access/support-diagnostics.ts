import { sql } from 'drizzle-orm'
import { requireSupportGrantProgramme } from './support-grant-programme'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import { requirePlatformStaffAuthority } from '@/lib/platform/platform-staff'
import { PLATFORM_ORGANIZATION_ID } from '@/lib/authority/platform-organization'
import { ApiError } from '@/lib/api/framework'
import type { OperationalActor } from '@/lib/operations/control-contract'

/** A platform-bound transaction invokes the narrow purpose reader. No customer context is impersonated. */
export async function readSupportDiagnostics(
  actor: OperationalActor,
  targetOrganizationId: string,
  grantId: string,
) {
  if (actor.organizationId !== PLATFORM_ORGANIZATION_ID)
    throw ApiError.forbidden('Act from the platform organization for support diagnostics')
  await requirePlatformStaffAuthority(actor, 'platform.organization.manage')
  return withRLSContext(
    { organizationId: actor.organizationId, userId: actor.userId },
    async (tx) => {
      await requireSupportGrantProgramme(tx)
      const result = await tx.execute(
        sql`SELECT public.ue_support_diagnostic_snapshot(${targetOrganizationId}::uuid,${grantId}::uuid) AS snapshot`,
      )
      const row = (
        Array.isArray(result)
          ? result
          : (result as unknown as { rows: Array<{ snapshot: unknown }> }).rows
      )[0] as { snapshot: unknown } | undefined
      if (!row?.snapshot) throw ApiError.forbidden('Live purpose-specific support grant required')
      // Execution is recorded in the actor's platform tenant. The explicit target binding identifies the customer read;
      // it is never attributed to a fabricated customer session or represented as an organization administrator's read.
      await persistAtomicAudit(tx, {
        organizationId: actor.organizationId,
        userId: actor.userId,
        action: 'support_access.diagnostics.read',
        resourceType: 'ue_support_access_grants',
        resourceId: grantId,
        details: {
          targetOrganizationId,
          grantId,
          purpose: 'operational_diagnostics',
          projection: 'ingestion_state_counts',
          executionOrganizationId: actor.organizationId,
        },
      })
      return row.snapshot
    },
  ).catch((error: unknown) => {
    const failure = error as { code?: string; cause?: { code?: string } }
    if (failure?.code === '42501' || failure?.cause?.code === '42501')
      throw ApiError.forbidden(
        'A verified platform session and live purpose-specific support grant are required',
      )
    throw error
  })
}
