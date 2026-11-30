import { describe, expect, it, vi } from 'vitest'
import {
  measureRecovery,
  assertRestoreManifest,
  captureRestoreManifest,
  verifyRestore,
  restoreComparisonReport,
  restoreSnapshotImportSql,
} from '../restore-verification'
import { assertPermittedTarget } from '../../../scripts/dr/restore-verify'

describe('measureRecovery', () => {
  it('measures RTO from the incident when recorded, and RPO as the writes the restore did not bring back', () => {
    expect(
      measureRecovery({
        incidentAt: '2026-11-29T10:00:00Z',
        restoreStartedAt: '2026-11-29T10:05:00Z',
        restoreCompletedAt: '2026-11-29T10:35:00Z',
        lastSourceWriteAt: '2026-11-29T09:59:30Z',
        restoredLatestWriteAt: '2026-11-29T09:50:00Z',
      }),
    ).toEqual({ rtoSeconds: 2100, rpoSeconds: 570, notes: [] })
  })

  it('measures RTO from the restore start when no incident time is recorded, and RPO 0 when nothing was lost', () => {
    const m = measureRecovery({
      restoreStartedAt: '2026-11-29T10:00:00Z',
      restoreCompletedAt: '2026-11-29T10:01:00Z',
      lastSourceWriteAt: '2026-11-29T09:00:00Z',
      restoredLatestWriteAt: '2026-11-29T09:00:00Z',
    })
    expect(m.rtoSeconds).toBe(60)
    expect(m.rpoSeconds).toBe(0)
  })

  it('leaves a figure null, with the reason, rather than estimating it', () => {
    const m = measureRecovery({ restoreCompletedAt: '2026-11-29T10:01:00Z' })
    expect(m.rtoSeconds).toBeNull()
    expect(m.rpoSeconds).toBeNull()
    expect(m.notes).toHaveLength(2)
    expect(
      measureRecovery({
        incidentAt: '2026-11-29T11:00:00Z',
        restoreCompletedAt: '2026-11-29T10:00:00Z',
      }).rtoSeconds,
    ).toBeNull()
  })
})

describe('restore-verify target guard', () => {
  it('accepts a local database', () => {
    expect(() =>
      assertPermittedTarget('postgresql://u:p@127.0.0.1:55436/restored', {}),
    ).not.toThrow()
    expect(() => assertPermittedTarget('postgresql://u:p@localhost/restored', {})).not.toThrow()
  })

  it('refuses a managed cloud database unless a founder-authorized drill is named', () => {
    const remote = 'postgresql://u:p@example-restore.postgres.database.azure.com:5432/db'
    expect(() => assertPermittedTarget(remote, {})).toThrow(/founder-authorized drill/)
    expect(() =>
      assertPermittedTarget(remote, { UE_RESTORE_VERIFY_AUTHORIZED_DRILL: '  ' }),
    ).toThrow()
    expect(() =>
      assertPermittedTarget(remote, { UE_RESTORE_VERIFY_AUTHORIZED_DRILL: 'DRILL-2026-12-01' }),
    ).not.toThrow()
  })
})

