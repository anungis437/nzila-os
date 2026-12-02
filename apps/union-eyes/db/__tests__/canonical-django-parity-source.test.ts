import { expect, it } from 'vitest'
import { projectCanonicalDjangoParity, type ParityFinding } from './canonical-django-parity-source'

type Input = Parameters<typeof projectCanonicalDjangoParity>[0]
const digest = 'a'.repeat(64)
const source = 'apps/union-eyes/backend/example/models.py'
const defaultFinding: ParityFinding = { kind: 'DEFAULT_DIVERGES', app: 'example', model: 'Child', table: 'child', column: 'status', detail: { field: 'status', django: "'draft'", database: null } }
const fkFinding: ParityFinding = { kind: 'FK_DELETE_RULE_MISMATCH', app: 'example', model: 'Child', table: 'child', column: 'parent_id', detail: { field: 'parent', django: 'CASCADE', database: 'NO ACTION', risk: 'DB_BLOCKS_WHAT_ORM_CASCADES' } }
function input(): Input {
  const common = { type: 'text', notNull: true, primaryKey: false, unique: false, index: false, choices: [] }
  const column = { ...common, name: 'status', hasClientDefault: true, clientDefault: 'draft', defaultKind: 'SCALAR' as const, foreignKey: null }
  const foreign = { ...common, name: 'parent_id', type: 'uuid', hasClientDefault: false, clientDefault: null, defaultKind: 'NONE' as const, foreignKey: { table: 'parent', column: 'id', onDelete: 'CASCADE', databaseSemantics: 'NO ACTION DEFERRABLE INITIALLY DEFERRED' } }
  return {
    report: { measured: 1, strict: 1, summary: { DEFAULT_DIVERGES: 1, FK_DELETE_RULE_MISMATCH: 1 }, findings: [structuredClone(defaultFinding), structuredClone(fkFinding)] },
    models: [{ table: 'child', app: 'example', model: 'Child', source, sourceDigest: digest, columns: [column, foreign], uniqueTogether: [], constraints: [] }],
    tables: [{ name: 'child', source, sourceDigest: digest }],
    liveModels: [{ table: 'child', app: 'example', model: 'Child', source, sourceDigest: digest, columns: [
      { ...column, field: 'status', defaultRepresentation: "'draft'" },
      { ...foreign, field: 'parent', defaultRepresentation: null },
    ] }],
    physicalDefaults: [{ table: 'child', column: 'status', expression: null, identity: false, generated: false }],
    physicalForeignKeys: [{ table: 'child', columns: ['parent_id'], parent: 'parent', referenced: ['id'], onDelete: 'NO ACTION', onUpdate: 'NO ACTION', deferrable: true, initiallyDeferred: true, validated: true }],
    declaredServerDefaults: [],
  }
}
it('accounts only for exact current source contracts and retains all raw evidence', () => {
  const value = input(), result = projectCanonicalDjangoParity(value)
  expect(result.rawReport).toBe(value.report)
  expect(result.rawReport.strict).toBe(1)
  expect(result.rawReport.findings).toHaveLength(2)
  expect(result.accounted.map(row => row.finding)).toEqual(value.report.findings)
  expect(result.accounted[0].finding).toBe(value.report.findings[0])
  expect(result.integrity).toEqual([])
  expect(result.report).toMatchObject({ findings: [], strict: 0, summary: {} })
})
it('refuses a changed source digest or different selected source', () => {
  for (const mutate of [(v: Input) => { v.liveModels[0].sourceDigest = 'b'.repeat(64) }, (v: Input) => { v.tables[0].source = 'other.py' }]) {
    const value = input(); mutate(value)
    const result = projectCanonicalDjangoParity(value)
    expect(result.accounted).toEqual([])
    expect(result.integrity).toContain('PARITY_CURRENT_MODEL_SOURCE_DIFFERS:child')
  }
})
it('does not excuse a new missing table or column', () => {
  const value = input()
  for (const kind of ['TABLE_ABSENT', 'COLUMN_ABSENT']) {
    const finding = { ...defaultFinding, kind }
    value.report.findings = [finding]
    expect(projectCanonicalDjangoParity(value).report.findings).toEqual([finding])
  }
})
it('refuses a changed ORM default representation or physical-default report', () => {
  for (const detail of [{ ...defaultFinding.detail, django: "'published'" }, { ...defaultFinding.detail, database: "'draft'::text" }]) {
    const value = input(), finding = { ...defaultFinding, detail }
    value.report.findings = [finding]
    expect(projectCanonicalDjangoParity(value).report.findings).toEqual([finding])
  }
})
it('refuses a live client default that differs from the source-bound model metadata', () => {
  const value = input()
  value.liveModels[0].columns[0].clientDefault = 'published'
  const result = projectCanonicalDjangoParity(value)
  expect(result.report.findings).toContainEqual(defaultFinding)
  expect(result.integrity).toContain('PARITY_CURRENT_MODEL_FIELD_DIFFERS:child.status')
})
it('does not excuse a missing explicitly declared server default', () => {
  const value = input()
  value.declaredServerDefaults = [{ table: 'child', column: 'status' }]
  expect(projectCanonicalDjangoParity(value).report.findings).toContainEqual(defaultFinding)
})
it('does not trust a raw claim that a physical default is absent', () => {
  const value = input()
  value.physicalDefaults[0].expression = "'draft'::text"
  expect(projectCanonicalDjangoParity(value).report.findings).toContainEqual(defaultFinding)
  const changed = input()
  changed.physicalDefaults[0].expression = "'published'::text"
  const reported = { ...defaultFinding, detail: { ...defaultFinding.detail, database: "'published'::text" } }
  changed.report.findings = [reported]
  expect(projectCanonicalDjangoParity(changed).report.findings).toEqual([reported])
})
it('does not excuse primary keys, generated defaults or fields with no client default', () => {
  for (const mode of ['primary', 'generator', 'none'] as const) {
    const value = input(), column = value.models[0].columns[0], live = value.liveModels[0].columns[0]
    if (mode === 'primary') column.primaryKey = live.primaryKey = true
    if (mode === 'generator') column.defaultKind = live.defaultKind = 'AUDIT_NOW'
    if (mode === 'none') column.hasClientDefault = live.hasClientDefault = false
    expect(projectCanonicalDjangoParity(value).report.findings).toContainEqual(defaultFinding)
  }
})
it('finds altered FK actions even when a raw mismatch disappears', () => {
  const value = input()
  value.physicalForeignKeys[0].onDelete = 'CASCADE'
  value.report.findings = []
  const result = projectCanonicalDjangoParity(value)
  expect(result.integrity).toContain('PARITY_CURRENT_FOREIGN_KEY_SOURCE_DIFFERS:child.parent_id')
})
it('refuses altered FK targets, deferral, validation, tuple shape or duplicated constraints', () => {
  const mutations: ((v: Input) => void)[] = [
    v => { v.physicalForeignKeys[0].parent = 'other_parent' },
    v => { v.physicalForeignKeys[0].referenced = ['other_id'] },
    v => { v.physicalForeignKeys[0].deferrable = false },
    v => { v.physicalForeignKeys[0].initiallyDeferred = false },
    v => { v.physicalForeignKeys[0].validated = false },
    v => { v.physicalForeignKeys[0].columns.push('tenant_id') },
    v => { v.physicalForeignKeys.push(structuredClone(v.physicalForeignKeys[0])) },
  ]
  for (const mutate of mutations) {
    const value = input(); mutate(value)
    const result = projectCanonicalDjangoParity(value)
    expect(result.report.findings).toContainEqual(fkFinding)
    expect(result.integrity).toContain('PARITY_CURRENT_FOREIGN_KEY_SOURCE_DIFFERS:child.parent_id')
  }
})
it('does not account for a destructive FK mismatch', () => {
  const value = input(), finding = { ...fkFinding, detail: { ...fkFinding.detail, risk: 'DB_DESTROYS_WHAT_ORM_PROTECTS' } }
  value.report.findings = [finding]
  expect(projectCanonicalDjangoParity(value).report.findings).toEqual([finding])
})
it('rejects duplicated findings, source metadata and physical column evidence', () => {
  const changes: ((v: Input) => void)[] = [
    v => { v.report.findings.push(structuredClone(defaultFinding)) },
    v => { v.liveModels.push(structuredClone(v.liveModels[0])) },
    v => { v.physicalDefaults.push(structuredClone(v.physicalDefaults[0])) },
  ]
  for (const mutate of changes) {
    const value = input(); mutate(value)
    expect(() => projectCanonicalDjangoParity(value)).toThrow(/PARITY_.*DUPLICATED/)
  }
})
