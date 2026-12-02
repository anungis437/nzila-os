import { expect, it } from 'vitest'
import { assessCurrentPhysicalCoverage } from './canonical-post-apply-source-accounting'
const base = () => ({
  plannedTables: ['claims', 'user_management.users'],
  physicalTables: ['public.claims', 'user_management.users'],
  legacySkipped: ['historical_only'],
  decisions: [{ table: 'historical_only', classification: 'CONTAINED_NO_AUTHORITY', runtime: [] as string[], system: [] as string[] }],
})
it('accounts for an exact contained unselected absence while retaining every raw missing identity and no capability claim', () => {
  const input = base(), result = assessCurrentPhysicalCoverage(input)
  expect(result.rawLegacySkipped).toBe(input.legacySkipped)
  expect(result.accounted).toEqual([{ table: 'public.historical_only', sourceDecision: input.decisions[0], scope: 'CONSTRUCTION_ABSENCE_ONLY' }])
  expect(result.selectedMissing).toEqual([])
  expect(result.unexpected).toEqual([])
  expect(result.capabilityStatus).toBe('NOT_ASSESSED')
})
it('refuses every missing selected table, including a selected auth namespace and a table whose stale decision says contained', () => {
  for (const name of ['claims', 'user_management.users']) {
    const input = base(); input.physicalTables = input.physicalTables.filter(table => !table.endsWith(name))
    expect(assessCurrentPhysicalCoverage(input).selectedMissing).toEqual([name.includes('.') ? name : 'public.' + name])
  }
  const input = base(); input.plannedTables.push('historical_only')
  expect(assessCurrentPhysicalCoverage(input).unexpected).toEqual(['public.historical_only'])
})
it('refuses missing legacy tables without a decision or with active/latent authority instead of silently expanding an absence list', () => {
  expect(assessCurrentPhysicalCoverage({ ...base(), decisions: [] }).unexpected).toEqual(['public.historical_only'])
  for (const classification of ['TENANT_RLS_REQUIRED', 'SYSTEM_ONLY', 'LATENT_UNREACHABLE']) {
    const input = base(); input.decisions[0].classification = classification
    expect(assessCurrentPhysicalCoverage(input).unexpected).toEqual(['public.historical_only'])
  }
})
it('refuses a contained absence if either execution role has a declared privilege', () => {
  for (const role of ['runtime', 'system'] as const) {
    const input = base(); input.decisions[0][role].push('SELECT')
    expect(assessCurrentPhysicalCoverage(input).unexpected).toEqual(['public.historical_only'])
  }
})
it('refuses internally inconsistent missing evidence when the table actually exists', () => {
  const input = base(); input.physicalTables.push('historical_only')
  expect(assessCurrentPhysicalCoverage(input).unexpected).toEqual(['public.historical_only'])
})
it('preserves namespace identity rather than accepting a same-named table in another schema', () => {
  const input = base(); input.physicalTables = ['claims', 'public.users']
  expect(assessCurrentPhysicalCoverage(input).selectedMissing).toEqual(['user_management.users'])
})
it('rejects duplicated source, decisions and raw missing records before any census can appear smaller', () => {
  for (const key of ['plannedTables', 'physicalTables', 'legacySkipped'] as const) {
    const input = base(); input[key].push(input[key][0])
    expect(() => assessCurrentPhysicalCoverage(input)).toThrow('CURRENT_COVERAGE_DUPLICATE')
  }
  const input = base(); input.decisions.push({ ...input.decisions[0], table: 'public.historical_only' })
  expect(() => assessCurrentPhysicalCoverage(input)).toThrow('CURRENT_COVERAGE_DUPLICATE_DECISION')
})
it('rejects unqualified SQL text and malformed relation identities instead of treating them as census data', () => {
  const input = base(); input.plannedTables = ['public.claims; DROP TABLE users']
  expect(() => assessCurrentPhysicalCoverage(input)).toThrow('CURRENT_COVERAGE_RELATION_ID_INVALID')
})
