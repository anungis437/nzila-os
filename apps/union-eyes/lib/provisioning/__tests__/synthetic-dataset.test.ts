import { describe, expect, it } from 'vitest'
import {
  CI_PROFILE,
  NATIONAL_PROFILE,
  SYNTHETIC_EMAIL_DOMAIN,
  allocateExactly,
  buildSyntheticDataset,
  normalizeSeed,
  summarizeDataset,
  syntheticUuid,
  validateProfile,
} from '@/lib/provisioning/synthetic-dataset'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

describe('allocateExactly', () => {
  it('always sums to the total, whatever the weights', () => {
    for (const [total, weights] of [[12_500, [1, 2, 3, 4, 5]], [5_000, Array.from({ length: 22 }, (_, i) => 1 + (i % 7) / 3)], [7, [1, 1, 1]], [0, [3, 1]]] as const) {
      const parts = allocateExactly(total, weights)
      expect(parts.reduce((a, b) => a + b, 0)).toBe(total)
      expect(parts.every((p) => Number.isInteger(p) && p >= 0)).toBe(true)
    }
  })

  it('gives every part its minimum first, and refuses a minimum the total cannot cover', () => {
    const parts = allocateExactly(25, [100, 1, 1, 1, 1], 1)
    expect(Math.min(...parts)).toBeGreaterThanOrEqual(1)
    expect(parts.reduce((a, b) => a + b, 0)).toBe(25)
    expect(() => allocateExactly(3, [1, 1, 1, 1], 1)).toThrow(RangeError)
  })

  it('rejects invalid input', () => {
    expect(() => allocateExactly(-1, [1])).toThrow(RangeError)
    expect(() => allocateExactly(1.5, [1])).toThrow(RangeError)
    expect(() => allocateExactly(10, [])).toThrow(RangeError)
    expect(() => allocateExactly(10, [1, 0])).toThrow(RangeError)
    expect(() => allocateExactly(10, [1, Number.NaN])).toThrow(RangeError)
  })
})

describe('the national synthetic dataset', () => {
  const dataset = buildSyntheticDataset('qualification-2026', NATIONAL_PROFILE)
  const [national, unrelated] = dataset.tenants
  const summary = summarizeDataset(dataset)

  it('hits every population target exactly', () => {
    expect(summary.national).toMatchObject({
      nationalComponent: 1, affiliatedParent: 1, branches: 22, members: 12_500, cases: 5_000, bargainingGroups: 5, governanceTerms: 3,
    })
    expect(summary.unrelated.tenants).toBeGreaterThanOrEqual(1)
    expect(summary.national.memberLanguages.en + summary.national.memberLanguages.fr).toBe(12_500)
    expect(summary.national.memberLanguages.fr).toBeGreaterThan(0)
    expect(summary.national.memberLanguages.en).toBeGreaterThan(0)
    expect(summary.national.caseLanguages.fr).toBeGreaterThan(0)
  })

  it('allocates members and cases over branches, and members over bargaining groups, summing exactly', () => {
    const branches = national.organizations.filter((o) => o.role === 'branch')
    const perBranch = branches.map((b) => national.members.filter((m) => m.organizationId === b.id).length)
    expect(perBranch.reduce((a, b) => a + b, 0)).toBe(12_500)
    expect(Math.min(...perBranch)).toBeGreaterThan(0)
    const casesPerBranch = branches.map((b) => national.cases.filter((c) => c.organizationId === b.id).length)
    expect(casesPerBranch.reduce((a, b) => a + b, 0)).toBe(5_000)
    expect(national.bargainingGroups.reduce((n, g) => n + g.memberCount, 0)).toBe(12_500)
    for (const group of national.bargainingGroups) {
      expect(national.members.filter((m) => m.bargainingGroupId === group.id).length).toBe(group.memberCount)
    }
    // Members are held by branches only; the national component holds the groups and terms.
    const holders = new Set(national.members.map((m) => m.organizationId))
    expect([...holders].every((id) => branches.some((b) => b.id === id))).toBe(true)
    const component = national.organizations.find((o) => o.role === 'national_component')!
    expect(national.bargainingGroups.every((g) => g.organizationId === component.id)).toBe(true)
    expect(national.governanceTerms.every((t) => t.organizationId === component.id)).toBe(true)
  })

  it('builds the canonical hierarchy: affiliated parent → national component → branches', () => {
    const parent = national.organizations.find((o) => o.role === 'affiliated_parent')!
    const component = national.organizations.find((o) => o.role === 'national_component')!
    expect(parent).toMatchObject({ parentId: null, hierarchyPath: [], hierarchyLevel: 0 })
    expect(component).toMatchObject({ parentId: parent.id, hierarchyPath: [parent.id], hierarchyLevel: 1 })
    for (const branch of national.organizations.filter((o) => o.role === 'branch')) {
      expect(branch).toMatchObject({ parentId: component.id, hierarchyPath: [parent.id, component.id], hierarchyLevel: 2, organizationType: 'local' })
      expect(branch.order).toBeGreaterThan(component.order)
    }
  })

  it('gives every branch a distinct, fixed-width text code with leading zeros', () => {
    const codes = national.organizations.filter((o) => o.role === 'branch').map((o) => o.externalCode!)
    expect(new Set(codes).size).toBe(22)
    for (const code of codes) {
      expect(code).toMatch(/^0\d{4}$/)
      expect(typeof code).toBe('string')
    }
    expect(national.organizations.filter((o) => o.role === 'branch').every((o) => o.slug.endsWith(`-${o.externalCode}`))).toBe(true)
  })

  it('uses only synthetic identities on the reserved .example domain', () => {
    for (const member of [...national.members, ...unrelated.members]) {
      expect(member.email.endsWith(`@${SYNTHETIC_EMAIL_DOMAIN}`)).toBe(true)
      expect(member.userId.startsWith('synthetic:')).toBe(true)
      expect(member.externalMember.id).toMatch(/^0+\d+$/)
    }
    expect(SYNTHETIC_EMAIL_DOMAIN.endsWith('.example')).toBe(true)
  })

  it('keeps the unrelated tenant disjoint from the national structure', () => {
    const nationalIds = new Set([...national.organizations, ...national.members, ...national.cases, ...national.bargainingGroups].map((x) => x.id))
    for (const x of [...unrelated.organizations, ...unrelated.members, ...unrelated.cases, ...unrelated.bargainingGroups, ...unrelated.governanceTerms]) {
      expect(nationalIds.has(x.id)).toBe(false)
    }
    expect(unrelated.organizations).toHaveLength(1)
    expect(unrelated.organizations[0]).toMatchObject({ parentId: null, role: 'unrelated_tenant' })
    expect(unrelated.members.every((m) => m.organizationId === unrelated.organizations[0].id)).toBe(true)
  })

  it('has unique ids and case numbers that fit the canonical columns', () => {
    const ids = dataset.tenants.flatMap((t) => [...t.organizations, ...t.members, ...t.cases, ...t.employers, ...t.bargainingGroups, ...t.governanceTerms].map((x) => x.id))
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids.every((id) => UUID.test(id))).toBe(true)
    const numbers = dataset.tenants.flatMap((t) => t.cases.map((c) => c.number))
    expect(new Set(numbers).size).toBe(numbers.length)
    expect(Math.max(...numbers.map((n) => n.length))).toBeLessThanOrEqual(50)
    expect(Math.max(...dataset.tenants.flatMap((t) => t.organizations.map((o) => o.slug.length)))).toBeLessThanOrEqual(63)
  })

  it('defines three consecutive terms, the last one current, with vacant offices', () => {
    expect(national.governanceTerms.map((t) => [t.number, t.status, t.startsOn, t.endsOn])).toEqual([
      [1, 'concluded', '2019-01-01', '2021-12-31'],
      [2, 'concluded', '2022-01-01', '2024-12-31'],
      [3, 'active', '2025-01-01', '2027-12-31'],
    ])
    for (const term of national.governanceTerms) {
      expect(term.offices.map((o) => o.code)).toContain('president')
      expect(term.offices.every((o) => o.holderUserIds.length === 0)).toBe(true)
    }
  })
})

