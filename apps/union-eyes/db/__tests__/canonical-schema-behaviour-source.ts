/** Test fixture facts come from the qualified selected source, never observed target defaults. */
export interface CanonicalBehaviourSource {
  tables: readonly { name: string; source: string; sourceDigest: string; columns: readonly { name: string; type: string; notNull: boolean }[] }[]
  currentModels: { models: readonly { table: string; source: string; sourceDigest: string; columns: readonly {
    name: string; type: string; notNull: boolean; hasClientDefault: boolean; clientDefault: unknown; defaultKind?: string
  }[] }[] }
  sourceCommitments: Readonly<Record<string, string>>
}
function selectedField(plan: CanonicalBehaviourSource, table: string, column: string, source: string) {
  const tables = plan.tables.filter(row => row.name === table), models = plan.currentModels.models.filter(row => row.table === table)
  const selected = tables[0], model = models[0], digest = plan.sourceCommitments[source]
  if (tables.length !== 1 || models.length !== 1 || !/^[a-f0-9]{64}$/.test(digest ?? '') ||
      selected.source !== source || model.source !== source || selected.sourceDigest !== digest || model.sourceDigest !== digest)
    throw Error('BEHAVIOUR_SELECTED_SOURCE_FAMILY_REQUIRED:' + table)
  const selectedColumns = selected.columns.filter(row => row.name === column), modelColumns = model.columns.filter(row => row.name === column)
  const field = modelColumns[0], selectedColumn = selectedColumns[0]
  if (selectedColumns.length !== 1 || modelColumns.length !== 1 ||
      selectedColumn.type !== field.type || selectedColumn.notNull !== field.notNull)
    throw Error('BEHAVIOUR_SELECTED_SOURCE_FIELD_REQUIRED:' + table + '.' + column)
  return field
}
export function currentSelectedVarcharWidth(plan: CanonicalBehaviourSource, table: string, column: string, source: string): number {
  const field = selectedField(plan, table, column, source), match = field.type.match(/^(?:varchar|character varying)\(([1-9][0-9]*)\)$/)
  if (!match || !Number.isSafeInteger(Number(match[1]))) throw Error('BEHAVIOUR_SOURCE_VARCHAR_WIDTH_REQUIRED')
  return Number(match[1])
}
export function currentSelectedScalarDefault(plan: CanonicalBehaviourSource, table: string, column: string, source: string): string | number | boolean | null {
  const field = selectedField(plan, table, column, source), value = field.clientDefault
  if (!field.hasClientDefault || field.defaultKind !== 'SCALAR' ||
      !(value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)))
    throw Error('BEHAVIOUR_SOURCE_SCALAR_CLIENT_DEFAULT_REQUIRED')
  return value as string | number | boolean | null
}
