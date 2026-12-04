import { readFileSync } from 'node:fs'
import { it, expect } from 'vitest'
import * as applicationSchema from '../../db/schema'
import {
  assertOperationalSchemaFamily,
  operationalSchemaFamilyConflicts,
} from './operational-schema-family'
import { sourceTableShapes, schemaShapeConflicts } from './source-schema-shape'
import type { SourceTable } from './source'
const oracle = JSON.parse(
  readFileSync(
    new URL('./fixtures/operational-schema-source-oracle-v1.json', import.meta.url),
    'utf8',
  ),
) as { tables: SourceTable[] }
it('binds every public owner/column and actual incident export without conflating audit_security', () => {
  expect(oracle.tables.map((x) => x.columns.length)).toEqual([18, 15, 15, 20, 15, 16])
  expect(() => assertOperationalSchemaFamily(applicationSchema, oracle.tables)).not.toThrow()
  const absent = structuredClone(oracle.tables)
  const grants = absent.find((x) => x.name === 'ue_support_access_grants')!
  grants.columns = grants.columns.filter(
    (x) => !['purpose', 'authority_protocol_version'].includes(x.name),
  )
  expect(
    operationalSchemaFamilyConflicts(applicationSchema, absent)
      .filter((x) => x.kind === 'PUBLIC_COLUMN_CONTRACT')
      .map((x) => x.column)
      .sort(),
  ).toEqual(['authority_protocol_version', 'purpose'])
  const missingTimestamp = structuredClone(oracle.tables)
  missingTimestamp.find((x) => x.name === 'alert_executions')!.columns = missingTimestamp
    .find((x) => x.name === 'alert_executions')!
    .columns.filter((x) => x.name !== 'updated_at')
  expect(operationalSchemaFamilyConflicts(applicationSchema, missingTimestamp)).toContainEqual(
    expect.objectContaining({ table: 'alert_executions', column: 'updated_at' }),
  )
  const withoutIncident = Object.fromEntries(
    Object.entries(applicationSchema).filter(([name]) => name !== 'ueOperationalIncidents'),
  )
  expect(() => assertOperationalSchemaFamily(withoutIncident, oracle.tables)).toThrow(
    /EXACT_PUBLIC_APPLICATION_EXPORT/,
  )
})
it('reports sibling default/CHECK/grouped-FK/index differences together from CREATE plus forward ALTER source', async () => {
  const sql = `CREATE TABLE public.source_parent(org uuid,id uuid,UNIQUE(org,id));CREATE TABLE public.source_child(id uuid PRIMARY KEY,org uuid,parent uuid,purpose varchar(40) NOT NULL DEFAULT 'legacy',CONSTRAINT scope_check CHECK(purpose IN('legacy','operational')),CONSTRAINT parent_pair FOREIGN KEY(org,parent) REFERENCES public.source_parent(org,id));CREATE INDEX source_child_lookup ON public.source_child(org,parent);ALTER TABLE public.source_child ADD COLUMN authority_protocol_version smallint;`
  const expected = await sourceTableShapes([sql], ['source_child']),
    actual = structuredClone(expected)
  delete actual.source_child.columns.purpose
  delete actual.source_child.columns.authority_protocol_version
  const missing = schemaShapeConflicts(expected, actual)
  expect(missing.map((x) => x.name).sort()).toEqual(['authority_protocol_version', 'purpose'])
  const changed = structuredClone(expected)
  changed.source_child.columns.purpose.default = null
  delete changed.source_child.constraints.scope_check
  changed.source_child.constraints.parent_pair.columns = ['parent']
  delete changed.source_child.indexes.source_child_lookup
  expect(
    schemaShapeConflicts(expected, changed)
      .map((x) => x.kind)
      .sort(),
  ).toEqual(['columns', 'constraints', 'constraints', 'indexes'])
})
