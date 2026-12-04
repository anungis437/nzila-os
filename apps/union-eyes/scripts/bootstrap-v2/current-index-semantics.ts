/** Prospective source index comparison. No target catalogues or live DDL. */
import { parseSql, type ParseNode } from '../lib/sql-census/parse'

const stable = (value: unknown): unknown => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value)
    .filter(([key]) => key !== 'location').sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, stable(item)])) : value

/** In an index expression/predicate a reference to this exact relation's
 * column has the same meaning with or without its local table/schema prefix.
 * No other relation, schema, composite-field path or unknown AST field is erased. */
const localColumnReferences = (value: unknown, schema: string, table: string): unknown => {
  if (Array.isArray(value)) return value.map(item => localColumnReferences(item, schema, table))
  if (!value || typeof value !== 'object') return value
  const node = value as Record<string, unknown>
  const column = node.ColumnRef as { fields?: unknown[] } | undefined
  if (column && typeof column === 'object' && Array.isArray(column.fields)) {
    const names = column.fields.map(field => {
      if (!field || typeof field !== 'object' || Object.keys(field).length !== 1) return undefined
      const string = (field as { String?: Record<string, unknown> }).String
      return string && Object.keys(string).length === 1 && typeof string.sval === 'string' ? string.sval : undefined
    })
    if ((names.length === 2 && names[0] === table && typeof names[1] === 'string') ||
        (names.length === 3 && names[0] === schema && names[1] === table && typeof names[2] === 'string'))
      return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, key === 'ColumnRef'
        ? localColumnReferences({ ...column, fields: column.fields!.slice(-1) }, schema, table)
        : localColumnReferences(item, schema, table)]))
  }
  return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, localColumnReferences(item, schema, table)]))
}

export interface SourceIndexSemantics {
  identity: string
  name: string
  table: string
  unique: boolean
  statement: number
  constraintOwned?: boolean
  constraintColumns?: string[]
  constraintImplicit?: boolean
  /** Every parsed field except name and source location; unknown fields remain. */
  semantics: unknown
}

export async function sourceIndexSemantics(sql: readonly string[]): Promise<SourceIndexSemantics[]> {
  const parsed = await parseSql(sql.join(';\n'))
  if (!parsed.ok) throw new Error(`UE_V2_INDEX_SOURCE_PARSE_FAILED:${parsed.message}`)
  const indexes: SourceIndexSemantics[] = []
  const identities = new Set<string>()
  parsed.statements.forEach((statement, ordinal) => {
    if (!statement.IndexStmt) return
    const index = structuredClone(statement.IndexStmt) as ParseNode
    if (typeof index.idxname !== 'string' || !index.idxname ||
      typeof index.relation?.relname !== 'string' || !Array.isArray(index.indexParams))
      throw new Error('UE_V2_INDEX_SOURCE_IDENTITY_REQUIRED')
    const name = index.idxname, schema = index.relation.schemaname ?? 'public'
    const identity = `${schema}.${name}`, table = `${schema}.${index.relation.relname}`
    if (identities.has(identity)) throw new Error(`UE_V2_INDEX_SOURCE_DUPLICATE_IDENTITY:${identity}`)
    identities.add(identity)
    delete index.idxname
    index.relation.schemaname = schema
    indexes.push({ identity, name, table, unique: !!index.unique, statement: ordinal,
      semantics: stable(localColumnReferences(index, schema, index.relation.relname)) })
  })
  return indexes
}

export function classifySupplementalIndex(canonical: readonly SourceIndexSemantics[], caller: SourceIndexSemantics): {
  disposition: 'RETAIN_SUPPLEMENTAL' | 'SAME_IDENTITY_EQUIVALENT' | 'REDUNDANT_NONUNIQUE_SUPPLEMENTAL' | 'REDUNDANT_UNIQUE_SUPPLEMENTAL'
  retained?: SourceIndexSemantics
} {
  const equal = (entry: SourceIndexSemantics) => JSON.stringify(entry.semantics) === JSON.stringify(caller.semantics)
  const sameIdentity = canonical.find(entry => entry.identity === caller.identity)
  if (sameIdentity) {
    if (!equal(sameIdentity)) throw new Error(`UE_V2_INDEX_SAME_IDENTITY_SEMANTIC_CONFLICT:${caller.identity}`)
    return { disposition: 'SAME_IDENTITY_EQUIVALENT', retained: sameIdentity }
  }
  // A supplemental unique index is omitted only for a retained immediate
  // current-source constraint, available before this caller declaration.
  // Standalone named unique index contracts remain unresolved.
  if (caller.unique) {
    const retained = canonical.find(entry => entry.constraintOwned && entry.table === caller.table && equal(entry))
    return retained ? { disposition: 'REDUNDANT_UNIQUE_SUPPLEMENTAL', retained } : { disposition: 'RETAIN_SUPPLEMENTAL' }
  }
  const retained = canonical.find(entry => !entry.unique && entry.table === caller.table && equal(entry))
  return retained ? { disposition: 'REDUNDANT_NONUNIQUE_SUPPLEMENTAL', retained }
    : { disposition: 'RETAIN_SUPPLEMENTAL' }
}

