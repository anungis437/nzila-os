/** Synthetic source/ledger port; native registered-prefix execution is separate. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  readSourceVerifiedMigrationPhase,
  assertSourceVerifiedMigrationPhase,
  hasAppliedSourceMigration,
} from './union-eyes-migration-phase-context.mjs'
const sha = (value) => createHash('sha256').update(value).digest('hex')
function fixture() {
  const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-phase-context-'))
  const sources = {
    platform: [
      ['0000_first', 'SELECT 1;'],
      ['0001_next', 'SELECT 2;'],
    ],
    scoped: [['0000_scope', 'SELECT 3;']],
  }
  for (const [stream, entries] of Object.entries(sources)) {
    const dir = path.join(
      repoRoot,
      'apps/union-eyes/db',
      stream === 'platform' ? 'migrations-platform' : 'migrations-cache',
    )
    fs.mkdirSync(path.join(dir, 'meta'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'meta/_journal.json'),
      JSON.stringify({ entries: entries.map(([tag], idx) => ({ tag, idx, when: idx + 1 })) }),
    )
    for (const [tag, sql] of entries) fs.writeFileSync(path.join(dir, tag + '.sql'), sql)
  }
  const rows = [
    { id: 1, hash: sha('SELECT 1;') },
    { id: 2, hash: sha('SELECT 3;') },
  ]
  let reads = 0
  const client = {
    query: async (sql) => {
      if (sql.includes('to_regclass'))
        return {
          rows: [
            {
              regclass: sql.includes('bootstrap_attestations')
                ? null
                : 'drizzle.__drizzle_migrations',
            },
          ],
        }
      if (sql === 'SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id') {
        reads++
        return { rows: rows.map((row) => ({ ...row })) }
      }
      throw Error('Unreviewed query ' + sql)
    },
  }
  return {
    repoRoot,
    rows,
    client,
    reads: () => reads,
    dispose: () => fs.rmSync(repoRoot, { recursive: true, force: true }),
  }
}
test('transports exact source-verified ordered prefixes for both streams and no catalogue names', async () => {
  const f = fixture()
  try {
    const ctx = await readSourceVerifiedMigrationPhase(f.client, { repoRoot: f.repoRoot })
    assert.equal(ctx.ledger.rowCount, 2)
    assert.deepEqual(
      ctx.journals.map((j) => [j.stream, j.appliedPrefix.map((e) => e.tag)]),
      [
        ['platform', ['0000_first']],
        ['scoped', ['0000_scope']],
      ],
    )
    assert.equal(
      hasAppliedSourceMigration(ctx, {
        stream: 'platform',
        tag: '0000_first',
        sha256: sha('SELECT 1;'),
      }),
      true,
    )
    assert.equal(
      hasAppliedSourceMigration(ctx, {
        stream: 'platform',
        tag: '0001_next',
        sha256: sha('SELECT 2;'),
      }),
      false,
    )
    assert(Object.isFrozen(ctx.journals[0].appliedPrefix))
    assert(!JSON.stringify(ctx).includes('policies'))
  } finally {
    f.dispose()
  }
})
test('refuses fabricated or serialized witnesses and unknown or altered source references', async () => {
  const f = fixture()
  try {
    const ctx = await readSourceVerifiedMigrationPhase(f.client, { repoRoot: f.repoRoot })
    assert.throws(
      () => assertSourceVerifiedMigrationPhase(JSON.parse(JSON.stringify(ctx))),
      /LIVE_SOURCE_WITNESS_REQUIRED/,
    )
    assert.throws(
      () =>
        hasAppliedSourceMigration(ctx, {
          stream: 'platform',
          tag: '0001_next',
          sha256: 'f'.repeat(64),
        }),
      /UNKNOWN_SOURCE_REFERENCE/,
    )
    assert.throws(
      () =>
        hasAppliedSourceMigration(ctx, {
          stream: 'platform',
          tag: '0118_unregistered',
          sha256: 'f'.repeat(64),
        }),
      /UNKNOWN_SOURCE_REFERENCE/,
    )
  } finally {
    f.dispose()
  }
})
test('refuses missing predecessors, duplicate rows, unknown hashes and reordered history', async () => {
  for (const change of [
    (f) => {
      f.rows[0].hash = sha('SELECT 2;')
    },
    (f) => {
      f.rows.push({ ...f.rows[0], id: 3 })
    },
    (f) => {
      f.rows.push({ id: 3, hash: 'f'.repeat(64) })
    },
    (f) => {
      f.rows.splice(0, 1, { id: 1, hash: sha('SELECT 2;') }, { id: 3, hash: sha('SELECT 1;') })
    },
  ]) {
    const f = fixture()
    try {
      change(f)
      await assert.rejects(
        readSourceVerifiedMigrationPhase(f.client, { repoRoot: f.repoRoot }),
        /ledger integrity failure/,
      )
    } finally {
      f.dispose()
    }
  }
})
test('refuses a ledger changing during capture instead of using a stale phase', async () => {
  const f = fixture()
  try {
    const query = f.client.query
    f.client.query = async (sql) => {
      const result = await query(sql)
      if (
        f.reads() === 1 &&
        sql === 'SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id'
      )
        f.rows.push({ id: 3, hash: sha('SELECT 2;') })
      return result
    }
    await assert.rejects(
      readSourceVerifiedMigrationPhase(f.client, { repoRoot: f.repoRoot }),
      /LEDGER_CHANGED_DURING_CAPTURE/,
    )
  } finally {
    f.dispose()
  }
})
test('preserves existing sealed-attestation refusal', async () => {
  const f = fixture()
  try {
    const query = f.client.query
    f.client.query = async (sql) =>
      sql.includes("to_regclass('drizzle.bootstrap_attestations')")
        ? { rows: [{ regclass: 'drizzle.bootstrap_attestations' }] }
        : sql.includes("payload->'migrationLedger'")
          ? { rows: [{ id: 1, ledger: { malformed: true } }] }
          : query(sql)
    await assert.rejects(
      readSourceVerifiedMigrationPhase(f.client, { repoRoot: f.repoRoot }),
      /ledger integrity failure/,
    )
  } finally {
    f.dispose()
  }
})
test('refuses source journal bytes changing between read and publication', async () => {
  const f = fixture()
  try {
    const query = f.client.query
    f.client.query = async (sql) => {
      const result = await query(sql)
      if (f.reads() === 1)
        fs.writeFileSync(
          path.join(f.repoRoot, 'apps/union-eyes/db/migrations-platform/0001_next.sql'),
          'SELECT 22;',
        )
      return result
    }
    await assert.rejects(
      readSourceVerifiedMigrationPhase(f.client, { repoRoot: f.repoRoot }),
      /SOURCE_CHANGED_DURING_CAPTURE/,
    )
  } finally {
    f.dispose()
  }
})
