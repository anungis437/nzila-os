import { expect, it } from 'vitest'
import { currentSelectedScalarDefault, currentSelectedVarcharWidth } from './canonical-schema-behaviour-source'
const source = 'apps/union-eyes/backend/test/models.py', digest = 'a'.repeat(64)
const field = () => ({ name: 'title', type: 'varchar(255)', notNull: true, hasClientDefault: true, clientDefault: 'received', defaultKind: 'SCALAR' })
const base = () => ({ tables: [{ name: 'selected', source, sourceDigest: digest, columns: [{ name: 'title', type: 'varchar(255)', notNull: true }] }],
  currentModels: { models: [{ table: 'selected', source, sourceDigest: digest, columns: [field()] }] }, sourceCommitments: { [source]: digest } })
it('uses the selected current width without a legacy ceiling or live database oracle', () => {
  expect(currentSelectedVarcharWidth(base(), 'selected', 'title', source)).toBe(255)
  const input = base(); input.tables[0].columns[0].type = 'varchar(127)'; input.currentModels.models[0].columns[0].type = 'varchar(127)'
  expect(currentSelectedVarcharWidth(input, 'selected', 'title', source)).toBe(127)
})
it('refuses stale selected type or nullability rather than treating a narrower source as physical drift', () => {
  for (const change of ['type', 'null']) {
    const input = base()
    if (change === 'type') input.tables[0].columns[0].type = 'varchar(500)'
    else input.tables[0].columns[0].notNull = false
    expect(() => currentSelectedVarcharWidth(input, 'selected', 'title', source)).toThrow('BEHAVIOUR_SELECTED_SOURCE_FIELD_REQUIRED')
  }
})
it('refuses absent or duplicated selected table/model/field identities', () => {
  const changes = [
    (input: ReturnType<typeof base>) => { input.tables = [] },
    (input: ReturnType<typeof base>) => { input.tables.push(input.tables[0]) },
    (input: ReturnType<typeof base>) => { input.currentModels.models.push(input.currentModels.models[0]) },
    (input: ReturnType<typeof base>) => { input.tables[0].columns.push(input.tables[0].columns[0]) },
    (input: ReturnType<typeof base>) => { input.currentModels.models[0].columns = [] },
  ]
  for (const change of changes) { const input = base(); change(input); expect(() => currentSelectedVarcharWidth(input, 'selected', 'title', source)).toThrow(/BEHAVIOUR_SELECTED_SOURCE/) }
})
it('refuses an unbound source digest or a declaration owned by another source', () => {
  for (const change of [
    (input: ReturnType<typeof base>) => { input.tables[0].sourceDigest = 'b'.repeat(64) },
    (input: ReturnType<typeof base>) => { input.currentModels.models[0].source = 'unreviewed/models.py' },
    (input: ReturnType<typeof base>) => { input.sourceCommitments[source] = '' },
  ]) { const input = base(); change(input); expect(() => currentSelectedVarcharWidth(input, 'selected', 'title', source)).toThrow('BEHAVIOUR_SELECTED_SOURCE_FAMILY_REQUIRED') }
})
it('refuses unbounded, invalid or non-varchar type instead of inventing a limit', () => {
  for (const type of ['text', 'varchar', 'varchar(0)', 'varchar(1e3)', 'varchar(9007199254740992)']) {
    const input = base(); input.tables[0].columns[0].type = type; input.currentModels.models[0].columns[0].type = type
    expect(() => currentSelectedVarcharWidth(input, 'selected', 'title', source)).toThrow('BEHAVIOUR_SOURCE_VARCHAR_WIDTH_REQUIRED')
  }
})
it('supplies only the exact source client scalar without claiming a database default', () => {
  expect(currentSelectedScalarDefault(base(), 'selected', 'title', source)).toBe('received')
})
it('refuses callable, missing, object or nonfinite defaults without executing them', () => {
  for (const change of [
    {defaultKind: 'CALLABLE'}, {hasClientDefault: false}, {clientDefault: {}}, {clientDefault: Number.NaN}, {clientDefault: undefined},
  ]) {
    const input = base(); Object.assign(input.currentModels.models[0].columns[0], change)
    expect(() => currentSelectedScalarDefault(input, 'selected', 'title', source)).toThrow('BEHAVIOUR_SOURCE_SCALAR_CLIENT_DEFAULT_REQUIRED')
  }
})
