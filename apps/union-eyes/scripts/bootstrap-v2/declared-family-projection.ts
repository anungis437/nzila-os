/** A claimed new family must reach the actual application export and whole FK source projection. */
import { is } from 'drizzle-orm'
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core'
import { groupedForeignKeys, foreignKeyTupleKey } from './foreign-key-groups'
import type { SourceTable } from './source'
const identity = (table: PgTable) => {
  const c = getTableConfig(table)
  return c.schema && c.schema !== 'public' ? `${c.schema}.${c.name}` : c.name
}
export function assertDrizzleFamilyReachability(family: string, declarations: readonly PgTable[], applicationSchema: Record<string, unknown>) {
  const exports = Object.entries(applicationSchema).filter((entry): entry is [string, PgTable] => is(entry[1], PgTable))
  const failures = declarations.flatMap(declaration => {
    const table = identity(declaration), matches = exports.filter(([, value]) => identity(value) === table)
    return matches.length === 1 && matches[0][1] === declaration ? [] : [{family, table, symbols: matches.map(([name]) => name), reason: 'EXACT_APPLICATION_DECLARATION_REQUIRED'}]
  })
  if (failures.length) throw new Error('UE_V2_DECLARED_FAMILY_EXPORT_CONFLICTS:' + JSON.stringify(failures))
}
export function assertDrizzleFamilyForeignKeys(family: string, declarations: readonly PgTable[], tables: readonly SourceTable[]) {
  const failures = declarations.flatMap(declaration => {
    const table = identity(declaration), matches = tables.filter(value => value.name === table)
    if (matches.length !== 1) return [{family, table, reason: 'EXACT_PROJECTED_TABLE_REQUIRED'}]
    const expected = getTableConfig(declaration).foreignKeys.map(key => {
      const r = key.reference()
      return JSON.stringify([identity(r.foreignTable), foreignKeyTupleKey(r.columns.map(c => c.name), r.foreignColumns.map(c => c.name))])
    }).sort()
    const actual = groupedForeignKeys(matches[0].foreignKeys).map(key => JSON.stringify([key.table.replace(/^public\./, ''), foreignKeyTupleKey(key.constraintColumns.map(c => c.column), key.constraintColumns.map(c => c.referencedColumn))])).sort()
    return JSON.stringify(expected) === JSON.stringify(actual) ? [] : [{family, table, reason: 'EXACT_PROJECTED_FOREIGN_KEYS_REQUIRED', expected, actual}]
  })
  if (failures.length) throw new Error('UE_V2_DECLARED_FAMILY_FOREIGN_KEY_CONFLICTS:' + JSON.stringify(failures))
}
