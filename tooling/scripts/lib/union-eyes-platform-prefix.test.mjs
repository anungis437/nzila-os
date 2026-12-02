/** Explicit process ports prove executor sequencing, not a native database or prefix fixture. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { applyPlatformMigrations } from './union-eyes-platform-migrations.mjs'
import { assertExactHistoricalQualificationPrefix, HISTORICAL_PLATFORM_THROUGH, HISTORICAL_SCOPED_THROUGH } from './ue-historical-qualification.mjs'

const hash = value => createHash('sha256').update(value).digest('hex')
function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-platform-prefix-component-'))
  const entries = [{ tag: '0000_first', when: 1 }, { tag: '0001_second', when: 2 }]
  fs.writeFileSync(path.join(directory, '_journal.json'), JSON.stringify({ entries }))
  const sql = entries.map(({ tag }) => `SELECT '${tag}'`)
  for (let i = 0; i < entries.length; i++) fs.writeFileSync(path.join(directory, entries[i].tag + '.sql'), sql[i])
  return { entries, sql, options: { journalPath: path.join(directory, '_journal.json'), migrationsDir: directory }, dispose: () => fs.rmSync(directory, { recursive: true }) }
}
function client({ present = false, initial = [] } = {}) {
  const calls = [], rows = initial.map((hash, index) => ({ id: index + 1, hash }))
  return { calls, rows, async query(sql, params) {
    calls.push({ sql, params })
    if (sql.startsWith('SELECT EXISTS(')) return { rows: [{ present }] }
    if (sql === 'SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id') return { rows: rows.map(row => ({ hash: row.hash })) }
    if (sql.startsWith('SELECT to_regclass')) return { rows: [{ regclass: 'drizzle.__drizzle_migrations' }] }
    if (sql === 'SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id') return { rows: structuredClone(rows) }
    if (sql.startsWith('INSERT INTO drizzle.__drizzle_migrations')) rows.push({ id: rows.length + 1, hash: params[0] })
    return { rows: [] }
  } }
}
const writes = value => value.calls.filter(row => /^(CREATE|INSERT|ALTER|DROP|GRANT|REVOKE|BEGIN|COMMIT|ROLLBACK)/.test(row.sql))

test('invalid boundary combinations and unknown tags refuse before any database query', async () => {
  const f = fixture()
  try { for (const extra of [{ throughTag: '' }, { throughTag: null }, { throughTag: 4 }, { throughTag: 'unknown' }, { throughTag: '0000_first', onlyTags: ['0000_first'] }]) {
    const c = client(); await assert.rejects(applyPlatformMigrations(c, { ...f.options, ...extra })); assert.deepEqual(c.calls, [])
  } } finally { f.dispose() }
})
test('canonical prefix refuses before replay, ledger, catalog, data or transaction writes', async () => {
  const f = fixture(), c = client({ present: true })
  try {
    await assert.rejects(applyPlatformMigrations(c, { ...f.options, throughTag: '0000_first' }), /PLATFORM_PREFIX_REQUIRES_HISTORICAL_TARGET/)
    assert.equal(c.calls.length, 1); assert.deepEqual(writes(c), []); assert.deepEqual(c.rows, [])
  } finally { f.dispose() }
})
test('ambiguous canonical receipt metadata also refuses before writes', async () => {
  const f = fixture(), c = client({ present: null })
  try { await assert.rejects(applyPlatformMigrations(c, { ...f.options, throughTag: '0000_first' })); assert.deepEqual(writes(c), []) } finally { f.dispose() }
})
test('applies exact inclusive prefix once, leaving later source SQL unapplied', async () => {
  const f = fixture(), c = client()
  try {
    assert.deepEqual(await applyPlatformMigrations(c, { ...f.options, throughTag: '0000_first' }), { applied: 1, appliedTags: ['0000_first'] })
    assert.deepEqual(c.rows.map(row => row.hash), [hash(f.sql[0])])
    assert.equal(c.calls.some(row => row.sql === f.sql[1]), false)
    assert.deepEqual(await applyPlatformMigrations(c, { ...f.options, throughTag: '0000_first' }), { applied: 0, appliedTags: [] })
    assert.equal(c.calls.filter(row => row.sql === f.sql[0]).length, 1)
  } finally { f.dispose() }
})
test('does not relabel a target already beyond the requested prefix', async () => {
  const f = fixture(), c = client({ initial: [hash("SELECT '0000_first'"), hash("SELECT '0001_second'")] })
  try { await assert.rejects(applyPlatformMigrations(c, { ...f.options, throughTag: '0000_first' }), /ALREADY_PAST_BOUNDARY/); assert.equal(c.calls.some(row => row.sql === f.sql[0] || row.sql === f.sql[1]), false) } finally { f.dispose() }
})
test('retains gap detection instead of stamping missing predecessors', async () => {
  const f = fixture(), c = client({ initial: [hash("SELECT '0001_second'")] })
  try { await assert.rejects(applyPlatformMigrations(c, { ...f.options, throughTag: '0001_second' }), /ledger integrity failure/); assert.equal(c.rows.length, 1) } finally { f.dispose() }
})
test('ordinary historical full apply still applies all source entries', async () => {
  const f = fixture(), c = client()
  try { assert.deepEqual(await applyPlatformMigrations(c, f.options), { applied: 2, appliedTags: ['0000_first', '0001_second'] }) } finally { f.dispose() }
})
test('ordinary mode still probes canonical receipt before opening a legacy journal', async () => {
  const c = client()
  await assert.rejects(applyPlatformMigrations(c, { journalPath: '/absent/legacy/journal.json', migrationsDir: '/absent/legacy' }), /journal missing/)
  assert.equal(c.calls.length, 1); assert.ok(c.calls[0].sql.startsWith('SELECT EXISTS(')); assert.deepEqual(writes(c), [])
})

test('qualified context checks exact independent source prefix and role graph before any epoch claim', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-exact-historical-context-component-'))
  const entries = [
    { dir: 'migrations-platform', tags: ['0102_previous', HISTORICAL_PLATFORM_THROUGH, '0104_later'] },
    { dir: 'migrations-cache', tags: ['0076_previous', HISTORICAL_SCOPED_THROUGH, '0078_later'] },
  ]
  const source = []
  for (const { dir, tags } of entries) {
    const directory = path.join(root, 'apps/union-eyes/db', dir)
    fs.mkdirSync(path.join(directory, 'meta'), { recursive: true })
    fs.writeFileSync(path.join(directory, 'meta/_journal.json'), JSON.stringify({ entries: tags.map(tag => ({ tag })) }))
    for (const tag of tags) {
      const sql = `SELECT '${tag}'`; fs.writeFileSync(path.join(directory, tag + '.sql'), sql)
      if (tag.endsWith('_previous') || tag === HISTORICAL_PLATFORM_THROUGH || tag === HISTORICAL_SCOPED_THROUGH) source.push(hash(sql))
    }
  }
  const roles = ['union_eyes_runtime', 'union_eyes_system'].map(rolname => ({ rolname, rolsuper: false, rolcanlogin: false, rolbypassrls: false, rolinherit: true, rolcreatedb: false, rolcreaterole: false, rolreplication: false }))
  const rows = source.map((hash, index) => ({ id: index + 1, hash }))
  try {
    for (const change of ['none', 'missing-predecessor', 'future-row', 'privileged-role', 'unissued-role-edge', 'canonical-receipt']) {
      const observed = { rows: structuredClone(rows), roles: structuredClone(roles), edges: [], present: false }
      if (change === 'missing-predecessor') observed.rows.shift()
      if (change === 'future-row') observed.rows.push({ id: 5, hash: hash("SELECT '0104_later'") })
      if (change === 'privileged-role') observed.roles[0].rolcanlogin = true
      if (change === 'unissued-role-edge') observed.edges.push({ member: 'unexpected', parent: 'union_eyes_runtime' })
      if (change === 'canonical-receipt') observed.present = true
      const calls = []
      const c = { async query(sql) {
        calls.push(sql)
        if (sql.startsWith('SELECT to_regclass')) return { rows: [{ regclass: 'drizzle.__drizzle_migrations' }] }
        if (sql === 'SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id') return { rows: observed.rows }
        if (sql.startsWith('SELECT rolname')) return { rows: observed.roles }
        if (sql.startsWith('SELECT member.rolname')) return { rows: observed.edges }
        if (sql.startsWith('SELECT EXISTS')) return { rows: [{ present: observed.present }] }
        throw Error('Unexpected component SQL')
      } }
      if (change === 'none') assert.equal((await assertExactHistoricalQualificationPrefix(c, { repoRoot: root })).roleProfileVerified, true)
      else await assert.rejects(assertExactHistoricalQualificationPrefix(c, { repoRoot: root }))
      assert.equal(calls.some(sql => /^(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|GRANT|REVOKE|BEGIN|COMMIT)/.test(sql)), false)
    }
  } finally { fs.rmSync(root, { recursive: true }) }
})
