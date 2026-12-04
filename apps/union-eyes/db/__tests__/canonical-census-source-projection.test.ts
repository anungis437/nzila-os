import { expect, it } from 'vitest'
import { projectCanonicalCensus, type CensusFinding } from './canonical-census-source-projection'
const absent: CensusFinding = { table: 'retired', defects: ['TABLE_ABSENT'], columnsMissing: [], requiredUndeclared: [] }
const base = () => ({ findings: [absent], declared: [{ table: 'retired', columns: ['id'] }], physical: [],
  plannedTables: [] as string[], exclusions: [{ table: 'public.retired', reason: 'Source declares no live caller' }], canonicalAuth: [] })
it('accounts for an exact source-declared absence while retaining the raw finding', () => {
  const input = base(), result = projectCanonicalCensus(input)
  expect(result.rawFindings).toBe(input.findings)
  expect(result.accounted[0].finding).toBe(absent)
  expect(result.unexpected).toEqual([])
  expect(result.integrity).toEqual([])
})
it('does not excuse a new missing table without an explicit source exclusion', () => {
  expect(projectCanonicalCensus({ ...base(), exclusions: [] }).unexpected).toEqual([absent])
})
it('does not excuse a missing active source table even when another declaration is excluded', () => {
  expect(projectCanonicalCensus({ ...base(), plannedTables: ['retired'] }).unexpected).toEqual([absent])
})
it('refuses a supposedly excluded table that exists even if a declaration census sees no defect', () => {
  const result = projectCanonicalCensus({ ...base(), findings: [], physical: [{ table: 'retired', columns: ['id'] }] })
  expect(result.integrity).toEqual(['EXCLUDED_SOURCE_RELATION_PRESENT:public.retired'])
})
const auth = () => ({ findings: [{ table: 'user_management.users', defects: ['COLUMNS_MISSING'], columnsMissing: ['legacy'], requiredUndeclared: [] } as CensusFinding],
  declared: [{ table: 'user_management.users', columns: ['id', 'email', 'legacy'] }],
  physical: [{ table: 'user_management.users', columns: ['id', 'email'] }], plannedTables: ['user_management.users'],
  exclusions: [{ table: 'user_management.users', reason: 'Shared auth source supersedes duplicate declaration' }],
  canonicalAuth: [{ table: 'user_management.users', columns: ['id', 'email'] }] })
it('accounts only for the exact difference from the independent shared auth declaration', () => {
  const result = projectCanonicalCensus(auth())
  expect(result.accounted).toHaveLength(1)
  expect(result.unexpected).toEqual([])
  expect(result.integrity).toEqual([])
})
it('refuses a missing shared auth column, including a column absent from the duplicate declaration', () => {
  const input = auth()
  input.canonicalAuth[0].columns.push('current_source_only')
  const result = projectCanonicalCensus(input)
  expect(result.accounted).toEqual([])
  expect(result.unexpected).toHaveLength(1)
  expect(result.integrity).toEqual(['CANONICAL_AUTH_SOURCE_COLUMNS_DIFFER:user_management.users'])
})
it('does not excuse new missing or required columns under an otherwise valid source exclusion', () => {
  for (const finding of [
    { ...absent, defects: ['COLUMNS_MISSING'], columnsMissing: ['extra'] },
    { ...absent, requiredUndeclared: ['secret_required'] },
    { ...auth().findings[0], columnsMissing: ['legacy', 'email'] },
  ] as CensusFinding[]) {
    const input = finding.table === 'retired' ? base() : auth()
    expect(projectCanonicalCensus({ ...input, findings: [finding] }).unexpected).toEqual([finding])
  }
})
it('rejects duplicate evidence and duplicated source columns instead of silently overwriting them', () => {
  expect(() => projectCanonicalCensus({ ...base(), findings: [absent, absent] })).toThrow('CENSUS_FINDING_DUPLICATED')
  expect(() => projectCanonicalCensus({ ...base(), declared: [{ table: 'retired', columns: ['id', 'id'] }] })).toThrow('CENSUS_SOURCE_SHAPE_DUPLICATED')
})

it('does not excuse a superseded auth declaration without an active canonical replacement', () => {
  const result = projectCanonicalCensus({ ...auth(), plannedTables: [] })
  expect(result.accounted).toEqual([])
  expect(result.unexpected).toHaveLength(1)
  expect(result.integrity).toEqual(['CANONICAL_AUTH_SOURCE_NOT_PLANNED:user_management.users'])
})
