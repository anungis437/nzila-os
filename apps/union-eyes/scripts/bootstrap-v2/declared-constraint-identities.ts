/** A named physical table constraint has one source producer, regardless of declaration syntax. */
import { parseSql, type ParseNode } from '../lib/sql-census/parse'

export async function assertNoDuplicateNamedConstraints(statements: readonly string[]): Promise<void> {
  const parsed = await parseSql(statements.join(';\n'))
  if (!parsed.ok) throw new Error(`UE_V2_CONSTRAINT_COHERENCE_PARSE_FAILED:${parsed.message}`)
  const identities = new Map<string, { kind: string; statement: number }[]>()
  const add = (relation: ParseNode, constraint: ParseNode, statement: number) => {
    if (!constraint.conname) return
    const identity = JSON.stringify([relation.schemaname ?? 'public', relation.relname, constraint.conname])
    identities.set(identity, [...(identities.get(identity) ?? []), { kind: constraint.contype, statement }])
  }
  const column = (relation: ParseNode, declaration: ParseNode | undefined, statement: number) => {
    for (const entry of declaration?.constraints ?? []) if (entry.Constraint) add(relation, entry.Constraint, statement)
  }
  parsed.statements.forEach((statement, index) => {
    const create = statement.CreateStmt
    if (create) for (const entry of create.tableElts ?? []) {
      if (entry.Constraint) add(create.relation, entry.Constraint, index)
      if (entry.ColumnDef) column(create.relation, entry.ColumnDef, index)
    }
    const alter = statement.AlterTableStmt
    if (alter) for (const entry of alter.cmds ?? []) {
      const definition = entry.AlterTableCmd?.def
      if (definition?.Constraint) add(alter.relation, definition.Constraint, index)
      if (definition?.ColumnDef) column(alter.relation, definition.ColumnDef, index)
    }
  })
  const duplicates = [...identities].filter(([, producers]) => producers.length > 1)
    .map(([identity, producers]) => ({ identity: JSON.parse(identity), producers }))
  if (duplicates.length) throw new Error('UE_V2_DUPLICATE_NAMED_CONSTRAINT_PRODUCERS:' + JSON.stringify(duplicates))
}
