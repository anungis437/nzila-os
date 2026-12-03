import { sourceProjectionMemo } from '../../../apps/union-eyes/scripts/lib/source-projection-memo'
/** Exact public table geometry, bound to independently executed source DDL.
 * This observes no business rows. OIDs, row counts and physical file locations are excluded. */
import { createHash } from 'node:crypto'
import { assertClosedPendingReminderGeometryRetirement } from './ue-deadline-pending-index-retirement'
import { sourceTableShapes } from '../../../apps/union-eyes/scripts/bootstrap-v2/source-schema-shape'
import { canonicalAndChains, canonicalDumpExpression } from '../../../apps/union-eyes/scripts/bootstrap-v2/catalog-normalization'
export const TABLE_GEOMETRY_VERSION = 'UE_COMPLETE_SOURCE_TABLE_GEOMETRY_PG16/1'
export interface TableGeometry {
  schema: string
  table: string
  kind: string
  persistence: string
  partition: boolean
  partitionBound: string | null
  parents: string[]
  databaseCollation: Record<string, unknown>
  columns: Record<string, unknown>[]
  constraints: Record<string, unknown>[]
  indexes: Record<string, unknown>[]
}
export interface TableGeometrySourceArtifact {
  version: typeof TABLE_GEOMETRY_VERSION
  postgresMajor: 16
  scope: string[]
  sourceSha256: string
  tables: TableGeometry[]
}
export const PREDECESSOR_GEOMETRY_SOURCE_PATH = 'apps/union-eyes/db/auth/managed-predecessor-table-geometry-contract.json'
export interface IndependentPredecessorGeometry {
  version: 'UE_INDEPENDENT_PREDECESSOR_TABLE_GEOMETRY_PG16/1'
  postgresMajor: 16
  sourceBaselineManifestSha256: string
  sourcePlanDigest: string
  schemaSqlSha256: string
  restoreSqlSha256: string
  querySha256: string
  scope: string[]
  tables: TableGeometry[]
  /** Recreated independently from original source plus only the exact fixed metadata-read prefix. */
  managedMetadataSource?: { prefixSqlSha256: string; querySha256: string; privileges: Record<string, unknown>[] }
}
export interface ManagedGeometrySourceInputs {
  predecessor: IndependentPredecessorGeometry
  predecessorSha256: string
  baseline: { manifestSha256: string; sourcePlanDigest: string; schemaSqlSha256: string; restoreSqlSha256: string }
  /** These are independently reconstructed source catalogue/DDL inputs, never observations of an upgrade target. */
  before: readonly { kind: string; id: string }[]
  statements: readonly { phase: string; object: string; sql?: string; sqlSha256?: string; role?: string }[]
}
export const MANAGED_INSTALLED_PROFILE_SOURCE_PATH = 'apps/union-eyes/db/auth/managed-installed-profile-contract.json'
export interface ManagedInstalledProfileRecipe {
  version: 'UE_SOURCE_MANAGED_INSTALLED_PROFILE_PG16/1'
  postgresMajor: 16
  currentInputs: {
    version: string; scope: string[]; programmesSha256: string; sourceSha256: string; schemaTypesSha256: string; physicalSourceSha256: string
  }
  freshGeometryArtifactSha256: string
  predecessorGeometryArtifactSha256: string
  geometryInputs: Omit<ManagedGeometrySourceInputs, 'predecessor' | 'predecessorSha256'>
  managedGeometryArtifactSha256: string
  originalMetadata: { receiptDigest: string; metadataDigest: string; ledgerRows: 40; metadataSourceSha256: string }
  metadataPrivileges: Record<string, unknown>[]
}
export interface ManagedTableGeometryProfile extends TableGeometrySourceArtifact {
  managedSource: {
    version: 'UE_SOURCE_PROJECTED_MANAGED_TABLE_GEOMETRY_PG16/1'
    predecessorSha256: string
    baselineManifestSha256: string
    freshSourceSha256: string
    statementsSha256: string
    beforeIdentitiesSha256: string
  }
}

/** Whole physical profile from independent old source + current declarations + exact forward execution order.
 * This function has no SQL executor, target rows, per-table fallback, or permission to execute a migration.
 * The managed admission issuer separately proves the complete source bundle and original installed metadata. */
