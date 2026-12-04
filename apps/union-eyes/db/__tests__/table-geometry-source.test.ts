import { sourceTableShapes } from '../../scripts/bootstrap-v2/source-schema-shape'
import { it, expect } from 'vitest'
import {
  TABLE_GEOMETRY_VERSION,
  tableGeometryCatalogQuery,
  tableGeometrySourceIdentity,
  assertTableGeometrySourceBinding,
  tableGeometryViolations,
  type TableGeometry,
  type TableGeometrySourceArtifact,
} from '../../../../tooling/scripts/lib/union-eyes-table-geometry'
const scope = ['public.fixture_table'],
  programs = [
    "CREATE TABLE public.fixture_table(id uuid PRIMARY KEY,value text DEFAULT 'x',CONSTRAINT parent_pair FOREIGN KEY(id,value) REFERENCES public.parent(id,value) DEFERRABLE);CREATE INDEX fixture_lookup ON public.fixture_table(value) WHERE value IS NOT NULL;",
  ]
const geometry = (): TableGeometry => ({
  schema: 'public',
  table: 'fixture_table',
  kind: 'r',
  persistence: 'p',
  partition: false,
  partitionBound: null,
  parents: [],
  databaseCollation: { encoding: 'UTF8', collate: 'C' },
  columns: [
    {
      name: 'id',
      ordinal: 1,
      type: { schema: 'pg_catalog', name: 'uuid' },
      notNull: true,
      default: null,
    },
    {
      name: 'value',
      ordinal: 2,
      type: { schema: 'pg_catalog', name: 'text' },
      notNull: false,
      default: "'x'::text",
      collation: { name: 'pg_catalog.default' },
    },
  ],
  constraints: [
    {
      name: 'fixture_table_pkey',
      kind: 'p',
      columns: ['id'],
      validated: true,
      deferrable: false,
      deferred: false,
      nullsNotDistinct: false,
    },
    {
      name: 'parent_pair',
      kind: 'f',
      columns: ['id', 'value'],
      parent: 'public.parent',
      parentColumns: ['id', 'value'],
      validated: true,
      deferrable: true,
      deferred: false,
      match: 's',
      update: 'a',
      delete: 'a',
    },
  ],
  indexes: [
    {
      name: 'public.fixture_table_pkey',
      method: 'btree',
      unique: true,
      primary: true,
      keys: [{ column: 'id', include: false }],
      predicate: null,
      options: [],
    },
    {
      name: 'public.fixture_lookup',
      method: 'btree',
      unique: false,
      keys: [
        {
          column: 'value',
          include: false,
          opclass: 'pg_catalog.text_ops',
          descending: false,
          nullsFirst: false,
        },
      ],
      predicate: 'value IS NOT NULL',
      options: [],
    },
  ],
})
it('preserves exact CHECK authority across PG16 pure-AND dump reparsing', () => {
  const source = geometry()
  source.constraints.push({ name: 'fixture_receipt', kind: 'c', validated: true,
    expression: '(((length(value) >= 1) AND (length(value) <= 50)) AND (value = btrim(value)))' })
  const restored = structuredClone(source)
  restored.constraints.at(-1)!.expression = '((length(value) >= 1) AND (length(value) <= 50) AND (value = btrim(value)))'
  expect(tableGeometryViolations([source], [restored], scope)).toEqual([])
  for (const expression of [
    '((length(value) >= 1) AND (length(value) <= 500) AND (value = btrim(value)))',
    '((length(value) >= 1) OR (length(value) <= 50) OR (value = btrim(value)))',
    '((length(value) >= 1) AND (length(value) <= 50))',
  ]) {
    const changed = structuredClone(restored)
    changed.constraints.at(-1)!.expression = expression
    expect(tableGeometryViolations([source], [changed], scope)).toEqual(['source table geometry differs: public.fixture_table.constraints'])
  }
  const unvalidated = structuredClone(restored)
  unvalidated.constraints.at(-1)!.validated = false
  expect(tableGeometryViolations([source], [unvalidated], scope)).toEqual(['source table geometry differs: public.fixture_table.constraints'])
})
it('binds complete geometry only to exact independently executed source DDL and scope', async () => {
  const input = await tableGeometrySourceIdentity(programs, scope),
    artifact: TableGeometrySourceArtifact = {
      version: TABLE_GEOMETRY_VERSION,
      postgresMajor: 16 as const,
      ...input,
      tables: [geometry()],
    }
  await expect(assertTableGeometrySourceBinding(programs, scope, artifact)).resolves.toHaveLength(1)
  await expect(
    assertTableGeometrySourceBinding([programs[0].replace("'x'", "'y'")], scope, artifact),
  ).rejects.toThrow('BINDING_DRIFT')
  await expect(tableGeometrySourceIdentity(['SELECT 1'], scope)).rejects.toThrow(
    'FULL_SOURCE_DDL_REQUIRED',
  )
  const omitted = structuredClone(artifact)
  omitted.tables[0].columns.pop()
  await expect(assertTableGeometrySourceBinding(programs, scope, omitted)).rejects.toThrow(
    'SOURCE_CONSTRUCTOR_DRIFT',
  )
  await expect(
    assertTableGeometrySourceBinding(programs, scope, { ...artifact, tables: [] }),
  ).rejects.toThrow('COMPLETE_SOURCE_SCOPE_REQUIRED')
})
it('refuses every complete column/default/check/grouped-FK/unique/index/partial/include/opclass alteration', () => {
  const expected = [geometry()]
  const changes: Array<(value: TableGeometry) => void> = [
    (value) => value.columns.pop(),
    (value) => (value.columns[1].default = null),
    (value) => (value.columns[0].notNull = false),
    (value) => (value.constraints[1].columns = ['id']),
    (value) => (value.constraints[1].parentColumns = ['id']),
    (value) => (value.constraints[1].validated = false),
    (value) => value.constraints.push({ name: 'unexpected_check', kind: 'c', expression: 'true' }),
    (value) => (value.indexes[1].predicate = 'true'),
    (value) => (value.indexes[1].unique = true),
    (value) =>
      (value.indexes[1].keys = [
        { column: 'value', include: true, opclass: 'pg_catalog.text_pattern_ops' },
      ]),
    (value) => (value.databaseCollation.collate = 'different'),
    (value) => (value.indexes = []),
  ]
  expect(tableGeometryViolations(expected, structuredClone(expected), scope)).toEqual([])
  for (const mutate of changes) {
    const actual = structuredClone(expected)
    mutate(actual[0])
    expect(tableGeometryViolations(expected, actual, scope)).not.toEqual([])
  }
  expect(
    tableGeometryViolations(expected, [...structuredClone(expected), geometry()], scope),
  ).not.toEqual([])
})
it('projects all catalogue metadata without data reads and refuses unqualified/injected scope', () => {
  const sql = tableGeometryCatalogQuery(scope)
  for (const field of [
    'pg_attribute',
    'pg_constraint',
    'pg_index',
    'indnkeyatts',
    'indnullsnotdistinct',
    'pg_get_expr',
    'attcollation',
    'confkey',
    'conexclop',
    'relpartbound',
    'indclass',
    'attidentity',
    'attgenerated',
    'datcollversion',
  ])
    expect(sql).toContain(field)
  expect(sql).not.toContain('SELECT * FROM public.')
  expect(() => tableGeometryCatalogQuery(['fixture_table'])).toThrow('EXACT_PUBLIC_SCOPE_REQUIRED')
  expect(() => tableGeometryCatalogQuery(["public.x');DROP TABLE x;--"])).toThrow(
    'EXACT_PUBLIC_SCOPE_REQUIRED',
  )
})
it('projects generated/identity/collation column producers and refuses changes without treating them as unnamed constraints', async () => {
  const sql = `CREATE TABLE public.generated_source(id bigint GENERATED BY DEFAULT AS IDENTITY(START WITH 5 INCREMENT BY 2),computed bigint GENERATED ALWAYS AS(id+1) STORED,label text COLLATE "C");`
  const { sourceTableShapes, schemaShapeConflicts } =
    await import('../../scripts/bootstrap-v2/source-schema-shape')
  const baseline = await sourceTableShapes([sql], ['generated_source'])
  expect(baseline.generated_source.columns.id.identity).toBeDefined()
  expect(baseline.generated_source.columns.id.notNull).toBe(true)
  expect(baseline.generated_source.columns.computed.generated).toBeDefined()
  expect(baseline.generated_source.columns.label.collation).toBeDefined()
  for (const changed of [
    sql.replace('INCREMENT BY 2', 'INCREMENT BY 3'),
    sql.replace('id+1', 'id+2'),
    sql.replace('COLLATE "C"', 'COLLATE "default"'),
  ])
    expect(
      schemaShapeConflicts(baseline, await sourceTableShapes([changed], ['generated_source'])),
    ).toHaveLength(1)
})

