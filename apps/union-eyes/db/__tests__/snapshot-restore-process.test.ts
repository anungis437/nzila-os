/** Restore process contract only: commands are mocked; this does not prove an actual data restore. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }))
vi.mock('node:child_process', () => ({ spawnSync: spawn }))
import {
  runRestore,
  redactRestoreDiagnostic,
  parseSnapshotRestoreReceipt,
  stageSnapshotArchive,
  snapshotArchiveExpectation,
  assertSnapshotArchive,
  verifyOwnedNativeRestoreTarget,
} from '../../../../tooling/scripts/restore-union-eyes-snapshot.mjs'
const conn = {
  host: '127.0.0.1',
  port: '5432',
  user: 'synthetic',
  password: 'synthetic-not-a-credential',
  database: 'ue_restore_process_contract',
}
const success = { status: 0, signal: null, stdout: '', stderr: '' }
beforeEach(() => {
  vi.stubEnv('UE_ENVIRONMENT', 'local')
  vi.stubEnv('UE_DISPOSABLE_DATABASE', '1')
  spawn.mockReset()
  spawn.mockReturnValueOnce({ ...success, stdout: 'public\n' }).mockReturnValueOnce(success)
})
afterEach(() => vi.unstubAllEnvs())
describe('existing snapshot restore process admission', () => {
  it.each([
    { status: 1, signal: null, stderr: 'fatal message without the historical prefix' },
    { status: null, signal: 'SIGTERM', stderr: '' },
    {
      status: 1,
      signal: null,
      stderr: 'pg_restore: error: unrecognized configuration parameter transaction_timeout',
    },
  ])('refuses every interrupted/nonzero custom restore %#', (failure) => {
    spawn.mockReset()
    spawn
      .mockReturnValueOnce({ ...success, stdout: '14; 2615 2200 SCHEMA - public owner\n' })
      .mockReturnValueOnce({ ...success, stdout: 'public\n' })
      .mockReturnValueOnce(success)
    spawn.mockReturnValueOnce({ ...success, ...failure })
    expect(() => runRestore('/synthetic/archive.dump', conn)).toThrow(/pg_restore failed/)
    expect(spawn.mock.calls.at(-1)?.[1]).toEqual(
      expect.arrayContaining(['--exit-on-error', '--single-transaction']),
    )
  })
  it('stops plain SQL on errors and refuses that process failure', () => {
    spawn.mockReturnValueOnce({ ...success, status: 3, stderr: 'SQL statement failed' })
    expect(() => runRestore('/synthetic/archive.sql', conn)).toThrow(/psql restore failed/)
    expect(spawn.mock.calls.at(-1)?.[1]).toEqual(
      expect.arrayContaining(['ON_ERROR_STOP=1', '--single-transaction']),
    )
  })
  it('redacts signed download/database locators rather than exposing secrets in diagnostics', () => {
    const secret = 'not-a-real-sas-value'
    const output = redactRestoreDiagnostic(
      `failed https://storage.example.test/archive?sig=${secret} postgresql://u:${secret}@localhost/db ?sig=${secret}`,
    )
    expect(output).not.toContain(secret)
    expect(output).not.toContain('https://')
    expect(output).not.toContain('postgresql://')
  })
  it('requires exactly one complete successful archive-byte receipt and never treats URI digest or measurement claims as recovery proof', () => {
    const value = {
      version: 2,
      archiveSha256: 'a'.repeat(64),
      archiveBytes: 5,
      format: 'custom',
      restoreProcessSucceeded: true,
      archiveExpectationMatched: true,
      restoreMode: 'managed-reconcile',
      dataReconciliation: 'UNEXECUTED',
      serviceRtoRpo: 'UNMEASURED',
    }
    const line = (x: unknown) => 'UE_SNAPSHOT_RESTORE_RECEIPT ' + JSON.stringify(x) + '\n'
    expect(parseSnapshotRestoreReceipt(line(value))).toEqual(value)
    for (const text of [
      '',
      line(value) + line(value),
      line({ ...value, archiveBytes: 0 }),
      line({ ...value, archiveSha256: 'uri' }),
      line({ ...value, restoreProcessSucceeded: false }),
      line({ ...value, serviceRtoRpo: 'PASSED' }),
      line({ ...value, extra: true }),
    ])
      expect(() => parseSnapshotRestoreReceipt(text)).toThrow()
  })
  it('hashes the exact private archive copy and preserves those bytes after the caller input changes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ue-archive-byte-contract-'))
    const file = join(dir, 'source.sql')
    const bytes = Buffer.from('SELECT 1;\n')
    writeFileSync(file, bytes)
    const staged = await stageSnapshotArchive(file)
    try {
      writeFileSync(file, 'SELECT 2;\n')
      expect(readFileSync(staged.archivePath)).toEqual(bytes)
      expect(staged.archiveSha256).toBe(createHash('sha256').update(bytes).digest('hex'))
      expect(staged.archiveBytes).toBe(bytes.length)
      if (process.platform !== 'win32')
        expect(statSync(staged.archivePath).mode & 0o777).toBe(0o600)
    } finally {
      staged.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
    expect(existsSync(staged.archivePath)).toBe(false)
  })
})

it('refuses an empty archive before any restore process runs', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ue-empty-archive-contract-'))
  const file = join(dir, 'empty.sql')
  writeFileSync(file, '')
  try {
    await expect(stageSnapshotArchive(file)).rejects.toThrow(/empty/)
    expect(spawn).not.toHaveBeenCalled()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('requires the trusted expected digest/size and rejects tampered bytes before any database command', () => {
  const env = { UE_DB_RESTORE_EXPECTED_SHA256: 'a'.repeat(64), UE_DB_RESTORE_EXPECTED_BYTES: '5' }
  const expected = snapshotArchiveExpectation(env)
  expect(() => snapshotArchiveExpectation({})).toThrow(/required/)
  expect(() =>
    assertSnapshotArchive({ archiveSha256: 'b'.repeat(64), archiveBytes: 5 }, expected),
  ).toThrow(/trusted/)
  expect(() =>
    assertSnapshotArchive({ archiveSha256: 'a'.repeat(64), archiveBytes: 6 }, expected),
  ).toThrow(/trusted/)
  expect(() =>
    assertSnapshotArchive({ archiveSha256: 'a'.repeat(64), archiveBytes: 5 }, expected),
  ).not.toThrow()
  expect(() =>
    runRestore('/synthetic/archive.dump', conn, { preserveAuthority: true, authorityProof: {} }),
  ).toThrow(/Verified owned/)
  expect(spawn).not.toHaveBeenCalled()
})

it('refuses an invalid custom archive before any target pre-clean query', () => {
  spawn.mockReset()
  spawn.mockReturnValueOnce({ ...success, status: 1, stderr: 'invalid archive' })
  expect(() => runRestore('/synthetic/invalid.dump', conn)).toThrow(/preflight/)
  expect(spawn).toHaveBeenCalledTimes(1)
})


it('refuses remote or fabricated authority-preserving target proofs before database contact', async () => {
  const env = { UE_DISPOSABLE_DATABASE: '1', UE_DB_RESTORE_EXPECTED_SHA256: 'a'.repeat(64), UE_DB_RESTORE_EXPECTED_BYTES: '5' }
  await expect(verifyOwnedNativeRestoreTarget({ ...conn, host: 'db.example.test', database: 'ue_native_fake' }, env, {})).rejects.toThrow(/owned local/)
  await expect(verifyOwnedNativeRestoreTarget({ ...conn, database: 'ue_native_fake' }, env, { archiveSha256: 'a'.repeat(64), archiveBytes: 5, archivePath: '/fabricated' })).rejects.toThrow(/server-owned staged/)
  expect(spawn).not.toHaveBeenCalled()
})


it('recreates public even when the archive TOC lists its initdb-owned schema entry', () => {
  spawn.mockReset()
  spawn.mockReturnValueOnce({ ...success, stdout: '14; 2615 2200 SCHEMA - public owner\n' })
    .mockReturnValueOnce({ ...success, stdout: 'public\n' }).mockReturnValueOnce(success).mockReturnValueOnce(success)
  runRestore('/synthetic/archive.dump', conn)
  const clean = spawn.mock.calls.find((call) => call[1].includes('-c') && call[1].some((arg: string) => arg.includes('DROP SCHEMA')))
  expect(clean?.[1].at(-1)).toContain('CREATE SCHEMA public;')
  expect(clean?.[1].at(-1)).toContain('REVOKE ALL ON SCHEMA public FROM PUBLIC;')
})
