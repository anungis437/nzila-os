import { sql } from 'drizzle-orm'
import { organizations } from '@/db/schema'
import { ApiError } from '@/lib/api/errors'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'
import type { RLSTx } from '@/lib/db/with-rls-context'
import type { ProvisioningPlan, ProvisioningOrganization } from './provisioning-plan'

const VERSION = 'organization-hierarchy-v1'
const rowsOf = <T,>(result: unknown): T[] => Array.isArray(result) ? result : (result as { rows?: T[] }).rows ?? []
type Existing = {
  id: string; slug: string; name: string; organization_type: string; parent_id: string | null;
  charter_number: string | null; province_territory: string | null; hierarchy_path: string[];
  hierarchy_level: number; status: string; settings: Record<string, unknown> | null;
}

function same(row: Existing, item: ProvisioningOrganization, digest: string): boolean {
  const receipt = row.settings?.provisioning as { version?: string; digest?: string } | undefined
  return receipt?.version === VERSION && receipt.digest === digest && row.id === item.id && row.slug === item.slug
    && row.name === item.name && row.organization_type === item.organizationType && row.parent_id === item.parentId
    && row.charter_number === item.externalCode && row.province_territory === item.provinceTerritory
    && row.hierarchy_level === item.hierarchyLevel && JSON.stringify(row.hierarchy_path) === JSON.stringify(item.hierarchyPath)
    && row.status === 'inactive'
}

/** Platform tenancy writes and mandatory audit share the supplied system transaction. */
export async function executeProvisioningPlan(tx: RLSTx, plan: ProvisioningPlan, actor: { userId: string; organizationId: string }, mode: 'preview' | 'apply') {
  // System authority deliberately has SELECT/INSERT only. Identity advisory locks serialize this writer without an UPDATE grant.
  const locks = plan.organizations.flatMap(row => [`id:${row.id}`, `slug:${row.slug}`]).sort()
  for (const key of locks) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`organization-provision:${key}`}, 0))`)
  const ids = sql.join(plan.organizations.map(row => sql`${row.id}::uuid`), sql`, `)
  const slugs = sql.join(plan.organizations.map(row => sql`${row.slug}`), sql`, `)
  const existing = rowsOf<Existing>(await tx.execute(sql`
    SELECT id::text, slug, name, organization_type::text, parent_id::text, charter_number, province_territory,
           hierarchy_path, hierarchy_level, status, settings
      FROM organizations WHERE id IN (${ids}) OR slug IN (${slugs})
  `))
  const byId = new Map(existing.map(row => [row.id, row]))
  const bySlug = new Map(existing.map(row => [row.slug, row]))
  for (const item of plan.organizations) {
    const row = byId.get(item.id) ?? bySlug.get(item.slug)
    if (row && !same(row, item, plan.digest)) throw ApiError.conflict('An organization identity exists outside this unchanged provisioning plan')
  }
  const created = plan.organizations.filter(row => !byId.has(row.id))
  if (mode === 'apply') {
    for (const item of created) {
      await tx.insert(organizations).values({
        id: item.id, name: item.name, displayName: item.name, slug: item.slug,
        organizationType: item.organizationType, parentId: item.parentId,
        hierarchyPath: item.hierarchyPath, hierarchyLevel: item.hierarchyLevel,
        charterNumber: item.externalCode, provinceTerritory: item.provinceTerritory,
        status: 'inactive', clcAffiliated: false, memberCount: 0, activeMemberCount: 0,
        sectors: [], featuresEnabled: [], createdBy: actor.userId,
        settings: { provisioning: { version: VERSION, digest: plan.digest } },
      })
    }
    await persistAtomicAudit(tx, {
      organizationId: actor.organizationId, userId: actor.userId,
      action: 'organization.hierarchy.provision', resourceType: 'organizations',
      details: { planDigest: plan.digest, created: created.map(row => row.id), alreadyPresent: existing.map(row => row.id) },
    })
  }
  return {
    digest: plan.digest, mode, status: 'inactive' as const,
    organizations: plan.organizations,
    toCreate: created.map(row => row.id), alreadyPresent: existing.map(row => row.id),
  }
}
