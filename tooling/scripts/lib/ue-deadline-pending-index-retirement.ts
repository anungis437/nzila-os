/** One source-owned obsolete pending-reminder arbiter. No executor or target observations. */
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { createHash } from 'node:crypto'
import type { UpgradeObject, UpgradeStatement } from './ue-v2-forward-upgrade'

export const OBSOLETE_PENDING_REMINDER_INDEX = 'public.ue_v2_deadline_reminders_deadline_remind_b3dba5d3910d'
const table = 'public.deadline_reminders'
const oldColumns = ['source_deadline_id', 'recipient_email_hash', 'offset_days', 'reminder_kind']
const currentColumns = ['organization_id', 'source_table', ...oldColumns]
const namePattern = /^[a-z_][a-z0-9_]{0,62}$/
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
function requireSource(condition: unknown, reason: string): asserts condition { assert(condition, 'UE_DEADLINE_PENDING_RETIREMENT_' + reason) }
const definition = (name: string, columns: readonly string[]) => `CREATE UNIQUE INDEX ${name} ON public.deadline_reminders USING btree (${columns.join(', ')}) WHERE (status = 'pending'::text)`
const nativeIndex = (id: string, columns: readonly string[]): UpgradeObject => ({ kind: 'index', id, definition: {
  live: true, ready: true, valid: true, unique: true, definition: definition(id.slice('public.'.length), columns), nulls_not_distinct: false,
} })
const statement = (): UpgradeStatement => ({ phase: 'retire-index', object: OBSOLETE_PENDING_REMINDER_INDEX,
  sql: 'DROP INDEX "public"."ue_v2_deadline_reminders_deadline_remind_b3dba5d3910d"' })

/** Exact canonical native descriptor; the compiler-selected new name is opaque. */
export function closedPendingReminderRetirement(before: readonly UpgradeObject[], fresh: readonly UpgradeObject[]): {
  statement: UpgradeStatement; replacement: UpgradeObject
} | undefined {
  const obsolete = before.filter(row => row.kind === 'index' && row.id === OBSOLETE_PENDING_REMINDER_INDEX)
  requireSource(obsolete.length <= 1, 'DUPLICATE_OLD_INDEX')
  if (!obsolete.length || fresh.some(row => row.kind === 'index' && row.id === OBSOLETE_PENDING_REMINDER_INDEX)) return undefined
  requireSource(isDeepStrictEqual(obsolete[0], nativeIndex(OBSOLETE_PENDING_REMINDER_INDEX, oldColumns)), 'OLD_NATIVE_PREIMAGE')
  for (const [label, source] of [['BEFORE', before], ['FRESH', fresh]] as const) {
    const parent = source.filter(row => row.kind === 'relation' && row.id === table)
    requireSource(parent.length === 1 && parent[0].definition.kind === 'r' && parent[0].definition.owner === 'ue_v2_owner', label + '_CANONICAL_OWNER')
    // A constraint-owned arbiter is outside this standalone-index retirement.
    requireSource(!source.some(row => row.kind === 'constraint' && row.id.startsWith('deadline_reminders.') &&
      (row.id === 'deadline_reminders.' + OBSOLETE_PENDING_REMINDER_INDEX.slice(7) ||
       ['u', 'p'].includes(String(row.definition.type)) && String(row.definition.definition).includes('(' + oldColumns.join(', ') + ')'))), label + '_CONSTRAINT_OWNERSHIP')
  }
  const replacement = fresh.filter(row => row.kind === 'index' && row.id.startsWith('public.') &&
    namePattern.test(row.id.slice(7)) && isDeepStrictEqual(row, nativeIndex(row.id, currentColumns)))
  requireSource(replacement.length === 1, 'EXACT_SOURCE_REPLACEMENT')
  return { statement: statement(), replacement: structuredClone(replacement[0]) }
}

/** Validate only the closed unit, never caller-supplied arbitrary retirement SQL. */
export function assertClosedPendingReminderRetirement(unit: UpgradeStatement, before: readonly UpgradeObject[], fresh: readonly UpgradeObject[], preceding: readonly UpgradeStatement[]) {
  const source = closedPendingReminderRetirement(before, fresh)
  requireSource(source && isDeepStrictEqual(unit, source.statement), 'UNIT_NOT_CLOSED_SOURCE')
  if (!before.some(row => isDeepStrictEqual(row, source.replacement))) {
    const creates = preceding.filter(row => row.phase === 'index' && row.object === source.replacement.id)
    requireSource(creates.length === 1 && creates[0].role === undefined &&
      creates[0].sql.replace(/^(?:\s|--[^\n]*(?:\n|$))*/, '').replace(/;\s*$/, '').trimEnd() === source.replacement.definition.definition,
    'REPLACEMENT_NOT_CREATED_FIRST')
  }
  return source
}

/** Snapshot/deduplicate all prospective closed units before an executor awaits.
 * Only these fresh, immutable canonical statements may become execution SQL. */
