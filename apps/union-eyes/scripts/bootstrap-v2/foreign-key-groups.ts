/** Preserve a physical FK's tuple identity and MATCH SIMPLE null semantics in the security source contract. */
export interface SourceForeignKey {
  column: string
  table: string
  referencedColumn: string
  constraintColumns?: { column: string; referencedColumn: string }[]
}

export function sourceForeignKeyColumns(columns: readonly string[], referenced: readonly string[], table: string): SourceForeignKey[] {
  if (!columns.length || columns.length !== referenced.length || new Set(columns).size !== columns.length) {
    throw new Error('UE_V2_FOREIGN_KEY_TUPLE_REQUIRED')
  }
  const constraintColumns = columns.map((column, index) => ({ column, referencedColumn: referenced[index] }))
  return constraintColumns.map(entry => ({ ...entry, table,
    ...(columns.length > 1 ? { constraintColumns } : {}) }))
}

export function groupedForeignKeys(entries: readonly SourceForeignKey[]): Array<SourceForeignKey & { constraintColumns: { column: string; referencedColumn: string }[] }> {
  const result: Array<SourceForeignKey & { constraintColumns: { column: string; referencedColumn: string }[] }> = []
  const seen = new Set<string>()
  for (const entry of entries) {
    const columns = entry.constraintColumns ?? [{ column: entry.column, referencedColumn: entry.referencedColumn }]
    if (!columns.length || new Set(columns.map(column => column.column)).size !== columns.length
      || !columns.some(column => column.column === entry.column && column.referencedColumn === entry.referencedColumn)) {
      throw new Error('UE_V2_FOREIGN_KEY_GROUP_INVALID')
    }
    if (entry.constraintColumns) for (const column of columns) {
      if (!entries.some(other => other.table === entry.table && other.column === column.column
        && other.referencedColumn === column.referencedColumn
        && JSON.stringify(other.constraintColumns) === JSON.stringify(columns))) {
        throw new Error('UE_V2_FOREIGN_KEY_GROUP_INCOMPLETE')
      }
    }
    const key = JSON.stringify([entry.table, columns])
    if (!seen.has(key)) { seen.add(key); result.push({ ...entry, constraintColumns: columns }) }
  }
  return result
}

/** One EXISTS must match the same parent row; independent column membership checks are insufficient. */
export function foreignKeyTuplePredicate(
  table: string, entry: ReturnType<typeof groupedForeignKeys>[number],
  quote: (name: string) => string, ref: (name: string) => string,
) {
  const nullable = entry.constraintColumns.map(column => `${quote(column.column)} IS NULL`).join(' OR ')
  const match = entry.constraintColumns.map(column => `v2_fk.${quote(column.referencedColumn)} = ${quote(table)}.${quote(column.column)}`).join(' AND ')
  return `(${nullable} OR EXISTS (SELECT 1 FROM ${ref(entry.table)} v2_fk WHERE ${match}))`
}

/** Reordering both sides together is equivalent; independently sorting the sides can hide a swapped mapping. */
export function foreignKeyTupleKey(columns: readonly string[], referenced: readonly string[]): string {
  if (!columns.length || columns.length !== referenced.length || new Set(columns).size !== columns.length) {
    throw new Error('UE_V2_FOREIGN_KEY_TUPLE_REQUIRED')
  }
  return JSON.stringify(columns.map((column,index)=>[column,referenced[index]]).sort((a,b)=>a[0].localeCompare(b[0])))
}
