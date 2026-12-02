/** Source AST census only. No live catalogue input or target-derived expectations. */
import { parseSql, type ParseNode } from '../lib/sql-census/parse'
import { sourceProjectionMemo } from '../lib/source-projection-memo'
export const clean = <T>(value: T, table?: string): T =>
  (Array.isArray(value)
    ? value.map((x) => clean(x, table))
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key, item]) => key !== 'location' || typeof item !== 'number')
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, v]) => [
              key,
              key === 'fields' && Array.isArray(v) && v.length === 2 && v[0].String?.sval === table
                ? [clean(v[1], table)]
                : clean(v, table),
            ]),
        )
      : value) as T
const names = (items: ParseNode[] = []) => items.map((x) => x.String.sval)
const builtinTypes = new Set([
  'bool',
  'int2',
  'int4',
  'int8',
  'float4',
  'float8',
  'numeric',
  'varchar',
  'bpchar',
  'text',
  'uuid',
  'timestamp',
  'timestamptz',
  'date',
  'bytea',
  'jsonb',
  'inet',
])
function columnType(value: ParseNode) {
  const result = clean(value),
    parts = names(result.names)
  if (parts[0] === 'pg_catalog' && parts.length === 2 && builtinTypes.has(parts[1]))
    result.names = result.names.slice(1)
  return result
}
const sourceShapes = sourceProjectionMemo(compileSourceTableShapes)
export async function sourceTableShapes(programmes: readonly string[], scope: readonly string[]) {
  return sourceShapes(programmes, scope)
}
async function compileSourceTableShapes(programmes: readonly string[], scope: readonly string[]) {
  const tables: Record<string, ParseNode> = {}
  const make = (name: string) => (tables[name] ??= { columns: {}, constraints: {}, indexes: {} })
  function constraint(table: string, c: ParseNode, column?: string) {
    const s = make(table),
      kind = c.contype
    if (
      ![
        'CONSTR_CHECK',
        'CONSTR_FOREIGN',
        'CONSTR_PRIMARY',
        'CONSTR_UNIQUE',
        'CONSTR_EXCLUSION',
      ].includes(kind)
    )
      throw Error('Unsupported source table constraint: ' + table + ':' + kind)
    let columns = names(c.keys ?? c.fk_attrs ?? [])
    if (!columns.length && column) columns = [column]
    const auto =
      kind === 'CONSTR_PRIMARY'
        ? table + '_pkey'
        : kind === 'CONSTR_UNIQUE'
          ? table + '_' + columns.join('_') + '_key'
          : kind === 'CONSTR_FOREIGN'
            ? table + '_' + columns.join('_') + '_fkey'
            : kind === 'CONSTR_CHECK' && column
              ? table + '_' + column + '_check'
              : null
    const name = c.conname ?? auto
    if (!name || name.length > 63) throw Error('Reviewed exact constraint name required: ' + table)
    let shape: ParseNode
    if (kind === 'CONSTR_CHECK')
      shape = {
        kind,
        expression: clean(c.raw_expr, table),
        validated: !c.skip_validation,
        deferrable: !!c.deferrable,
        deferred: !!c.initdeferred,
      }
    else if (kind === 'CONSTR_FOREIGN')
      shape = {
        kind,
        columns,
        parent: (c.pktable.schemaname ?? 'public') + '.' + c.pktable.relname,
        parentColumns: names(c.pk_attrs),
        match: c.fk_matchtype ?? 's',
        update: c.fk_upd_action ?? 'a',
        delete: c.fk_del_action ?? 'a',
        validated: !c.skip_validation,
        deferrable: !!c.deferrable,
        deferred: !!c.initdeferred,
      }
    else if (['CONSTR_PRIMARY', 'CONSTR_UNIQUE'].includes(kind)) {
      shape = {
        kind,
        columns,
        nullsNotDistinct: !!c.nulls_not_distinct,
        deferrable: !!c.deferrable,
        deferred: !!c.initdeferred,
      }
      if (kind === 'CONSTR_PRIMARY')
        for (const key of columns) if (s.columns[key]) s.columns[key].notNull = true
    } else if (kind === 'CONSTR_EXCLUSION') shape = { kind, source: clean(c, table) }
    else return
    s.constraints[name] = shape
  }
  function column(table: string, c: ParseNode) {
    const s = make(table)
    s.columns[c.colname] = { type: columnType(c.typeName), notNull: false, default: null }
    if (c.collClause) s.columns[c.colname].collation = clean(c.collClause, table)
    for (const value of c.constraints ?? []) {
      const x = value.Constraint
      if (x.contype === 'CONSTR_NOTNULL') s.columns[c.colname].notNull = true
      else if (x.contype === 'CONSTR_NULL') s.columns[c.colname].notNull = false
      else if (x.contype === 'CONSTR_DEFAULT')
        s.columns[c.colname].default = clean(x.raw_expr, table)
      else if (x.contype === 'CONSTR_IDENTITY') {
        s.columns[c.colname].identity = clean(x, table)
        s.columns[c.colname].notNull = true
      } else if (x.contype === 'CONSTR_GENERATED') s.columns[c.colname].generated = clean(x, table)
      else constraint(table, x, c.colname)
    }
  }
  for (const sql of programmes) {
    if (!scope.some((name) => sql.includes(name))) continue
    const p = await parseSql(sql)
    if (!p.ok) throw Error(p.message)
    for (const node of p.statements) {
      const create = node.CreateStmt,
        alter = node.AlterTableStmt,
        index = node.IndexStmt,
        trigger = node.CreateTrigStmt,
        name = create?.relation?.relname ?? alter?.relation?.relname ?? index?.relation?.relname ?? trigger?.relation?.relname
      if (!scope.includes(name)) continue
      const relation = create?.relation ?? alter?.relation ?? index?.relation ?? trigger?.relation
      if (relation.schemaname && relation.schemaname !== 'public') continue
      if (create) {
        const s = make(name)
        if (Object.keys(s.columns).length) throw Error('Duplicate source table producer: ' + name)
        for (const value of create.tableElts ?? []) {
          if (value.ColumnDef) column(name, value.ColumnDef)
          else if (value.Constraint) constraint(name, value.Constraint)
        }
      }
      if (alter)
        for (const value of alter.cmds ?? []) {
          const c = value.AlterTableCmd,
            s = make(name)
          if (c.subtype === 'AT_AddColumn') column(name, c.def.ColumnDef)
          else if (c.subtype === 'AT_AddConstraint') constraint(name, c.def.Constraint)
          else if (c.subtype === 'AT_ColumnDefault') {
            if (!s.columns[c.name]) throw Error('Default column absent: ' + name + '.' + c.name)
            s.columns[c.name].default = c.def ? clean(c.def, name) : null
          } else if (c.subtype === 'AT_SetNotNull') s.columns[c.name].notNull = true
          else if (c.subtype === 'AT_DropNotNull') s.columns[c.name].notNull = false
          else if (c.subtype === 'AT_DropConstraint') delete s.constraints[c.name]
          else if (c.subtype === 'AT_AlterColumnType')
            s.columns[c.name].type = columnType(c.def.ColumnDef.typeName)
        }
      if (trigger?.isconstraint)
        make(name).constraints[trigger.trigname] = {kind: 'CONSTR_TRIGGER', columns: [], validated: true, deferrable: !!trigger.deferrable, deferred: !!trigger.initdeferred}
      if (index)
        make(name).indexes[index.idxname] = {
          unique: !!index.unique,
          nullsNotDistinct: !!index.nulls_not_distinct,
          method: index.accessMethod ?? 'btree',
          keys: clean(index.indexParams, name),
          include: clean(index.indexIncludingParams ?? [], name),
          where: clean(index.whereClause ?? null, name),
          options: clean(index.options ?? [], name),
          tablespace: index.tableSpace ?? null,
        }
    }
  }
  return Object.fromEntries(
    Object.entries(tables).map(([name, value]) => [name, clean(value, name)]),
  )
}
export function schemaShapeConflicts(
  expected: Record<string, ParseNode>,
  actual: Record<string, ParseNode>,
) {
  const failures: Array<{
    table: string
    kind: string
    name: string
    expected: unknown
    actual: unknown
  }> = []
  for (const table of [...new Set([...Object.keys(expected), ...Object.keys(actual)])].sort())
    for (const kind of ['columns', 'constraints', 'indexes']) {
      const e = expected[table]?.[kind] ?? {},
        a = actual[table]?.[kind] ?? {}
      for (const name of [...new Set([...Object.keys(e), ...Object.keys(a)])].sort())
        if (JSON.stringify(e[name]) !== JSON.stringify(a[name]))
          failures.push({ table, kind, name, expected: e[name] ?? null, actual: a[name] ?? null })
    }
  return failures
}