/** Return only immediate, ordinary source UNIQUE arbiters. No deferred,
 * conditional, expression, INCLUDE or extended option is inferred equivalent. */
export async function currentUniqueConstraintIndexes(sql: readonly string[]): Promise<SourceIndexSemantics[]> {
  const parsed = await parseSql(sql.join(';\n'))
  if (!parsed.ok) throw new Error(`UE_V2_UNIQUE_SOURCE_PARSE_FAILED:${parsed.message}`)
  const result: SourceIndexSemantics[] = []
  const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
  const strings = (items: ParseNode[] = []) => items.map(item => item.String?.sval)
  const add = async (relation: ParseNode, constraint: ParseNode, sourceOrdinal: number, column?: string) => {
    if (constraint.contype !== 'CONSTR_UNIQUE') return
    const keys = constraint.keys ? strings(constraint.keys) : column ? [column] : []
    if (!keys.length || keys.some(key => typeof key !== 'string') || constraint.deferrable ||
      constraint.initdeferred || constraint.skip_validation || constraint.indexname ||
      constraint.indexspace || constraint.reset_default_tblspc ||
      (constraint.including?.length ?? 0) || (constraint.options?.length ?? 0)) return
    const allowed = new Set(['contype', 'conname', 'keys', 'location', 'deferrable', 'initdeferred',
      'skip_validation', 'indexname', 'indexspace', 'reset_default_tblspc', 'including', 'options', 'nulls_not_distinct'])
    if (Object.keys(constraint).some(key => !allowed.has(key))) return
    const name = constraint.conname ?? `${relation.relname}_${keys.join('_')}_key`
    if (Buffer.byteLength(name) > 63) return
    const schema = relation.schemaname ?? 'public'
    const ddl = `CREATE UNIQUE INDEX ${quote(name)} ON ${quote(schema)}.${quote(relation.relname)} (${keys.map(quote).join(',')})${constraint.nulls_not_distinct ? ' NULLS NOT DISTINCT' : ''}`
    const [index] = await sourceIndexSemantics([ddl])
    result.push({ ...index, statement: sourceOrdinal, constraintOwned: true, constraintColumns: keys,
      constraintImplicit: !!column && !constraint.conname })
  }
  for (const [sourceOrdinal, statement] of parsed.statements.entries()) {
    if (statement.CreateStmt) {
      const { relation, tableElts = [] } = statement.CreateStmt
      for (const element of tableElts) {
        if (element.Constraint) await add(relation, element.Constraint, sourceOrdinal)
        if (element.ColumnDef) for (const entry of element.ColumnDef.constraints ?? [])
          if (entry.Constraint) await add(relation, entry.Constraint, sourceOrdinal, element.ColumnDef.colname)
      }
    }
    if (statement.AlterTableStmt) for (const entry of statement.AlterTableStmt.cmds ?? []) {
      const command = entry.AlterTableCmd
      if (command?.subtype === 'AT_AddConstraint' && command.def?.Constraint)
        await add(statement.AlterTableStmt.relation, command.def.Constraint, sourceOrdinal)
    }
  }
  return result
}

export async function omitRedundantCurrentNonuniqueStatements<T extends { sql: string; canonicalId: string }>(statements: readonly T[]): Promise<{
  statements: T[]; omitted: Array<{ omitted: T; retained: T; semantics: unknown }>
}> {
  const parsed = await parseSql(statements.map(entry => entry.sql).join(';\n'))
  if (!parsed.ok) throw new Error(`UE_V2_INDEX_SOURCE_PARSE_FAILED:${parsed.message}`)
  // The caller's source statements are the normal one-statement compiler units.
  if (parsed.statements.length !== statements.length)
    throw new Error('UE_V2_INDEX_SINGLE_SOURCE_STATEMENT_REQUIRED')
  const retained = new Map<string, { statement: T; index: SourceIndexSemantics }>()
  const kept: T[] = [], omitted: Array<{ omitted: T; retained: T; semantics: unknown }> = []
  for (let ordinal = 0; ordinal < statements.length; ordinal++) {
    const statement = statements[ordinal]
    if (!parsed.statements[ordinal].IndexStmt || parsed.statements[ordinal].IndexStmt.unique) {
      kept.push(statement); continue
    }
    const [index] = await sourceIndexSemantics([statement.sql])
    const key = JSON.stringify(index.semantics), previous = retained.get(key)
    if (previous) omitted.push({ omitted: statement, retained: previous.statement, semantics: index.semantics })
    else { retained.set(key, { statement, index }); kept.push(statement) }
  }
  return { statements: kept, omitted }
}
