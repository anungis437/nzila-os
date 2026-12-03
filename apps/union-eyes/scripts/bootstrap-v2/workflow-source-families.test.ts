/** Real application exports and independent raw declaration FK tuples; no target catalogue. */
import { readFileSync } from 'node:fs'
import { getTableConfig } from 'drizzle-orm/pg-core'
import { expect, it } from 'vitest'
import * as applicationSchema from '../../db/schema/index'
import { CURRENT_WORKFLOW_STORE_FAMILIES, assertWorkflowFamilyExports, assertWorkflowFamilyForeignKeys } from './workflow-source-families'
import { sourceTableShapes } from './source-schema-shape'
import { sourceForeignKeyColumns } from './foreign-key-groups'
import type { SourceTable } from './source'

function foreignKeys(constraints: Record<string, unknown>) {
  return Object.entries(constraints).flatMap(([name, value]) => {
    if (!value || typeof value !== 'object') throw Error('Actual source constraint metadata required')
    const row = value as Record<string, unknown>
    if (row.kind !== 'CONSTR_FOREIGN') return []
    const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(c => typeof c === 'string')
    if (!strings(row.columns) || !strings(row.parentColumns) || typeof row.parent !== 'string')
      throw Error('Actual complete source FK shape required: ' + name)
    return [{ name, columns: row.columns, parentColumns: row.parentColumns, parent: row.parent }]
  })
}

it('requires every claimed new declaration in the actual application barrel before fallback imports', () => {
  expect(() => assertWorkflowFamilyExports(applicationSchema)).not.toThrow()
  const declarations = CURRENT_WORKFLOW_STORE_FAMILIES.flatMap(f => [...f.declarations])
  expect(new Set(declarations.map(d=>getTableConfig(d).name)).size).toEqual(declarations.length)
  for (const declaration of declarations) {
    const incomplete = Object.fromEntries(Object.entries(applicationSchema).filter(([, value]) => value !== declaration))
    expect(() => assertWorkflowFamilyExports(incomplete)).toThrow('UE_V2_DECLARED_FAMILY_EXPORT_CONFLICTS')
  }
})

it('projects the exact complete FK tuples independently from each frozen source declaration', async () => {
  const names = new Set(CURRENT_WORKFLOW_STORE_FAMILIES.flatMap(f => f.declarations.map(d => getTableConfig(d).name)))
  const sources = [...new Set(CURRENT_WORKFLOW_STORE_FAMILIES.flatMap(f=>[...f.sourceDeclarations]))].map(name => readFileSync(new URL(`../../db/migrations-platform/${name}.sql`, import.meta.url), 'utf8'))
  // Reuse the complete CREATE+ALTER producer, including FKs emitted after CREATE TABLE.
  const shapes = await sourceTableShapes(sources, [...names])
  const projected: SourceTable[] = Object.entries(shapes).map(([name, shape]) => ({
    name, source: 'actual-frozen-declaration-projection', sourceDigest: '', authority: null, columns: [],
    foreignKeys: foreignKeys(shape.constraints).flatMap(c => sourceForeignKeyColumns(c.columns, c.parentColumns, c.parent.replace(/^public\./, ''))),
  }))
  const rawNames = new Map(Object.entries(shapes).map(([name, shape]) => [name, foreignKeys(shape.constraints).map(c => c.name).sort()]))
  expect(projected.map(t=>t.name).sort()).toEqual([...names].sort())
  assertWorkflowFamilyForeignKeys(projected)
  for (const family of CURRENT_WORKFLOW_STORE_FAMILIES) for (const declaration of family.declarations) {
    const config = getTableConfig(declaration)
    expect(config.foreignKeys.map(k => k.getName()).sort()).toEqual(rawNames.get(config.name))
  }
  const incomplete = structuredClone(projected)
  incomplete.find(t => t.name === 'ue_institution_exit_receipts')!.foreignKeys.pop()
  expect(() => assertWorkflowFamilyForeignKeys(incomplete)).toThrow('UE_V2_FOREIGN_KEY_GROUP_INCOMPLETE')
})
