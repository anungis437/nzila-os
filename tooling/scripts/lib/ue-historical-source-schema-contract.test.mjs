import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  assertHistoricalSourceSchemaCompatibility,
  historicalSourceReader,
  HISTORICAL_WORKTREE,
} from './ue-historical-qualification.mjs'
import {
  compileAdditionalDefinition,
  assertConvergenceTransition,
  summarizeConvergencePhase,
  deriveConvergenceResidual,
  sqlDefinitionEffects,
} from './ue-additional-historical-context-v1.mjs'

const W = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const SIDE_BRANCH_PUBLICATION = 'ca194fc070aee492d96e81b6874f5ac98702b740'
const definition = compileAdditionalDefinition(W).definition
const contract = definition.profiles.LEGACY_0103_0077_CONVERGENCE_DECLARATIONS.sourceSchemaContract
const reader = historicalSourceReader(W)
const INCOMPATIBLE = /HISTORICAL_SOURCE_SCHEMA_INCOMPATIBLE/

test('the bound legacy publication is an ancestor whose prefix bytes are the candidate prefix', () => {
  const receipt = assertHistoricalSourceSchemaCompatibility(contract, reader)
  assert.equal(receipt.compatible, true)
  assert.equal(receipt.sourcePublication, contract.sourcePublication)
  assert.deepEqual(receipt.surfaces.map((s) => [s.name, s.entries]), [['platform', 102], ['scoped', 72]])
})

test('refuses the ca194 side-branch declaration publication before any measurement', () => {
  const sideBranch = { ...contract, sourcePublication: SIDE_BRANCH_PUBLICATION, declarationPublication: SIDE_BRANCH_PUBLICATION }
  assert.throws(() => assertHistoricalSourceSchemaCompatibility(sideBranch, reader), INCOMPATIBLE)
  if (reader.commit(SIDE_BRANCH_PUBLICATION)) {
    assert.equal(reader.isAncestor(SIDE_BRANCH_PUBLICATION, reader.candidate()), false)
    // Even with ancestry forged, its journals do not contain the declared prefix.
    const forged = { ...reader, isAncestor: () => true }
    assert.throws(() => assertHistoricalSourceSchemaCompatibility(sideBranch, forged), /does not contain the declared boundary/)
  }
})

test('refuses an ancestor publication whose prefix migration bytes differ from the candidate', () => {
  const changed = 'apps/union-eyes/db/migrations-platform/0103_member_history_integrity.sql'
  const altered = {
    ...reader,
    read: (ref, file) => {
      const bytes = reader.read(ref, file)
      return ref !== HISTORICAL_WORKTREE && file === changed ? Buffer.concat([bytes, Buffer.from('\n-- divergent\n')]) : bytes
    },
  }
  assert.throws(() => assertHistoricalSourceSchemaCompatibility(contract, altered), /0103_member_history_integrity\.sql bytes differ/)
})

test('refuses a publication whose journal order through the prefix differs', () => {
  const journal = 'apps/union-eyes/db/migrations-cache/meta/_journal.json'
  const reordered = {
    ...reader,
    read: (ref, file) => {
      const bytes = reader.read(ref, file)
      if (ref === HISTORICAL_WORKTREE || file !== journal) return bytes
      const value = JSON.parse(bytes)
      ;[value.entries[1], value.entries[2]] = [value.entries[2], value.entries[1]]
      return Buffer.from(JSON.stringify(value))
    },
  }
  assert.throws(() => assertHistoricalSourceSchemaCompatibility(contract, reordered), /journal prefix .* differs/)
})

const STRICT = ['TABLE_ABSENT', 'MISSING_COLUMN', 'TYPE_MISMATCH', 'UNIQUE_ABSENT', 'NULLABLE_DECLARED_BUT_REQUIRED']
const residualFindings = [
  { kind: 'TABLE_ABSENT', table: 'ue_later_relation', detail: 'declared by the ORM, absent from the database' },
  { kind: 'MISSING_COLUMN', table: 'claims', column: 'case_kind', detail: 'declared by the ORM, absent from the database' },
]
const residualKeys = ['MISSING_COLUMN|claims|case_kind|', 'TABLE_ABSENT|ue_later_relation||']
const protocol = [{ kind: 'SHAPE_DRIFT', table: 'members', column: 'status', detail: 'drift' }]
const observe = (findings) => ({ findings, strictKinds: STRICT })