const baselineManifest = () => ({
  version: 1 as const,
  schema: 'public',
  capturedAt: '2026-11-29T10:00:00.000Z',
  latestWriteAt: null,
  tables: [{ table: 'cases', rowCount: 1, checksum: 'a'.repeat(32) }],
})
function store(
  tables: string[] = ['cases'],
  figures: Record<string, { n: string; checksum: string }> = {
    cases: { n: '1', checksum: 'a'.repeat(32) },
  },
) {
  return {
    query: vi.fn(async (text: string) => {
      if (text.includes('information_schema.tables'))
        return { rows: tables.map((table_name) => ({ table_name })) }
      if (text.includes('information_schema.columns')) return { rows: [] }
      const table = /FROM "public"[.]"([^"]+)" t/.exec(text)?.[1]
      if (table) return { rows: figures[table] ? [figures[table]] : [] }
      throw new Error('Unexpected restore verification query')
    }),
  }
}
describe('strict restore manifest and exact schema reconciliation', () => {
  it('accepts a nonempty exact manifest only when every declared table and figure matches', async () => {
    expect((await verifyRestore(store() as never, baselineManifest())).allMatch).toBe(true)
    const emptyTable = {
      ...baselineManifest(),
      tables: [{ table: 'cases', rowCount: 0, checksum: 'b'.repeat(32) }],
    }
    expect(
      (
        await verifyRestore(
          store(['cases'], { cases: { n: '0', checksum: 'b'.repeat(32) } }) as never,
          emptyTable,
        )
      ).allMatch,
    ).toBe(true)
  })
  it('rejects empty, duplicate, malformed, unknown-key and unsupported schema manifests before any database query', async () => {
    for (const manifest of [
      {},
      { ...baselineManifest(), tables: [] },
      { ...baselineManifest(), version: 2 },
      { ...baselineManifest(), schema: 'public; DROP TABLE cases' },
      { ...baselineManifest(), capturedAt: 'not a date' },
      { ...baselineManifest(), latestWriteAt: 'tomorrow' },
      {
        ...baselineManifest(),
        tables: [baselineManifest().tables[0], baselineManifest().tables[0]],
      },
      { ...baselineManifest(), extra: true },
      ...[-1, 1.5, NaN, Infinity, '1'].map((rowCount) => ({
        ...baselineManifest(),
        tables: [{ ...baselineManifest().tables[0], rowCount }],
      })),
      { ...baselineManifest(), tables: [{ ...baselineManifest().tables[0], checksum: 'invalid' }] },
      {
        ...baselineManifest(),
        tables: [{ ...baselineManifest().tables[0], table: 'cases; SELECT 1' }],
      },
    ]) {
      const db = store()
      await expect(verifyRestore(db as never, manifest as never)).rejects.toThrow()
      expect(db.query).not.toHaveBeenCalled()
    }
  })
  it('does not turn extra/missing tables or mismatched contents into allMatch', async () => {
    expect(
      await verifyRestore(store(['cases', 'unaccounted']) as never, baselineManifest()),
    ).toMatchObject({ allMatch: false, unexpectedTables: ['unaccounted'] })
    expect(await verifyRestore(store([]) as never, baselineManifest())).toMatchObject({
      allMatch: false,
      tables: [{ verdict: 'MISSING_TABLE' }],
    })
    expect(
      (
        await verifyRestore(
          store(['cases'], { cases: { n: '2', checksum: 'a'.repeat(32) } }) as never,
          baselineManifest(),
        )
      ).allMatch,
    ).toBe(false)
    expect(
      (
        await verifyRestore(
          store(['cases'], { cases: { n: '1', checksum: 'b'.repeat(32) } }) as never,
          baselineManifest(),
        )
      ).allMatch,
    ).toBe(false)
  })
  it('rejects empty/ambiguous capture and unmeasured figures instead of fabricating a zero-row success', async () => {
    await expect(captureRestoreManifest(store([]) as never)).rejects.toThrow(/empty schema/)
    await expect(captureRestoreManifest(store() as never, { tables: [] })).rejects.toThrow(
      /nonempty/,
    )
    await expect(
      captureRestoreManifest(store() as never, { tables: ['cases', 'cases'] }),
    ).rejects.toThrow(/distinct/)
    await expect(captureRestoreManifest(store(['Quoted Table']) as never)).rejects.toThrow(
      /unsupported/,
    )
    await expect(verifyRestore(store(['cases'], {}) as never, baselineManifest())).rejects.toThrow(
      /measurement/,
    )
    expect(() => assertRestoreManifest(baselineManifest())).not.toThrow()
  })
})

it('keeps supplied timestamp arithmetic out of actual recovery measurements in the CLI report contract', async () => {
  const verification = await verifyRestore(store() as never, baselineManifest())
  expect(verification.schema).toBe('public')
  expect(
    restoreComparisonReport(verification, { rtoSeconds: 90, rpoSeconds: 20, notes: [] }),
  ).toMatchObject({
    evidenceClass: 'MANIFEST_COMPARISON',
    restoreExecuted: false,
    measurement: { rtoSeconds: null, rpoSeconds: null },
    suppliedTimestampCalculation: { rtoSeconds: 90, rpoSeconds: 20 },
  })
})

it('accepts server snapshot identifiers and refuses SQL syntax or malformed snapshot tokens', () => {
  expect(restoreSnapshotImportSql('00000003-0000001B-1')).toBe(
    "SET TRANSACTION SNAPSHOT '00000003-0000001B-1'",
  )
  for (const snapshot of ["';DROP SCHEMA public;--", '', 'a-b-1', '00000003-0000001B-0'])
    expect(() => restoreSnapshotImportSql(snapshot)).toThrow()
})
