/**
 * Restore verification on native PostgreSQL (OPS-04): a synthetic backup → restore → verify cycle on disposable databases.
 *
 * Two throwaway databases are created on the test server: a source with synthetic rows, and a restore of it (a byte-for-byte
 * copy made with CREATE DATABASE … TEMPLATE, standing in for the backup being restored). The manifest is captured from the
 * source at backup time; writes made after it are the data a real restore would lose. Proves:
 *   - a faithful restore verifies as MATCH for every table, and RPO is the gap between the source's last write and the
 *     restore's, RTO the recorded window;
 *   - a missing row, a changed value, a missing table and an extra table are each reported, never as a match;
 *   - the figures do not depend on row order.
 * Nothing here touches any database but the two it creates and drops. Running a real drill against a managed database is a
 * founder-authorized step and is not done by tests.
 *
 * Skipped unless UE_AUTHORITY_COMBINED_URL points at an ADMIN connection to a disposable database server.
 */
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { captureRestoreManifest, measureRecovery, verifyRestore, type RestoreManifest } from '@/lib/operations/restore-verification'

const URL_ = process.env.UE_AUTHORITY_COMBINED_URL

describe.skipIf(!URL_)('restore verification on disposable databases', () => {
  const tag = randomUUID().slice(0, 8)
  const SOURCE = `rv_src_${tag}`
  const RESTORED = `rv_dst_${tag}`
  const urlFor = (database: string) => {
    const url = new URL(URL_!)
    url.pathname = `/${database}`
    return url.toString()
  }
  let server: pg.Client
  let source: pg.Client
  let restored: pg.Client
  let manifest: RestoreManifest
  let backupTakenAt: string
  let lastSourceWriteAt: string

  beforeAll(async () => {
    server = new pg.Client({ connectionString: URL_ })
    await server.connect()
    await server.query(`CREATE DATABASE ${SOURCE}`)
    source = new pg.Client({ connectionString: urlFor(SOURCE) })
    await source.connect()
    await source.query(`
      CREATE TABLE cases (id uuid PRIMARY KEY, title text NOT NULL, status text NOT NULL, created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL);
      CREATE TABLE notes (id serial PRIMARY KEY, case_id uuid NOT NULL REFERENCES cases(id), body text NOT NULL, created_at timestamptz NOT NULL);
      CREATE TABLE reference_codes (code text PRIMARY KEY, label text NOT NULL);
    `)
    for (let i = 0; i < 25; i += 1) {
      const id = randomUUID()
      await source.query(`INSERT INTO cases VALUES ($1, $2, 'open', now() - make_interval(mins => $3), now() - make_interval(mins => $3))`, [id, `Synthetic case ${i}`, 60 - i])
      await source.query(`INSERT INTO notes (case_id, body, created_at) VALUES ($1, $2, now() - make_interval(mins => $3))`, [id, `Note for ${i}`, 60 - i])
    }
    await source.query(`INSERT INTO reference_codes VALUES ('A', 'Alpha'), ('B', 'Beta')`)

    // Backup time: the manifest is captured, then the backup (a template copy) is taken.
    manifest = await captureRestoreManifest(source)
    backupTakenAt = new Date().toISOString()
    await source.end()
    await server.query(`CREATE DATABASE ${RESTORED} TEMPLATE ${SOURCE}`)

    // After the backup the source keeps working: these writes are what a restore of that backup loses.
    source = new pg.Client({ connectionString: urlFor(SOURCE) })
    await source.connect()
    await source.query(`INSERT INTO cases VALUES ($1, 'Written after the backup', 'open', now() + interval '5 minutes', now() + interval '5 minutes')`, [randomUUID()])
    lastSourceWriteAt = (await source.query<{ at: Date }>(`SELECT max(updated_at) AS at FROM cases`)).rows[0].at.toISOString()

    restored = new pg.Client({ connectionString: urlFor(RESTORED) })
    await restored.connect()
  }, 120_000)

  afterAll(async () => {
    await restored?.end().catch(() => undefined)
    await source?.end().catch(() => undefined)
    if (server) {
      await server.query(`DROP DATABASE IF EXISTS ${RESTORED} WITH (FORCE)`)
      await server.query(`DROP DATABASE IF EXISTS ${SOURCE} WITH (FORCE)`)
      await server.end()
    }
  })

  it('captures every table with its row count and checksum, and the latest write it can see', () => {
    expect(manifest.tables.map((t) => [t.table, t.rowCount])).toEqual([['cases', 25], ['notes', 25], ['reference_codes', 2]])
    expect(manifest.tables.every((t) => /^[0-9a-f]{32}$/.test(t.checksum))).toBe(true)
    expect(manifest.latestWriteAt).not.toBeNull()
  })

  it('verifies a faithful restore as MATCH for every table, and measures RPO and RTO from the recorded times', async () => {
    const verification = await verifyRestore(restored, manifest)
    expect(verification.allMatch).toBe(true)
    expect(verification.tables.map((t) => t.verdict)).toEqual(['MATCH', 'MATCH', 'MATCH'])
    expect(verification.unexpectedTables).toEqual([])
    expect(verification.restoredLatestWriteAt).toBe(manifest.latestWriteAt)

    const completedAt = new Date(Date.parse(backupTakenAt) + 90_000).toISOString()
    const measurement = measureRecovery({ restoreStartedAt: backupTakenAt, restoreCompletedAt: completedAt, lastSourceWriteAt, restoredLatestWriteAt: verification.restoredLatestWriteAt })
    expect(measurement.rtoSeconds).toBe(90)
    // The write made after the backup is lost: RPO is at least the five minutes it was ahead.
    expect(measurement.rpoSeconds).toBeGreaterThanOrEqual(5 * 60)
  })

  it('does not depend on physical row order', async () => {
    await restored.query(`CLUSTER reference_codes USING reference_codes_pkey`)
    await restored.query(`UPDATE notes SET body = body`) // rewrites every row, changing their physical order
    expect((await verifyRestore(restored, manifest)).allMatch).toBe(true)
  })

  it('reports a missing row, a changed value, a missing table and an extra table, never as a match', async () => {
    await restored.query(`DELETE FROM notes WHERE id = (SELECT min(id) FROM notes)`)
    await restored.query(`UPDATE cases SET status = 'closed' WHERE id = (SELECT id FROM cases ORDER BY id LIMIT 1)`)
    await restored.query(`DROP TABLE reference_codes`)
    await restored.query(`CREATE TABLE stray (id int)`)

    const verification = await verifyRestore(restored, manifest)
    expect(verification.allMatch).toBe(false)
    expect(Object.fromEntries(verification.tables.map((t) => [t.table, t.verdict]))).toEqual({
      cases: 'CHECKSUM_MISMATCH',
      notes: 'COUNT_MISMATCH',
      reference_codes: 'MISSING_TABLE',
    })
    expect(verification.tables.find((t) => t.table === 'notes')?.actual?.rowCount).toBe(24)
    expect(verification.unexpectedTables).toEqual(['stray'])
  })
})