it('retains real location columns while stripping numeric parser positions', async () => {
 const shapes = await sourceTableShapes(['CREATE TABLE public.place(id uuid PRIMARY KEY, location text NOT NULL);'], ['place'])
 expect(Object.keys(shapes.place.columns).sort()).toEqual(['id','location'])
 expect(shapes.place.columns.location.notNull).toBe(true)
 expect(shapes.place.columns.location.type).not.toHaveProperty('location')
})
it('binds declared deferred constraint triggers as geometry and refuses missing or changed flags', async () => {
 const sql=[...programs, 'CREATE CONSTRAINT TRIGGER fixture_audit AFTER INSERT ON public.fixture_table DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.guard();']
 const input=await tableGeometrySourceIdentity(sql,scope), row=geometry()
 row.constraints.push({name:'fixture_audit',kind:'t',columns:[],validated:true,deferrable:true,deferred:true})
 const artifact:TableGeometrySourceArtifact={version:TABLE_GEOMETRY_VERSION,postgresMajor:16,...input,tables:[row]}
 await expect(assertTableGeometrySourceBinding(sql,scope,artifact)).resolves.toHaveLength(1)
 for(const mutate of [(r:TableGeometry)=>r.constraints.pop(),(r:TableGeometry)=>r.constraints[r.constraints.length-1].deferred=false,(r:TableGeometry)=>r.constraints[r.constraints.length-1].kind='c']){
  const changed=structuredClone(artifact);mutate(changed.tables[0]);await expect(assertTableGeometrySourceBinding(sql,scope,changed)).rejects.toThrow('SOURCE_CONSTRUCTOR_DRIFT')
 }
})

it('keeps repeated source geometry independent of returned mutations, changed literals, scope and producer multiplicity', async () => {
  const source = [...programs]
  const original = await sourceTableShapes(source, ['fixture_table'])
  const returned = await sourceTableShapes(source, ['fixture_table'])
  returned.fixture_table.columns.value.default = null
  expect(await sourceTableShapes(source, ['fixture_table'])).toEqual(original)
  source[0] = source[0].replace("DEFAULT 'x'", "DEFAULT 'changed'")
  expect(await sourceTableShapes(source, ['fixture_table'])).not.toEqual(original)
  expect(await sourceTableShapes(source, ['different_table'])).not.toHaveProperty('fixture_table')
  await expect(sourceTableShapes([programs[0], programs[0]], ['fixture_table'])).rejects.toThrow('Duplicate source table producer')
  expect(await sourceTableShapes(programs, ['fixture_table'])).toEqual(original)
})
