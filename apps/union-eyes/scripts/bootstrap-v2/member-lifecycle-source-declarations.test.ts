/** Independent released SQL plus actual app exports, without authority simulation. */
import { readFileSync } from 'node:fs'
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import * as applicationSchema from '../../db/schema/index'
import { MEMBER_LIFECYCLE_TABLE_DECLARATIONS as declarations } from './member-lifecycle-storage-contract'
import { assertDrizzleFamilyReachability, assertDrizzleFamilyForeignKeys } from './declared-family-projection'
import { parseSql } from '../lib/sql-census/parse'
import { sourceForeignKeyColumns } from './foreign-key-groups'
import { assertCurrentModelConstraintDeclarations, type CurrentModel, type SourceTable } from './source'
const projection = (): SourceTable[] => declarations.map(table => {
  const c = getTableConfig(table)
  return {name: c.name, source: 'controlled-projection', sourceDigest: '', authority: null, columns: [], foreignKeys: c.foreignKeys.flatMap(key => {
    const r = key.reference()
    return sourceForeignKeyColumns(r.columns.map(c => c.name), r.foreignColumns.map(c => c.name), getTableConfig(r.foreignTable).name)
  })}
})
it('requires actual application exports and all four physical FK mappings before publishing a new family', async () => {
  expect(() => assertDrizzleFamilyReachability('member-lifecycle', declarations, applicationSchema)).not.toThrow()
  expect(projection().flatMap(t => t.foreignKeys)).toHaveLength(4)
  const released = readFileSync(new URL('../../db/migrations-platform/0108_member_lifecycle_facts.sql', import.meta.url), 'utf8')
  const parsed = await parseSql(released)
  if (!parsed.ok) throw new Error(parsed.message)
  const names: string[] = []
  for (const statement of parsed.statements) for (const entry of statement.CreateStmt?.tableElts ?? []) {
    if (entry.Constraint?.contype === 'CONSTR_FOREIGN') names.push(entry.Constraint.conname)
    for (const item of entry.ColumnDef?.constraints ?? []) if (item.Constraint?.contype === 'CONSTR_FOREIGN') names.push(item.Constraint.conname)
  }
  names.sort()
  expect(names).toHaveLength(4)
  expect(declarations.flatMap(table => getTableConfig(table).foreignKeys.map(key => key.getName())).sort()).toEqual(names)
  expect(() => assertDrizzleFamilyForeignKeys('member-lifecycle', declarations, projection())).not.toThrow()
  expect(() => assertDrizzleFamilyReachability('member-lifecycle', declarations, {})).toThrow('UE_V2_DECLARED_FAMILY_EXPORT_CONFLICTS')
  const incomplete = projection(); incomplete[1].foreignKeys.pop()
  expect(() => assertDrizzleFamilyForeignKeys('member-lifecycle', declarations, incomplete)).toThrow('UE_V2_DECLARED_FAMILY_FOREIGN_KEY_CONFLICTS')
})
it('requires all23 immutable CHECK expressions under the actual strict collector comparison', () => {
  const source = readFileSync(new URL('../../db/migrations-platform/0108_member_lifecycle_facts.sql', import.meta.url), 'utf8')
  const dialect = new PgDialect()
  const entries = declarations.map(table => {
    const c = getTableConfig(table), matchTable = new RegExp(`CREATE TABLE public\\.${c.name}\\s*\\(`).exec(source)
    expect(matchTable).not.toBeNull()
    const start = matchTable!.index
    const body = source.slice(start, source.indexOf('\n);', start)), constraints: {name: string; kind: string; sql: string}[] = []
    for (const match of body.matchAll(/CONSTRAINT (\w+) CHECK\(/g)) {
      const begin = match.index! + match[0].length
      let i = begin, depth = 1, quoted = false
      for (; depth; i++) {
        expect(i).toBeLessThan(body.length)
        if (body[i] === "'") { if (quoted && body[i + 1] === "'") { i++; continue }; quoted = !quoted }
        if (!quoted) { if (body[i] === '(') depth++; if (body[i] === ')') depth-- }
      }
      constraints.push({name: match[1], kind: 'CheckConstraint', sql: 'CHECK(' + body.slice(begin, i - 1) + ')'})
    }
    return {symbol: c.name, model: {table: c.name, constraints: [], databaseConstraints: constraints} as unknown as CurrentModel, checks: Object.fromEntries(c.checks.map(check => [check.name, {name: check.name, value: dialect.sqlToQuery(check.value).sql}]))}
  })
  expect(entries.flatMap(e => e.model.databaseConstraints!)).toHaveLength(23)
  expect(() => assertCurrentModelConstraintDeclarations(entries)).not.toThrow()
  entries[0].checks[Object.keys(entries[0].checks)[0]].value = 'true'
  expect(() => assertCurrentModelConstraintDeclarations(entries)).toThrow('UE_V2_CURRENT_CONSTRAINT_DECLARATION_CONFLICTS')
})
