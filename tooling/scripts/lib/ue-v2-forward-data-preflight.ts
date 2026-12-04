/** Value-free data compatibility preflight for the bounded V2 forward upgrade.
 *
 * A forward bundle may add a validating rule (CHECK, UNIQUE/PRIMARY KEY, FOREIGN
 * KEY or unique index) to a table that already holds rows. The executor counts,
 * immediately before each such statement, the retained rows the rule would
 * reject and records only that count, never a value. Any incompatible rule is
 * skipped, the remaining statements continue so every incompatibility is
 * classified, and the whole locked transaction is then refused with
 * UE_UPGRADE_DATA_INCOMPATIBLE, so nothing is committed.
 */
import assert from 'node:assert/strict'
import { parseSql, type ParseNode } from '../../../apps/union-eyes/scripts/lib/sql-census/parse'

export type ForwardDataRule = 'check' | 'unique' | 'primary-key' | 'foreign-key' | 'unique-index'

export interface ForwardDataProbe {
  statementIndex: number
  object: string
  rule: ForwardDataRule
  table: string
  /** Every relation the probe reads: the table and, for a foreign key, its parent. */
  relations: string[]
  sql: string
}

export interface ForwardDataFinding {
  object: string
  rule: ForwardDataRule
  table: string
  /** null: PostgreSQL's own validation refused the rule, but no single owner could count the rows. */
  violatingRows: number | null
}

export const FORWARD_DATA_REMEDIATION: Readonly<Record<ForwardDataRule, string>> = Object.freeze({
  check: 'Rows fail the new CHECK rule. Correct or retire them under a governed data remediation, then rerun the upgrade.',
  unique: 'Rows duplicate the new UNIQUE key. Resolve the duplicates under a governed data remediation, then rerun the upgrade.',
  'primary-key': 'Rows duplicate or null the new primary key. Resolve them under a governed data remediation, then rerun the upgrade.',
  'foreign-key': 'Rows reference a parent that does not exist. Re-link or retire them under a governed data remediation, then rerun the upgrade.',
  'unique-index': 'Rows duplicate the new unique index key. Resolve the duplicates under a governed data remediation, then rerun the upgrade.',
})

const q = (s: string) => {
  assert.match(s, /^[A-Za-z_][A-Za-z0-9_$]*$/, 'UE_UPGRADE_DATA_PREFLIGHT_IDENTIFIER_REFUSED')
  return `"${s}"`
}
const rel = (r: ParseNode) => `${r.schemaname ?? 'public'}.${r.relname}`
const qrel = (name: string) => name.split('.').map(q).join('.')
const sval = (n: ParseNode) => n.String?.sval as string

/** The text inside the balanced parentheses that open at or after `from`. */
function balanced(text: string, from: number) {
  const open = text.indexOf('(', from)
  assert(open >= 0, 'UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
  let depth = 0, quote: string | undefined
  for (let i = open; i < text.length; i++) {
    const c = text[i]
    if (quote) { if (c === quote) quote = text[i + 1] === quote ? (i++, quote) : undefined; continue }
    if (c === "'" || c === '"') { quote = c; continue }
    if (c === '(') depth++
    else if (c === ')' && --depth === 0) return { inner: text.slice(open + 1, i), end: i + 1 }
  }
  assert.fail('UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
}

function splitTopLevel(text: string) {
  const parts: string[] = []
  let depth = 0, quote: string | undefined, start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quote) { if (c === quote) quote = text[i + 1] === quote ? (i++, quote) : undefined; continue }
    if (c === "'" || c === '"') quote = c
    else if (c === '(') depth++
    else if (c === ')') depth--
    else if (c === ',' && depth === 0) { parts.push(text.slice(start, i).trim()); start = i + 1 }
  }
  parts.push(text.slice(start).trim())
  return parts
}

const duplicateKeys = (table: string, keys: readonly string[], where = '') =>
  `SELECT COALESCE(sum(d.n-1),0)::bigint AS violating FROM (SELECT count(*) AS n FROM ONLY ${qrel(table)} WHERE ${
    keys.map(k => `(${k}) IS NOT NULL`).join(' AND ')}${where ? ` AND (${where})` : ''} GROUP BY ${keys.map(k => `(${k})`).join(',')} HAVING count(*)>1) d`