describe('determinism', () => {
  it('produces the same dataset for the same seed and profile, and a different one otherwise', () => {
    const a = summarizeDataset(buildSyntheticDataset('seed-a', CI_PROFILE))
    const b = summarizeDataset(buildSyntheticDataset('seed-a', CI_PROFILE))
    const c = summarizeDataset(buildSyntheticDataset('seed-b', CI_PROFILE))
    const d = summarizeDataset(buildSyntheticDataset('seed-a', NATIONAL_PROFILE))
    expect(a.digest).toBe(b.digest)
    expect(a.tag).toBe(b.tag)
    expect(c.digest).not.toBe(a.digest)
    expect(c.tag).not.toBe(a.tag)
    expect(d.tag).not.toBe(a.tag)
  })

  it('derives stable version-5-layout UUIDs', () => {
    expect(syntheticUuid('abcd1234', 'x')).toBe(syntheticUuid('abcd1234', 'x'))
    expect(syntheticUuid('abcd1234', 'x')).not.toBe(syntheticUuid('abcd1234', 'y'))
    expect(syntheticUuid('abcd1234', 'x')).toMatch(UUID)
  })

  it('pins the CI profile digest so an accidental generator change is visible', () => {
    const summary = summarizeDataset(buildSyntheticDataset('ci-native', CI_PROFILE))
    expect(summary.national).toMatchObject({ branches: 22, members: 440, cases: 176, bargainingGroups: 5, governanceTerms: 3 })
    expect(summary.digest).toMatchInlineSnapshot(`"476f7c3f3d76d89efd0dfa7a987c0a296820bec2aaf852e3d8acdd3e45eb7153"`)
  })
})

describe('input validation', () => {
  it('refuses unsafe seeds and impossible profiles', () => {
    expect(() => normalizeSeed('')).toThrow(RangeError)
    expect(() => normalizeSeed("x'; DROP TABLE organizations;--")).toThrow(RangeError)
    expect(() => normalizeSeed('a'.repeat(65))).toThrow(RangeError)
    expect(() => validateProfile({ ...CI_PROFILE, branches: 0 })).toThrow(RangeError)
    expect(() => validateProfile({ ...CI_PROFILE, national: { ...CI_PROFILE.national, members: 10 } })).toThrow(RangeError)
    expect(() => validateProfile({ ...CI_PROFILE, frenchShare: 2 })).toThrow(RangeError)
    expect(() => validateProfile({ ...CI_PROFILE, branchCodeWidth: 2 })).toThrow(RangeError)
  })
})