export function prepareClosedPendingReminderRetirements(before: readonly UpgradeObject[], fresh: readonly UpgradeObject[], statements: readonly UpgradeStatement[]) {
  const closed = new Map<number, Readonly<UpgradeStatement>>()
  const seen = new Set<string>()
  for (const [index, unit] of statements.entries()) {
    if (unit.phase !== 'retire-index') continue
    requireSource(!seen.has(unit.object), 'DUPLICATE_UNIT')
    const source = assertClosedPendingReminderRetirement(unit, before, fresh, statements.slice(0, index))
    closed.set(index, Object.freeze(source.statement)); seen.add(unit.object)
  }
  return closed
}

/** Keep exact emitted SQL for only the two source units needed to establish this
 * retirement's ordering/identity; all other recipe units retain their old format. */
export function pendingReminderGeometrySourceStatements(before: readonly UpgradeObject[], fresh: readonly UpgradeObject[], statements: readonly UpgradeStatement[]): RecipeUnit[] {
  const closed = prepareClosedPendingReminderRetirements(before, fresh, statements)
  const replacementIds = new Set([...closed.keys()].map(index => assertClosedPendingReminderRetirement(statements[index], before, fresh, statements.slice(0, index)).replacement.id))
  return statements.map(({ phase, object, sql, role }, index) => ({ phase, object,
    ...(closed.has(index) || phase === 'index' && replacementIds.has(object) ? { sql } : { sqlSha256: sha(sql) }), ...(role ? { role } : {}) }))
}

const textCollation = { name: 'pg_catalog.default', ctype: null, collate: null, version: null, encoding: -1, provider: 'd', icuLocale: null, deterministic: true }
function geometryIndex(name: string, columns: readonly string[]) {
  return { keys: columns.map((column, index) => ({ column, include: false,
    opclass: column === 'offset_days' ? 'pg_catalog.int4_ops' : ['organization_id', 'source_deadline_id'].includes(column) ? 'pg_catalog.uuid_ops' : 'pg_catalog.text_ops',
    position: index + 1, collation: ['recipient_email_hash', 'reminder_kind', 'source_table'].includes(column) ? textCollation : null,
    descending: false, expression: null, nullsFirst: false })), live: true, name, ready: true, valid: true, method: 'btree', unique: true,
    options: [], primary: false, exclusion: false, immediate: true, predicate: "(status = 'pending'::text)", tablespace: null, replicaIdentity: false, nullsNotDistinct: false }
}
type GeometryRow = { schema: string; table: string; kind: string; constraints: Record<string, unknown>[]; indexes: Record<string, unknown>[] }
type RecipeUnit = { phase: string; object: string; sql?: string; sqlSha256?: string; role?: string }
/** Pure geometry projection uses complete independently bound old/fresh descriptors.
 * Recipe units retain SQL hashes; the one accepted hash derives from this closed unit. */
export function assertClosedPendingReminderGeometryRetirement(unit: RecipeUnit, prior: GeometryRow, fresh: GeometryRow, before: readonly {kind: string; id: string}[], preceding: readonly RecipeUnit[]) {
  const expected = statement()
  requireSource(Object.keys(unit).every(key => ['phase', 'object', 'sql', 'sqlSha256', 'role'].includes(key)) &&
    unit.phase === expected.phase && unit.object === expected.object && unit.role === undefined &&
    unit.sql === expected.sql && (unit.sqlSha256 === undefined || unit.sqlSha256 === sha(unit.sql)), 'GEOMETRY_UNIT_NOT_CLOSED_SOURCE')
  requireSource(prior.schema === 'public' && fresh.schema === 'public' && prior.table === 'deadline_reminders' && fresh.table === prior.table && prior.kind === 'r' && fresh.kind === 'r', 'GEOMETRY_PARENT')
  requireSource(before.some(row => row.kind === 'index' && row.id === expected.object), 'GEOMETRY_BEFORE_REQUIRED')
  const old = prior.indexes.filter(row => row.name === expected.object)
  requireSource(old.length === 1 && isDeepStrictEqual(old[0], geometryIndex(expected.object, oldColumns)), 'GEOMETRY_OLD_PREIMAGE')
  requireSource(!fresh.indexes.some(row => row.name === expected.object), 'GEOMETRY_OLD_STILL_SELECTED')
  requireSource(!prior.constraints.some(row => ['u', 'p'].includes(String(row.kind)) && isDeepStrictEqual(row.columns, oldColumns)), 'GEOMETRY_CONSTRAINT_OWNERSHIP')
  const current = fresh.indexes.filter(row => typeof row.name === 'string' && row.name.startsWith('public.') &&
    namePattern.test(row.name.slice(7)) && isDeepStrictEqual(row, geometryIndex(row.name, currentColumns)))
  requireSource(current.length === 1, 'GEOMETRY_EXACT_REPLACEMENT')
  const id = String(current[0].name)
  if (!before.some(row => row.kind === 'index' && row.id === id)) {
    const creates = preceding.filter(row => row.phase === 'index' && row.object === id)
    requireSource(creates.length === 1 && creates[0].role === undefined && typeof creates[0].sql === 'string' &&
      creates[0].sql.replace(/^(?:\s|--[^\n]*(?:\n|$))*/, '').replace(/;\s*$/, '').trimEnd() === definition(id.slice(7), currentColumns) &&
      (creates[0].sqlSha256 === undefined || creates[0].sqlSha256 === sha(creates[0].sql)), 'GEOMETRY_REPLACEMENT_NOT_CREATED_FIRST')
  }
}