export function projectManagedTableGeometry(fresh: TableGeometrySourceArtifact, inputs: ManagedGeometrySourceInputs): ManagedTableGeometryProfile {
  const { predecessor: prior, baseline, before, statements } = inputs
  const refuse: (reason: string) => never = (reason) => { throw Error('UE_MANAGED_GEOMETRY_SOURCE_' + reason) }
  if (fresh.version !== TABLE_GEOMETRY_VERSION || fresh.postgresMajor !== 16 ||
      prior.version !== 'UE_INDEPENDENT_PREDECESSOR_TABLE_GEOMETRY_PG16/1' || prior.postgresMajor !== 16 ||
      !/^[a-f0-9]{64}$/.test(inputs.predecessorSha256) ||
      prior.sourceBaselineManifestSha256 !== baseline.manifestSha256 || prior.sourcePlanDigest !== baseline.sourcePlanDigest ||
      prior.schemaSqlSha256 !== baseline.schemaSqlSha256 || prior.restoreSqlSha256 !== baseline.restoreSqlSha256 ||
      createHash('sha256').update(tableGeometryCatalogQuery(prior.scope)).digest('hex') !== prior.querySha256)
    refuse('PROVENANCE_DRIFT')
  if (tableGeometryViolations(fresh.tables, fresh.tables, fresh.scope).length ||
      tableGeometryViolations(prior.tables, prior.tables, prior.scope).length) refuse('COMPLETE_PROFILE_REQUIRED')
  const previous = new Map(prior.tables.map(row => [row.schema + '.' + row.table, row]))
  const retiredIndexes = new Set<string>()
  for (const [index, unit] of statements.entries()) {
    if (unit.phase !== 'retire-index') continue
    const old = previous.get('public.deadline_reminders'), current = fresh.tables.find(row => row.schema === 'public' && row.table === 'deadline_reminders')
    if (!old || !current || retiredIndexes.has(unit.object)) refuse('DUPLICATE_OR_UNSUPPORTED_RETIREMENT:' + unit.object)
    assertClosedPendingReminderGeometryRetirement(unit, old, current, before, statements.slice(0, index))
    retiredIndexes.add(unit.object)
  }
  const additions = new Map<string, string[]>()
  for (const statement of statements) {
    if (!['nullable-column', 'source-initialized-column'].includes(statement.phase)) continue
    const parts = statement.object.split('.')
    if (parts.length !== 3 || parts.some(name => !/^[a-z_][a-z0-9_]*$/.test(name))) refuse('COLUMN_IDENTITY_REQUIRED')
    const table = parts.slice(0, 2).join('.'), name = parts[2], names = additions.get(table) ?? []
    if (names.includes(name)) refuse('DUPLICATE_COLUMN_ADDITION')
    names.push(name); additions.set(table, names)
  }
  const tables = fresh.tables.map(row => {
    const next = structuredClone(row), id = row.schema + '.' + row.table, old = previous.get(id)
    if (!old) {
      if (before.some(object => object.kind === 'relation' && object.id === id)) refuse('PREDECESSOR_TABLE_MISSING:' + id)
      return next
    }
    for (const field of ['kind', 'persistence', 'partition', 'partitionBound', 'parents', 'databaseCollation'] as const)
      if (JSON.stringify(canonical(old[field], field)) !== JSON.stringify(canonical(row[field], field))) refuse('RELATION_CHANGED:' + id + '.' + field)
    const declared = new Map(row.columns.map(column => [column.name, column]))
    const oldColumns = new Map(old.columns.map(column => [column.name, column]))
    if (old.columns.some(column => column.dropped === true || !declared.has(column.name)) ||
        old.columns.some(column => !Number.isSafeInteger(column.ordinal) || Number(column.ordinal) < 1) ||
        new Set(old.columns.map(column => column.ordinal)).size !== old.columns.length)
      refuse('OLD_COLUMN_SLOTS_CHANGED:' + id)
    let ordinal = Math.max(0, ...old.columns.map(column => Number(column.ordinal)))
    const positions = new Map(old.columns.map(column => [column.name, column.ordinal]))
    for (const name of additions.get(id) ?? []) {
      if (oldColumns.has(name) || !declared.has(name)) refuse('COLUMN_ADDITION_NOT_SOURCE_DECLARED:' + id + '.' + name)
      positions.set(name, ++ordinal)
    }
    if (positions.size !== row.columns.length) refuse('COLUMN_EXECUTION_ORDER_INCOMPLETE:' + id)
    next.columns = row.columns.map(column => ({ ...column, ordinal: positions.get(column.name) }))
      .sort((a, b) => Number(a.ordinal) - Number(b.ordinal))
    for (const facet of ['indexes', 'constraints'] as const) {
      const names = new Set(row[facet].map(object => object.name))
      const retained = old[facet].filter(object => !names.has(object.name) && !(facet === 'indexes' && retiredIndexes.has(String(object.name))))
      for (const object of retained) {
        const kind = facet === 'indexes' ? 'index' : 'constraint'
        const objectId = facet === 'indexes' ? String(object.name) : row.table + '.' + object.name
        if (!before.some(entry => entry.kind === kind && entry.id === objectId) ||
            statements.some(statement => statement.object === objectId && ['retire-index', 'retire-constraint'].includes(statement.phase)))
          refuse('RETAINED_OBJECT_NOT_SOURCE_DECLARED:' + objectId)
      }
      next[facet] = [...row[facet], ...structuredClone(retained)].sort((a, b) => String(a.name).localeCompare(String(b.name)))
    }
    return next
  })
  return { ...fresh, tables, managedSource: {
    version: 'UE_SOURCE_PROJECTED_MANAGED_TABLE_GEOMETRY_PG16/1',
    predecessorSha256: inputs.predecessorSha256, baselineManifestSha256: baseline.manifestSha256,
    freshSourceSha256: fresh.sourceSha256,
    statementsSha256: digest(statements.map(({ phase, object, sql, sqlSha256, role }) => {
      if ((typeof sql === 'string') === (typeof sqlSha256 === 'string') || (sqlSha256 !== undefined && !/^[a-f0-9]{64}$/.test(sqlSha256))) refuse('EXACT_STATEMENT_SOURCE_REQUIRED')
      return { phase, object, sqlSha256: sql === undefined ? sqlSha256 : createHash('sha256').update(sql).digest('hex'), ...(role ? { role } : {}) }
    })),
    beforeIdentitiesSha256: digest(before.map(({ kind, id }) => ({ kind, id })).sort((a, b) => (a.kind + ':' + a.id).localeCompare(b.kind + ':' + b.id))),
  } }
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function checkedScope(scope: readonly string[]) {
  if (
    !scope.length ||
    new Set(scope).size !== scope.length ||
    scope.some((table) => !/^public\.[a-z_][a-z0-9_]*$/.test(table))
  )
    throw Error('UE_TABLE_GEOMETRY_EXACT_PUBLIC_SCOPE_REQUIRED')
  return [...scope].sort()
}
export function tableGeometryCatalogQuery(scope: readonly string[]) {
  const names = checkedScope(scope)
    .map((table) => "'" + table.slice(7) + "'")
    .join(',')
  return `SELECT (SELECT jsonb_build_object('encoding',pg_encoding_to_char(db.encoding),'provider',db.datlocprovider::text,'collate',db.datcollate,'ctype',db.datctype,'icuLocale',db.daticulocale,'version',db.datcollversion) FROM pg_database db WHERE db.datname=current_database()) AS "databaseCollation",n.nspname AS schema,c.relname AS table,c.relkind::text AS kind,c.relpersistence::text AS persistence,c.relispartition AS partition,
 pg_get_expr(c.relpartbound,c.oid) AS "partitionBound",
 ARRAY(SELECT pn.nspname||'.'||pc.relname FROM pg_inherits h JOIN pg_class pc ON pc.oid=h.inhparent JOIN pg_namespace pn ON pn.oid=pc.relnamespace WHERE h.inhrelid=c.oid ORDER BY h.inhseqno) AS parents,
 COALESCE((SELECT jsonb_agg(jsonb_build_object(
  'name',a.attname,'ordinal',a.attnum,'dropped',a.attisdropped,'notNull',a.attnotnull,'identity',a.attidentity::text,'generated',a.attgenerated::text,
  'type',jsonb_build_object('schema',tn.nspname,'name',t.typname,'kind',t.typtype::text,'modifier',a.atttypmod,'dimensions',a.attndims,
    'element',CASE WHEN et.oid IS NULL THEN NULL ELSE en.nspname||'.'||et.typname END,
    'domainBase',CASE WHEN bt.oid IS NULL THEN NULL ELSE bn.nspname||'.'||bt.typname END,'domainModifier',t.typtypmod,'domainNotNull',t.typnotnull,
    'enumLabels',ARRAY(SELECT e.enumlabel::text FROM pg_enum e WHERE e.enumtypid=t.oid ORDER BY e.enumsortorder),
    'domainChecks',COALESCE((SELECT jsonb_agg(jsonb_build_object('name',dc.conname,'validated',dc.convalidated,'expression',pg_get_constraintdef(dc.oid,false)) ORDER BY dc.conname) FROM pg_constraint dc WHERE dc.contypid=t.oid),'[]'::jsonb)),
  'collation',CASE WHEN co.oid IS NULL THEN NULL ELSE jsonb_build_object('name',cn.nspname||'.'||co.collname,'provider',co.collprovider::text,'deterministic',co.collisdeterministic,'encoding',co.collencoding,'collate',co.collcollate,'ctype',co.collctype,'icuLocale',co.colliculocale,'version',co.collversion) END,'default',pg_get_expr(d.adbin,d.adrelid,false),
  'sequence',(SELECT jsonb_build_object('schema',sn.nspname,'name',sc.relname,'type',format_type(s.seqtypid,NULL),'start',s.seqstart::text,'increment',s.seqincrement::text,'maximum',s.seqmax::text,'minimum',s.seqmin::text,'cache',s.seqcache::text,'cycle',s.seqcycle) FROM pg_depend dep JOIN pg_class sc ON sc.oid=dep.objid AND sc.relkind='S' JOIN pg_namespace sn ON sn.oid=sc.relnamespace JOIN pg_sequence s ON s.seqrelid=sc.oid WHERE dep.classid='pg_class'::regclass AND dep.refclassid='pg_class'::regclass AND dep.refobjid=c.oid AND dep.refobjsubid=a.attnum AND dep.deptype IN('a','i'))) ORDER BY a.attnum)
 FROM pg_attribute a LEFT JOIN pg_type t ON t.oid=a.atttypid LEFT JOIN pg_namespace tn ON tn.oid=t.typnamespace
 LEFT JOIN pg_type et ON et.oid=t.typelem LEFT JOIN pg_namespace en ON en.oid=et.typnamespace
 LEFT JOIN pg_type bt ON bt.oid=t.typbasetype LEFT JOIN pg_namespace bn ON bn.oid=bt.typnamespace
 LEFT JOIN pg_collation co ON co.oid=a.attcollation LEFT JOIN pg_namespace cn ON cn.oid=co.collnamespace
 LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum WHERE a.attrelid=c.oid AND a.attnum>0),'[]'::jsonb) AS columns,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name',k.conname,'kind',k.contype::text,
  'columns',ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY x(attnum,ord) JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=x.attnum ORDER BY x.ord),
  'parent',CASE WHEN pc.oid IS NULL THEN NULL ELSE pn.nspname||'.'||pc.relname END,
  'parentColumns',ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY x(attnum,ord) JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=x.attnum ORDER BY x.ord),
  'match',k.confmatchtype::text,'update',k.confupdtype::text,'delete',k.confdeltype::text,'validated',k.convalidated,
  'deferrable',k.condeferrable,'deferred',k.condeferred,'noInherit',k.connoinherit,'local',k.conislocal,'inheritanceCount',k.coninhcount,
  'nullsNotDistinct',COALESCE(ki.indnullsnotdistinct,false),'expression',pg_get_expr(k.conbin,k.conrelid,false),
  'exclusionOperators',ARRAY(SELECT onsp.nspname||'.'||op.oprname FROM unnest(k.conexclop) WITH ORDINALITY x(opid,ord) JOIN pg_operator op ON op.oid=x.opid JOIN pg_namespace onsp ON onsp.oid=op.oprnamespace ORDER BY x.ord)) ORDER BY k.conname)
 FROM pg_constraint k LEFT JOIN pg_class pc ON pc.oid=k.confrelid LEFT JOIN pg_namespace pn ON pn.oid=pc.relnamespace LEFT JOIN pg_index ki ON ki.indexrelid=k.conindid WHERE k.conrelid=c.oid),'[]'::jsonb) AS constraints,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('name',ixn.nspname||'.'||ic.relname,'method',am.amname,'unique',i.indisunique,'primary',i.indisprimary,'exclusion',i.indisexclusion,
  'valid',i.indisvalid,'ready',i.indisready,'live',i.indislive,'immediate',i.indimmediate,'nullsNotDistinct',i.indnullsnotdistinct,'replicaIdentity',i.indisreplident,
  'keys',COALESCE((SELECT jsonb_agg(jsonb_build_object('position',x.ord,'include',x.ord>i.indnkeyatts,'column',a.attname,
    'expression',CASE WHEN x.attnum=0 THEN pg_get_indexdef(i.indexrelid,x.ord::int,false) ELSE NULL END,
    'opclass',CASE WHEN oc.oid IS NULL THEN NULL ELSE ocn.nspname||'.'||oc.opcname END,
    'collation',CASE WHEN co.oid IS NULL THEN NULL ELSE jsonb_build_object('name',cn.nspname||'.'||co.collname,'provider',co.collprovider::text,'deterministic',co.collisdeterministic,'encoding',co.collencoding,'collate',co.collcollate,'ctype',co.collctype,'icuLocale',co.colliculocale,'version',co.collversion) END,
    'descending',CASE WHEN x.ord<=i.indnkeyatts THEN (i.indoption[x.ord::int-1]&1)<>0 ELSE NULL END,
    'nullsFirst',CASE WHEN x.ord<=i.indnkeyatts THEN (i.indoption[x.ord::int-1]&2)<>0 ELSE NULL END) ORDER BY x.ord)
   FROM unnest(i.indkey::smallint[]) WITH ORDINALITY x(attnum,ord) LEFT JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=x.attnum
   LEFT JOIN pg_opclass oc ON oc.oid=i.indclass[x.ord::int-1] LEFT JOIN pg_namespace ocn ON ocn.oid=oc.opcnamespace
   LEFT JOIN pg_collation co ON co.oid=i.indcollation[x.ord::int-1] LEFT JOIN pg_namespace cn ON cn.oid=co.collnamespace),'[]'::jsonb),
  'predicate',pg_get_expr(i.indpred,i.indrelid,false),'options',ARRAY(SELECT value FROM unnest(ic.reloptions)value ORDER BY value),
  'tablespace',spc.spcname) ORDER BY ixn.nspname,ic.relname)
 FROM pg_index i JOIN pg_class ic ON ic.oid=i.indexrelid JOIN pg_namespace ixn ON ixn.oid=ic.relnamespace JOIN pg_am am ON am.oid=ic.relam LEFT JOIN pg_tablespace spc ON spc.oid=ic.reltablespace WHERE i.indrelid=c.oid),'[]'::jsonb) AS indexes
 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN(${names}) ORDER BY n.nspname,c.relname`
}
function canonical(value: unknown, key?: string): unknown {
  if (
    typeof value === 'string' &&
    ['default', 'expression', 'predicate', 'partitionBound'].includes(key ?? '')
  )
    return canonicalAndChains(canonicalDumpExpression(value))
  if (Array.isArray(value)) {
    const rows = value.map((row) => canonical(row))
    if (key === 'constraints' || key === 'indexes')
      return rows.sort((a, b) =>
        String((a as Record<string, unknown>).name).localeCompare(
          String((b as Record<string, unknown>).name),
        ),
      )
    return rows
  }
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, v]) => [name, canonical(v, name)]),
    )
  return value
}
const geometrySourceIdentity = sourceProjectionMemo(compileTableGeometrySourceIdentity)
export async function tableGeometrySourceIdentity(
  programmes: readonly string[],
  scope: readonly string[],
) {
  return geometrySourceIdentity(programmes, scope)
}
async function compileTableGeometrySourceIdentity(
  programmes: readonly string[],
  scope: readonly string[],
) {
  const selected = checkedScope(scope),
    shapes = await sourceTableShapes(
      programmes,
      selected.map((table) => table.slice(7)),
    )
  if (selected.some((table) => !Object.keys(shapes[table.slice(7)]?.columns ?? {}).length))
    throw Error('UE_TABLE_GEOMETRY_FULL_SOURCE_DDL_REQUIRED')
  return {
    scope: selected,
    sourceSha256: digest({
      scope: selected,
      programmes: programmes.map((sql) => createHash('sha256').update(sql).digest('hex')),
      shapes,
    }),
  }
}
export async function assertTableGeometrySourceBinding(
  programmes: readonly string[],
  scope: readonly string[],
  artifact: TableGeometrySourceArtifact,
) {
  const source = await tableGeometrySourceIdentity(programmes, scope)
  if (
    artifact.version !== TABLE_GEOMETRY_VERSION ||
    artifact.postgresMajor !== 16 ||
    artifact.sourceSha256 !== source.sourceSha256 ||
    JSON.stringify(artifact.scope) !== JSON.stringify(source.scope)
  )
    throw Error('UE_TABLE_GEOMETRY_SOURCE_BINDING_DRIFT')
  if (artifact.tables.some((row) => !geometryRow(row)))
    throw Error('UE_TABLE_GEOMETRY_COMPLETE_FIELDS_REQUIRED')
  const rows = artifact.tables.map((row) => row.schema + '.' + row.table).sort()
  if (JSON.stringify(rows) !== JSON.stringify(source.scope) || new Set(rows).size !== rows.length)
    throw Error('UE_TABLE_GEOMETRY_COMPLETE_SOURCE_SCOPE_REQUIRED')
  const sourceShapes = await sourceTableShapes(
    programmes,
    source.scope.map((table) => table.slice(7)),
  )
  const constructorDrift: string[] = []
  for (const row of artifact.tables) {
    const shape = sourceShapes[row.table]
    const columns = row.columns.filter((column) => column.dropped !== true)
    if (
      JSON.stringify(columns.map((column) => column.name).sort()) !==
      JSON.stringify(Object.keys(shape.columns).sort())
    )
      constructorDrift.push(row.table + ':columns')
    for (const column of columns) {
      const declaration = shape.columns[String(column.name)]
      if (!declaration) continue
      if (column.notNull !== declaration.notNull)
        constructorDrift.push(row.table + '.' + column.name + ':notNull')
      const defaultRequired = declaration.default !== null || !!declaration.generated
      if ((column.default !== null && column.default !== undefined) !== defaultRequired)
        constructorDrift.push(row.table + '.' + column.name + ':default-presence')
      if ((column.identity ?? '') !== (declaration.identity?.generated_when ?? ''))
        constructorDrift.push(row.table + '.' + column.name + ':identity')
      if ((column.generated ?? '') !== (declaration.generated ? 's' : ''))
        constructorDrift.push(row.table + '.' + column.name + ':generated')
    }
    if (
      JSON.stringify(row.constraints.map((value) => value.name).sort()) !==
      JSON.stringify(Object.keys(shape.constraints).sort())
    )
      constructorDrift.push(row.table + ':constraints')
    for (const constraint of row.constraints) {
      const declaration = shape.constraints[String(constraint.name)]
      if (!declaration) continue
      const kind = (
        {
          CONSTR_CHECK: 'c',
          CONSTR_FOREIGN: 'f',
          CONSTR_PRIMARY: 'p',
          CONSTR_UNIQUE: 'u',
          CONSTR_EXCLUSION: 'x',
          CONSTR_TRIGGER: 't',
        } as Record<string, string>
      )[declaration.kind]
      if (
        constraint.kind !== kind ||
        constraint.deferrable !==
          (declaration.deferrable ?? Boolean(declaration.source?.deferrable)) ||
        constraint.deferred !==
          (declaration.deferred ?? Boolean(declaration.source?.initdeferred)) ||
        constraint.validated !== (declaration.validated ?? !declaration.source?.skip_validation)
      )
        constructorDrift.push(row.table + '.' + constraint.name + ':constraint-flags')
      if (
        declaration.columns &&
        JSON.stringify(constraint.columns) !== JSON.stringify(declaration.columns)
      )
        constructorDrift.push(row.table + '.' + constraint.name + ':constraint-columns')
      if (
        declaration.kind === 'CONSTR_FOREIGN' &&
        (constraint.parent !== declaration.parent ||
          (declaration.parentColumns.length &&
            JSON.stringify(constraint.parentColumns) !==
              JSON.stringify(declaration.parentColumns)) ||
          constraint.match !== declaration.match ||
          constraint.update !== declaration.update ||
          constraint.delete !== declaration.delete)
      )
        constructorDrift.push(row.table + '.' + constraint.name + ':foreign-parent')
      if (
        ['CONSTR_PRIMARY', 'CONSTR_UNIQUE'].includes(declaration.kind) &&
        constraint.nullsNotDistinct !== declaration.nullsNotDistinct
      )
        constructorDrift.push(row.table + '.' + constraint.name + ':unique-nulls')
    }
    const indexes = [
      ...Object.keys(shape.indexes),
      ...Object.entries(shape.constraints)
        .filter(([, value]) =>
          ['CONSTR_PRIMARY', 'CONSTR_UNIQUE', 'CONSTR_EXCLUSION'].includes(
            String((value as Record<string, unknown>).kind),
          ),
        )
        .map(([name]) => name),
    ]
      .map((name) => 'public.' + name)
      .sort()
    if (JSON.stringify(row.indexes.map((value) => value.name).sort()) !== JSON.stringify(indexes))
      constructorDrift.push(row.table + ':indexes')
  }
  if (constructorDrift.length)
    throw Error('UE_TABLE_GEOMETRY_SOURCE_CONSTRUCTOR_DRIFT:' + JSON.stringify(constructorDrift))
  return artifact.tables
}
function geometryRow(row: TableGeometry) {
  return (
    !!row &&
    typeof row.schema === 'string' &&
    typeof row.table === 'string' &&
    typeof row.kind === 'string' &&
    typeof row.persistence === 'string' &&
    typeof row.partition === 'boolean' &&
    (row.partitionBound === null || typeof row.partitionBound === 'string') &&
    !!row.databaseCollation &&
    typeof row.databaseCollation === 'object' &&
    Array.isArray(row.parents) &&
    row.parents.every((p) => typeof p === 'string') &&
    ['columns', 'constraints', 'indexes'].every(
      (key) =>
        Array.isArray(row[key as 'columns']) &&
        row[key as 'columns'].every(
          (item) => item && typeof item === 'object' && typeof item.name === 'string',
        ),
    )
  )
}
export function tableGeometryViolations(
  expected: readonly TableGeometry[],
  actual: readonly TableGeometry[],
  scope: readonly string[],
) {
  if (expected.some((row) => !geometryRow(row)) || actual.some((row) => !geometryRow(row)))
    return ['complete source table geometry fields are required']
  const selected = checkedScope(scope),
    wanted = new Set(selected),
    ids = (rows: readonly TableGeometry[]) => rows.map((row) => row.schema + '.' + row.table).sort()
  if (
    JSON.stringify(ids(expected)) !== JSON.stringify(selected) ||
    new Set(ids(actual)).size !== actual.length ||
    actual.some((row) => !wanted.has(row.schema + '.' + row.table))
  )
    return ['complete source table geometry scope differs']
  const failures: string[] = []
  for (const name of selected) {
    const before = expected.find((row) => row.schema + '.' + row.table === name),
      after = actual.find((row) => row.schema + '.' + row.table === name)
    if (!after) {
      failures.push('source table geometry missing: ' + name)
      continue
    }
    for (const field of [
      'kind',
      'persistence',
      'partition',
      'partitionBound',
      'parents',
      'databaseCollation',
      'columns',
      'constraints',
      'indexes',
    ] as const)
      if (
        JSON.stringify(canonical(before![field], field)) !==
        JSON.stringify(canonical(after[field], field))
      )
        failures.push('source table geometry differs: ' + name + '.' + field)
  }
  return failures
}

export function assertTableGeometryArtifactBytes(
  bytes: string,
  expectedSha256: string | undefined,
) {
  if (
    !/^[a-f0-9]{64}$/.test(expectedSha256 ?? '') ||
    createHash('sha256').update(bytes).digest('hex') !== expectedSha256
  )
    throw Error('UE_TABLE_GEOMETRY_COMMITTED_BYTES_DRIFT')
}
