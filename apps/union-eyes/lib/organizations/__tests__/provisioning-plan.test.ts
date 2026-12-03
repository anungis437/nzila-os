import { describe, expect, it } from 'vitest'
import { buildProvisioningPlan, provisioningRequest } from '../provisioning-plan'

const root = { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1', name: 'National organization', slug: 'national-example', organizationType: 'union' as const, parentId: null, externalCode: 'NAT-01', provinceTerritory: 'ON' }
const branch = { ...root, id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2', name: 'Branch', slug: 'branch-example', organizationType: 'local' as const, parentId: root.id, externalCode: 'BR-01' }

describe('organization hierarchy provisioning plan', () => {
  it('derives canonical hierarchy and the same digest independently of request order', () => {
    const plan = buildProvisioningPlan([branch, root])
    expect(plan).toEqual(buildProvisioningPlan([root, branch]))
    expect(plan.organizations[1]).toMatchObject({ parentId: root.id, hierarchyPath: [root.id], hierarchyLevel: 1, externalCode: 'BR-01' })
    expect(buildProvisioningPlan([root, { ...branch, name: 'Changed' }]).digest).not.toBe(plan.digest)
  })
  it.each(['id', 'slug', 'externalCode'] as const)('refuses duplicate %s identities', key => {
    expect(() => buildProvisioningPlan([root, { ...branch, [key]: root[key] }])).toThrow('Duplicate')
  })
  it('refuses cycles and attachment to an existing institution outside this new plan', () => {
    expect(() => buildProvisioningPlan([{ ...root, parentId: branch.id }, branch])).toThrow('cycle')
    expect(() => buildProvisioningPlan([branch])).toThrow('Every parent')
  })
  it('refuses platform creation, arbitrary authority/settings and oversized batches', () => {
    const parse = (organizations: unknown[]) => provisioningRequest.safeParse({ mode: 'preview', organizations })
    expect(parse([{ ...root, organizationType: 'platform' }]).success).toBe(false)
    expect(parse([{ ...root, settings: { role: 'executive' } }]).success).toBe(false)
    expect(parse(Array.from({ length: 101 }, () => root)).success).toBe(false)
  })
})
