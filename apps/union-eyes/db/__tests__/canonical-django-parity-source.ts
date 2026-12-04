/** Test-only interpretation of the existing raw parity report for canonical V2.
 * Raw findings remain available. Only exact, independently source-bound client
 * defaults and Django's declared deferred NO ACTION keys are accounted for.
 */
import { isDeepStrictEqual } from 'node:util'
import type { CurrentColumn, CurrentModel, SourceTable } from '../../scripts/bootstrap-v2/source'

export interface ParityFinding {
  kind: string
  app?: string
  model?: string
  table: string
  column: string | null
  detail: Record<string, unknown>
}
export interface ParityReport {
  measured: number
  strict: number
  summary: Record<string, number>
  findings: ParityFinding[]
}
export interface LiveModelFact {
  table: string
  app: string
  model: string
  source: string
  sourceDigest: string
  columns: {
    name: string
    field: string
    type: string
    primaryKey: boolean
    hasClientDefault: boolean
    clientDefault: unknown
    defaultKind: CurrentColumn['defaultKind']
    defaultRepresentation: string | null
    foreignKey: CurrentColumn['foreignKey']
  }[]
}
export interface PhysicalDefault {
  table: string
  column: string
  expression: string | null
  identity: boolean
  generated: boolean
}
export interface PhysicalForeignKey {
  table: string
  columns: string[]
  parent: string
  referenced: string[]
  onDelete: string
  onUpdate: string
  deferrable: boolean
  initiallyDeferred: boolean
  validated: boolean
}
const strictKinds = new Set([
  'TABLE_ABSENT', 'COLUMN_ABSENT', 'TYPE_MISMATCH', 'NARROWER_PHYSICAL',
  'NULL_CONTRACT_MISMATCH', 'REQUIRED_COLUMN_UNKNOWN', 'ENUM_MEMBER_ABSENT',
  'FK_TARGET_MISMATCH', 'DEFAULT_DIVERGES', 'CHECK_REFUSES_CHOICE',
])
const key = (table: string, column: string) => JSON.stringify([table, column])
function unique<T>(rows: readonly T[], name: (row: T) => string): Map<string, T> {
  const map = new Map<string, T>()
  for (const row of rows) {
    const id = name(row)
    if (map.has(id)) throw Error('PARITY_SOURCE_EVIDENCE_DUPLICATED:' + id)
    map.set(id, row)
  }
  return map
}
export function projectCanonicalDjangoParity(input: {
  report: ParityReport
  models: readonly CurrentModel[]
  tables: readonly Pick<SourceTable, 'name' | 'source' | 'sourceDigest'>[]
  liveModels: readonly LiveModelFact[]
  physicalDefaults: readonly PhysicalDefault[]
  physicalForeignKeys: readonly PhysicalForeignKey[]
  declaredServerDefaults: readonly { table: string; column: string }[]
}) {
  const models = unique(input.models, m => m.table)
  const tables = unique(input.tables, t => t.name)
  const live = unique(input.liveModels, m => m.table)
  const physical = unique(input.physicalDefaults, c => key(c.table, c.column))
  const serverDefaults = unique(input.declaredServerDefaults, c => key(c.table, c.column))
  const integrity: string[] = []
  const rawSummary: Record<string, number> = {}
  for (const finding of input.report.findings) rawSummary[finding.kind] = (rawSummary[finding.kind] ?? 0) + 1
  if (!isDeepStrictEqual(rawSummary, input.report.summary) ||
      input.report.strict !== input.report.findings.filter(finding => strictKinds.has(finding.kind)).length)
    integrity.push('PARITY_RAW_REPORT_COUNTS_DIFFER')
  const fields = new Map<string, { model: CurrentModel; column: CurrentColumn; live: LiveModelFact['columns'][number] }>()
  const expectedFks = new Map<string, CurrentColumn['foreignKey']>()
  for (const [table, model] of models) {
    const selected = tables.get(table), observed = live.get(table)
    if (!selected || selected.source !== model.source || selected.sourceDigest !== model.sourceDigest ||
        !observed || observed.source !== model.source || observed.sourceDigest !== model.sourceDigest ||
        observed.app !== model.app || observed.model !== model.model) {
      integrity.push('PARITY_CURRENT_MODEL_SOURCE_DIFFERS:' + table)
      continue
    }
    const columns = unique(model.columns, c => c.name), facts = unique(observed.columns, c => c.name)
    if (!isDeepStrictEqual([...columns.keys()].sort(), [...facts.keys()].sort()))
      integrity.push('PARITY_CURRENT_MODEL_COLUMN_SET_DIFFERS:' + table)
    for (const [name, column] of columns) {
      const fact = facts.get(name)
      if (!fact || fact.type !== column.type || fact.primaryKey !== column.primaryKey ||
          fact.hasClientDefault !== column.hasClientDefault || fact.defaultKind !== column.defaultKind ||
          !isDeepStrictEqual(fact.clientDefault, column.clientDefault) ||
          !isDeepStrictEqual(fact.foreignKey, column.foreignKey)) {
        integrity.push('PARITY_CURRENT_MODEL_FIELD_DIFFERS:' + table + '.' + name)
        continue
      }
      fields.set(key(table, name), { model, column, live: fact })
      if (column.foreignKey) {
        expectedFks.set(key(table, name), column.foreignKey)
        const actual = input.physicalForeignKeys.filter(fk => fk.table === table && fk.columns.includes(name))
        // Besides Django's own key, only the canonical tenant-bound composite key to the same parent may hold the
        // column: (organization_id, column) -> parent(organization_id, referenced column), immediate and validated.
        const own = actual.filter(fk => isDeepStrictEqual(fk.columns, [name]))
        const tenantBound = actual.filter(fk => fk !== own[0] &&
          !(name === 'organization_id' && fk.columns.length === 2 && fk.columns[0] === 'organization_id'))
        if (column.foreignKey.databaseSemantics !== 'NO ACTION DEFERRABLE INITIALLY DEFERRED' || own.length !== 1 ||
            own[0].parent !== column.foreignKey.table ||
            !isDeepStrictEqual(own[0].referenced, [column.foreignKey.column]) ||
            own[0].onDelete !== 'NO ACTION' || own[0].onUpdate !== 'NO ACTION' ||
            !own[0].deferrable || !own[0].initiallyDeferred || !own[0].validated ||
            tenantBound.some(fk => !isDeepStrictEqual(fk.columns, ['organization_id', name]) ||
              fk.parent !== column.foreignKey!.table || !isDeepStrictEqual(fk.referenced, ['organization_id', column.foreignKey!.column]) ||
              fk.onDelete !== 'NO ACTION' || fk.onUpdate !== 'NO ACTION' || fk.deferrable || fk.initiallyDeferred || !fk.validated))
          integrity.push('PARITY_CURRENT_FOREIGN_KEY_SOURCE_DIFFERS:' + table + '.' + name)
      }
    }
  }
  const accounted: { finding: ParityFinding; source: string; reason: string }[] = []
  const unexpected: ParityFinding[] = []
  const seen = new Set<string>()
  for (const finding of input.report.findings) {
    const id = JSON.stringify([finding.kind, finding.table, finding.column])
    if (seen.has(id)) throw Error('PARITY_FINDING_DUPLICATED:' + id)
    seen.add(id)
    const field = finding.column ? fields.get(key(finding.table, finding.column)) : undefined
    if (field && finding.app === field.model.app && finding.model === field.model.model &&
        finding.detail.field === field.live.field) {
      const physicalDefault = physical.get(key(finding.table, finding.column!))
      if (finding.kind === 'DEFAULT_DIVERGES' && finding.detail.database === null &&
          finding.detail.django === field.live.defaultRepresentation &&
          physicalDefault?.expression === null && !physicalDefault.identity && !physicalDefault.generated &&
          !field.column.primaryKey && field.column.hasClientDefault &&
          ['SCALAR', 'CALLABLE'].includes(field.column.defaultKind ?? '') &&
          !serverDefaults.has(key(finding.table, finding.column!))) {
        accounted.push({ finding, source: field.model.source, reason: 'EXACT_CURRENT_CLIENT_ONLY_DEFAULT_NO_DECLARED_SERVER_DEFAULT' })
        continue
      }
      const fk = expectedFks.get(key(finding.table, finding.column!))
      if (finding.kind === 'FK_DELETE_RULE_MISMATCH' && fk && finding.detail.django === fk.onDelete &&
          finding.detail.database === 'NO ACTION' && finding.detail.risk === 'DB_BLOCKS_WHAT_ORM_CASCADES' &&
          !integrity.includes('PARITY_CURRENT_FOREIGN_KEY_SOURCE_DIFFERS:' + finding.table + '.' + finding.column)) {
        accounted.push({ finding, source: field.model.source, reason: 'EXACT_CURRENT_DEFERRED_NO_ACTION_FOREIGN_KEY' })
        continue
      }
    }
    unexpected.push(finding)
  }
  const summary: Record<string, number> = {}
  for (const finding of unexpected) summary[finding.kind] = (summary[finding.kind] ?? 0) + 1
  return {
    rawReport: input.report,
    accounted,
    integrity,
    report: { ...input.report, findings: unexpected, strict: unexpected.filter(f => strictKinds.has(f.kind)).length, summary },
  }
}
