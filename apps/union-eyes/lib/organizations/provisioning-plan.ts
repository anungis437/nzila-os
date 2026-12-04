import { createHash } from 'node:crypto'
import { z } from 'zod'
import { ORGANIZATION_TYPES } from '@/types/organization'
import { MAX_HIERARCHY_DEPTH } from '@/lib/utils/hierarchy-validation'

const organization = z.object({
  id: z.string().uuid().transform(value => value.toLowerCase()),
  name: z.string().trim().min(1).max(200),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(100),
  organizationType: z.enum(ORGANIZATION_TYPES).refine(value => value !== 'platform', 'Platform organizations cannot be provisioned'),
  parentId: z.string().uuid().transform(value => value.toLowerCase()).nullable(),
  externalCode: z.string().trim().min(1).max(100),
  provinceTerritory: z.string().trim().min(1).max(100),
}).strict()

export const provisioningRequest = z.object({
  mode: z.enum(['preview', 'apply']),
  organizations: z.array(organization).min(1).max(100),
  expectedDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
}).strict()

export type ProvisioningOrganization = z.infer<typeof organization> & { hierarchyPath: string[]; hierarchyLevel: number }
export interface ProvisioningPlan { digest: string; organizations: ProvisioningOrganization[] }

/** New hierarchies only: no attachment of existing institutions or implicit membership/authority. */
export function buildProvisioningPlan(input: z.infer<typeof organization>[]): ProvisioningPlan {
  const byId = new Map(input.map(row => [row.id, row]))
  for (const field of ['id', 'slug', 'externalCode'] as const) {
    if (new Set(input.map(row => row[field])).size !== input.length) throw new Error(`Duplicate organization ${field}`)
  }
  const resolved = new Map<string, ProvisioningOrganization>()
  const visiting = new Set<string>()
  function visit(id: string): ProvisioningOrganization {
    const previous = resolved.get(id)
    if (previous) return previous
    if (visiting.has(id)) throw new Error('The organization hierarchy contains a cycle')
    const row = byId.get(id)
    if (!row) throw new Error('Every parent must be part of this new hierarchy')
    visiting.add(id)
    const parent = row.parentId ? visit(row.parentId) : null
    const hierarchyPath = parent ? [...parent.hierarchyPath, parent.id] : []
    if (hierarchyPath.length > MAX_HIERARCHY_DEPTH) throw new Error('Organization hierarchy exceeds maximum depth')
    const result = { ...row, hierarchyPath, hierarchyLevel: hierarchyPath.length }
    visiting.delete(id)
    resolved.set(id, result)
    return result
  }
  const organizations = [...byId.keys()].sort().map(visit).sort((a, b) => a.hierarchyLevel - b.hierarchyLevel || a.id.localeCompare(b.id))
  const digest = createHash('sha256').update(JSON.stringify({ version: 1, organizations })).digest('hex')
  return { digest, organizations }
}