function constraintProbe(text: string, table: string, c: ParseNode, existing: ReadonlySet<string>): Omit<ForwardDataProbe, 'statementIndex' | 'object'> | undefined {
  if (c.skip_validation) return undefined
  const keys = (c.keys ?? []).map((k: ParseNode) => q(sval(k)))
  if (c.contype === 'CONSTR_CHECK') {
    const marker = text.search(/\bCHECK\s*\(/i)
    assert(marker >= 0, 'UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
    const { inner } = balanced(text, marker)
    // A CHECK admits NULL; only a FALSE result is a violation.
    return { rule: 'check', table, relations: [table], sql: `SELECT count(*)::bigint AS violating FROM ONLY ${qrel(table)} WHERE (${inner}) IS FALSE` }
  }
  if (c.contype === 'CONSTR_UNIQUE') {
    assert(keys.length && !c.including?.length, 'UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
    if (c.nulls_not_distinct) return { rule: 'unique', table, relations: [table], sql: `SELECT COALESCE(sum(d.n-1),0)::bigint AS violating FROM (SELECT count(*) AS n FROM ONLY ${qrel(table)} GROUP BY ${keys.join(',')} HAVING count(*)>1) d` }
    return { rule: 'unique', table, relations: [table], sql: duplicateKeys(table, keys) }
  }
  if (c.contype === 'CONSTR_PRIMARY') {
    assert(keys.length, 'UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
    return { rule: 'primary-key', table, relations: [table], sql: `SELECT ((SELECT count(*) FROM ONLY ${qrel(table)} WHERE ${keys.map((k: string) => `${k} IS NULL`).join(' OR ')})+(${duplicateKeys(table, keys)}))::bigint AS violating` }
  }
  if (c.contype === 'CONSTR_FOREIGN') {
    const child = (c.fk_attrs ?? []).map((k: ParseNode) => q(sval(k)))
    const parentCols = (c.pk_attrs ?? []).map((k: ParseNode) => q(sval(k)))
    assert(child.length && child.length === parentCols.length, 'UE_UPGRADE_DATA_PREFLIGHT_FK_COLUMNS_REQUIRED')
    assert(!c.fk_matchtype || c.fk_matchtype === 's', 'UE_UPGRADE_DATA_PREFLIGHT_FK_MATCH_REFUSED')
    const parentName = rel(c.pktable), parent = qrel(parentName)
    // A parent created by this bundle is empty: every non-null reference is an orphan.
    if (!existing.has(parentName)) return { rule: 'foreign-key', table, relations: [table], sql: `SELECT count(*)::bigint AS violating FROM ONLY ${qrel(table)} c WHERE ${
      child.map((k: string) => `c.${k} IS NOT NULL`).join(' AND ')}` }
    return { rule: 'foreign-key', table, relations: [table, parentName], sql: `SELECT count(*)::bigint AS violating FROM ONLY ${qrel(table)} c WHERE ${
      child.map((k: string) => `c.${k} IS NOT NULL`).join(' AND ')} AND NOT EXISTS (SELECT 1 FROM ${parent} p WHERE ${
      child.map((k: string, i: number) => `p.${parentCols[i]}=c.${k}`).join(' AND ')})` }
  }
  return undefined
}

function indexProbe(text: string, ix: ParseNode): Omit<ForwardDataProbe, 'statementIndex' | 'object'> | undefined {
  if (!ix.unique) return undefined
  const table = rel(ix.relation)
  const using = text.search(/\bON\s+(ONLY\s+)?[^\s(]+\s+(USING\s+\w+\s*)?\(/i)
  assert(using >= 0, 'UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
  const params = balanced(text, using)
  const texts = splitTopLevel(params.inner)
  const elems: ParseNode[] = (ix.indexParams ?? []).map((p: ParseNode) => p.IndexElem)
  assert.equal(texts.length, elems.length, 'UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
  const keys = elems.map((e, i) => {
    assert(!e.opclass?.length && !e.collation?.length && (!e.ordering || e.ordering === 'SORTBY_DEFAULT') &&
      (!e.nulls_ordering || e.nulls_ordering === 'SORTBY_NULLS_DEFAULT'), 'UE_UPGRADE_DATA_PREFLIGHT_INDEX_KEY_REFUSED')
    return e.name ? q(e.name) : texts[i]
  })
  let where = ''
  if (ix.whereClause) {
    const marker = text.slice(params.end).search(/\bWHERE\b/i)
    assert(marker >= 0, 'UE_UPGRADE_DATA_PREFLIGHT_SHAPE_REFUSED')
    where = text.slice(params.end + marker).replace(/^WHERE\s+/i, '').replace(/;\s*$/, '').trim()
  }
  if (ix.nulls_not_distinct) return { rule: 'unique-index', table, relations: [table], sql: `SELECT COALESCE(sum(d.n-1),0)::bigint AS violating FROM (SELECT count(*) AS n FROM ONLY ${qrel(table)}${where ? ` WHERE (${where})` : ''} GROUP BY ${keys.map(k => `(${k})`).join(',')} HAVING count(*)>1) d` }
  return { rule: 'unique-index', table, relations: [table], sql: duplicateKeys(table, keys, where) }
}

/** One probe for every validating rule the bundle adds to a table that already
 * exists in the preimage. New tables are empty and need no probe. */
export async function forwardDataCompatibilityProbes(
  bundle: { before: readonly { kind: string; id: string }[]; statements: readonly { phase: string; object: string; sql: string }[] },
): Promise<ForwardDataProbe[]> {
  const existing = new Set(bundle.before.filter(o => o.kind === 'relation').map(o => o.id.includes('.') ? o.id : `public.${o.id}`))
  const probes: ForwardDataProbe[] = []
  for (const [statementIndex, statement] of bundle.statements.entries()) {
    if (!/\b(ADD\s+CONSTRAINT|CREATE\s+UNIQUE\s+INDEX)\b/i.test(statement.sql)) continue
    const parsed = await parseSql(statement.sql)
    assert(parsed.ok && parsed.statements.length === 1, 'UE_UPGRADE_DATA_PREFLIGHT_PARSE_REFUSED')
    const node = parsed.statements[0]
    if (node.AlterTableStmt) {
      const table = rel(node.AlterTableStmt.relation)
      if (!existing.has(table)) continue
      for (const cmd of node.AlterTableStmt.cmds ?? []) {
        const c = cmd.AlterTableCmd
        if (c?.subtype !== 'AT_AddConstraint') continue
        const probe = constraintProbe(statement.sql, table, c.def.Constraint, existing)
        if (probe) probes.push({ statementIndex, object: statement.object, ...probe })
      }
    } else if (node.IndexStmt) {
      if (!existing.has(rel(node.IndexStmt.relation))) continue
      const probe = indexProbe(statement.sql, node.IndexStmt)
      if (probe) probes.push({ statementIndex, object: statement.object, ...probe })
    }
  }
  return probes
}

type ProbeClient = { query: (sql: string) => Promise<{ rows: Record<string, unknown>[] }> }

/** Counts one probe inside a savepoint, reading each involved table as its live owner with FORCE RLS lifted only for
 * the count (the caller holds ACCESS EXCLUSIVE locks, so no other session observes it). Returns UNCOUNTABLE when no
 * single owner may read every involved table; the caller then lets PostgreSQL's own validation decide. The caller
 * restores its own role afterwards. */
export async function countForwardDataViolations(client: ProbeClient, probe: ForwardDataProbe): Promise<number | 'UNCOUNTABLE'> {
  const live = (await client.query(`SELECT n.nspname||'.'||c.relname AS name,pg_catalog.pg_get_userbyid(c.relowner) AS owner,c.relforcerowsecurity AS force
    FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname||'.'||c.relname IN (${[...new Set(probe.relations)].map(name => (qrel(name), `'${name}'`)).join(',')})`)).rows
  assert.equal(live.length, new Set(probe.relations).size, `UE_UPGRADE_DATA_PREFLIGHT_TABLE_MISSING:${probe.table}`)
  const owners = new Map(live.map(row => [String(row.name), String(row.owner)]))
  const as = (owner: string) => client.query(`SET LOCAL ROLE ${q(owner)}`)
  await client.query('SAVEPOINT ue_forward_data_probe')
  try {
    // A forced policy would hide rows from the owner and under-count.
    for (const row of live) if (row.force === true) {
      await as(String(row.owner))
      await client.query(`ALTER TABLE ${qrel(String(row.name))} NO FORCE ROW LEVEL SECURITY`)
    }
    await as(owners.get(probe.table)!)
    const rows = (await client.query(probe.sql)).rows
    assert.equal(rows.length, 1, 'UE_UPGRADE_DATA_PREFLIGHT_COUNT_MISSING')
    const violating = Number(rows[0].violating)
    assert(Number.isSafeInteger(violating) && violating >= 0, 'UE_UPGRADE_DATA_PREFLIGHT_COUNT_MISSING')
    for (const row of live) if (row.force === true) {
      await as(String(row.owner))
      await client.query(`ALTER TABLE ${qrel(String(row.name))} FORCE ROW LEVEL SECURITY`)
    }
    await client.query('RELEASE SAVEPOINT ue_forward_data_probe')
    return violating
  } catch (error) {
    await client.query('ROLLBACK TO SAVEPOINT ue_forward_data_probe')
    await client.query('RELEASE SAVEPOINT ue_forward_data_probe')
    const code = (error as { code?: string }).code
    if (code === '42501') return 'UNCOUNTABLE'
    throw new Error(`UE_UPGRADE_DATA_PREFLIGHT_FAILED:${probe.object}:${code ?? 'UNKNOWN'}`)
  }
}

/** Standalone, in an explicit transaction the caller rolls back: every probe against the current schema. */
export async function runForwardDataCompatibilityProbes(client: ProbeClient, probes: readonly ForwardDataProbe[]): Promise<ForwardDataFinding[]> {
  const findings: ForwardDataFinding[] = []
  for (const probe of probes) {
    const count = await countForwardDataViolations(client, probe)
    findings.push({ object: probe.object, rule: probe.rule, table: probe.table, violatingRows: count === 'UNCOUNTABLE' ? null : count })
  }
  return findings
}

export function assertForwardDataCompatible(findings: readonly ForwardDataFinding[]) {
  const incompatible = findings.filter(f => f.violatingRows !== 0)
    .map(f => ({ ...f, remediation: FORWARD_DATA_REMEDIATION[f.rule] }))
    .sort((a, b) => a.object.localeCompare(b.object))
  if (incompatible.length) throw new Error('UE_UPGRADE_DATA_INCOMPATIBLE:' + JSON.stringify(incompatible))
}