test('an exact source-derived residual satisfies the original strict baseline', () => {
  const m = summarizeConvergencePhase(contract.transitions.BASELINE, residualKeys, observe([...residualFindings, ...protocol]))
  assert.equal(assertConvergenceTransition(contract.transitions.BASELINE, m, residualKeys, m), true)
})

test('an unexpected extra strict finding fails the baseline', () => {
  const extra = { kind: 'TYPE_MISMATCH', table: 'member_history_events', column: 'user_id', detail: 'ORM uuid vs database text' }
  const m = summarizeConvergencePhase(contract.transitions.BASELINE, residualKeys, observe([...residualFindings, ...protocol, extra]))
  assert.deepEqual(m.unexpectedStrict, ['TYPE_MISMATCH|member_history_events|user_id|'])
  assert.throws(() => assertConvergenceTransition(contract.transitions.BASELINE, m, residualKeys, m), /Original strict source prerequisite differs/)
})

test('a missing expected residual finding fails', () => {
  assert.throws(
    () => summarizeConvergencePhase(contract.transitions.BASELINE, residualKeys, observe([residualFindings[0], ...protocol])),
    /Expected source-derived residual finding absent: MISSING_COLUMN\|claims\|case_kind\|/,
  )
})

test('integrity pins apply to findings outside the residual', () => {
  const transition = contract.transitions.INTEGRITY_OPEN
  const opened = Object.entries(transition.protocolCounts).flatMap(([kind, n]) =>
    Array.from({ length: n }, (_, i) => ({ kind, table: 't' + i, column: 'c', detail: kind, data: { name: kind + i } })),
  )
  const baseline = summarizeConvergencePhase(contract.transitions.BASELINE, residualKeys, observe(residualFindings))
  const m = summarizeConvergencePhase(transition, residualKeys, observe([...residualFindings, ...opened]))
  assert.equal(assertConvergenceTransition(transition, m, residualKeys, baseline), true)
  const short = summarizeConvergencePhase(transition, residualKeys, observe([...residualFindings, ...opened.slice(1)]))
  assert.throws(() => assertConvergenceTransition(transition, short, residualKeys, baseline), /integrity phase source prerequisite differs/)
})

test('the residual is derived from declarations and classified DDL, not from findings', async () => {
  const require = createRequire(path.join(W, 'apps/union-eyes/package.json'))
  const { loadModule, parse } = await import(pathToFileURL(require.resolve('libpg-query')).href)
  await loadModule()
  const effects = async (sql, at) => sqlDefinitionEffects((await parse(sql)).stmts.map((s) => s.stmt), { sha256: 'a'.repeat(64), ...at })
  const prefixSql = 'CREATE TABLE public.claims (id uuid PRIMARY KEY, organization_id uuid NOT NULL);'
  const laterSql = 'ALTER TABLE public.claims ADD COLUMN case_kind text; CREATE TABLE public.ue_later_relation (id uuid PRIMARY KEY);'
  const prefix = { ...(await effects(prefixSql, { path: 'prefix.sql' })), texts: [prefixSql] }
  const later = { class: 'LATER_PUBLICATION_MIGRATION', ...(await effects(laterSql, { path: 'later.sql' })) }
  const column = (name) => ({ name, notNull: false, hasDefault: false, clientFilled: false, generated: false, defaultSql: null, notNullIn: 0 })
  const table = (name, columns) => ({ schema: 'public', name, label: name, columns: columns.map(column), uniqueKeys: [], foreignKeys: [], indexes: [], checks: [], variantCount: 1 })
  const declared = [table('claims', ['id', 'organization_id', 'case_kind']), table('ue_later_relation', ['id']), table('ue_nowhere', ['id'])]
  const django = { tables: [], columns: [], uniques: [], foreignKeys: [], indexes: [], checks: [], texts: [] }
  const entries = deriveConvergenceResidual({ declared, prefix, outside: [later], django })
  assert.deepEqual(entries.map((e) => [e.key, e.provenance.class, e.provenance.path]), [
    ['MISSING_COLUMN|claims|case_kind|', 'LATER_PUBLICATION_MIGRATION', 'later.sql'],
    ['TABLE_ABSENT|ue_later_relation||', 'LATER_PUBLICATION_MIGRATION', 'later.sql'],
  ])
  // A declaration with creating DDL in neither the prefix nor the publication's outside sources is never expected.
  assert.ok(!entries.some((e) => e.table === 'ue_nowhere'))
})
