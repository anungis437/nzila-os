/**
 * Every served route in the capability families the registry once omitted is owned by a registry entry.
 *
 * The registry is the one place the product states what a capability really does. A family of routes that is served but
 * owned by no entry (or only by an entry that says NOT_IMPLEMENTED) makes the registry silently wrong. The route set is read
 * from the filesystem under each family root, so a route added to a family later fails here until an entry owns it.
 */
import { existsSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { CAPABILITY_REGISTRY, type Capability } from '../capability-registry'

const APP_ROOT = path.resolve(__dirname, '..', '..', '..')

/** Family roots: a directory (every route.ts beneath it belongs to the family) or one route file. */
const SERVED_FAMILIES: Readonly<Record<string, readonly string[]>> = {
  'procedural rules and case procedure': ['app/api/procedural-rules', 'app/api/cases/[caseId]/procedure', 'app/api/grievances/[id]/procedure'],
  'representation workflows and case decisions': ['app/api/grievances/[id]/representation-records', 'app/api/grievances/[id]/group-participants'],
  'handoff and external packets': [
    'app/api/grievances/[id]/handoff-packets',
    'app/api/grievances/[id]/external-packets',
    'app/api/grievances/[id]/external-recipients',
    'app/api/representation',
  ],
  'governance authority and steward appointment': [
    'app/api/governance/authority',
    'app/api/stewards/route.ts',
    'app/api/stewards/[id]/activate',
    'app/api/stewards/[id]/end',
  ],
  trusteeships: ['app/api/governance/trusteeships'],
  'governance instruments': ['app/api/governance/instruments'],
  'support access': ['app/api/admin/support-access', 'app/api/platform/support-access'],
  'inbound integration': ['app/api/admin/integrations/inbound', 'app/api/integrations/inbound'],
  'ingest manifests, person crosswalk and provenance': [
    'app/api/admin/ingest/manifests',
    'app/api/admin/ingest/person-crosswalk',
    'app/api/admin/ingest/documents',
  ],
  'member lifecycle, transfers and identity review': [
    'app/api/members/[id]/lifecycle',
    'app/api/membership-transfers',
    'app/api/member-identity-reviews',
    'app/api/admin/member-identity-reviews',
    'app/api/grievances/[id]/person-identity-reviews',
  ],
  'governed health-and-safety incident workflow': [
    'app/api/health-safety/incidents',
    'app/api/health-safety/committee-contexts',
    'app/api/health-safety/intake-followups',
  ],
  'operational incidents': ['app/api/admin/operations/incidents'],
}

const NOT_SERVING = new Set(['NOT_IMPLEMENTED', 'REMOVED', 'DEPRECATED'])

function routeFiles(relative: string): string[] {
  const absolute = path.join(APP_ROOT, relative)
  if (relative.endsWith('.ts')) return existsSync(absolute) ? [relative] : []
  if (!existsSync(absolute)) return []
  const found: string[] = []
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    const child = `${relative}/${entry.name}`
    if (entry.isDirectory() && entry.name !== '__tests__') found.push(...routeFiles(child))
    else if (entry.name === 'route.ts') found.push(child)
  }
  return found
}

/** ownedBy is relative to apps/union-eyes/; a few older entries carry the repository prefix. */
const normalize = (owned: string) => owned.replace(/^apps\/union-eyes\//, '')

const familyRoutes = new Map(Object.entries(SERVED_FAMILIES).map(([family, roots]) => [family, roots.flatMap(routeFiles).sort()]))
const ownersOf = (route: string): Capability[] => CAPABILITY_REGISTRY.filter((capability) => capability.ownedBy.some((owned) => normalize(owned) === route))
const familyOwners = [...new Set([...familyRoutes.values()].flat().flatMap(ownersOf))]

describe('served capability families in the registry', () => {
  it('reads a non-empty route set for every family root, so a moved family cannot pass vacuously', () => {
    const empty = Object.entries(SERVED_FAMILIES).flatMap(([family, roots]) => roots.filter((root) => routeFiles(root).length === 0).map((root) => `${family}: ${root}`))
    expect(empty).toEqual([])
  })

  it('owns every route.ts under every family by an entry that does not claim the capability is unserved', () => {
    const unowned: string[] = []
    for (const [family, routes] of familyRoutes) {
      for (const route of routes) {
        if (!ownersOf(route).some((capability) => !NOT_SERVING.has(capability.state))) unowned.push(`${family}: ${route}`)
      }
    }
    expect(unowned, `Served routes with no serving registry owner — add or correct an entry in capability-registry.ts:\n${unowned.join('\n')}`).toEqual([])
  })

  it('claims no more than the evidence: no owner of these families is REAL', () => {
    expect(familyOwners.filter((capability) => capability.state === 'REAL').map((capability) => capability.id)).toEqual([])
  })

  it('names only files that exist, in ownedBy and in the evidence of every owner', () => {
    const FILE = /(?:app|lib|db|components|e2e|scripts)\/[\w@.()[\]-]+(?:\/[\w@.()[\]-]+)*\.(?:tsx?|mjs)/g
    const missing: string[] = []
    for (const capability of familyOwners) {
      expect(capability.evidence.length, capability.id).toBeGreaterThan(0)
      for (const owned of capability.ownedBy) if (!existsSync(path.join(APP_ROOT, normalize(owned)))) missing.push(`${capability.id} ownedBy ${owned}`)
      for (const line of capability.evidence) {
        for (const [file] of line.matchAll(FILE)) if (!existsSync(path.join(APP_ROOT, file))) missing.push(`${capability.id} evidence ${file}`)
      }
    }
    expect(missing).toEqual([])
  })
})
