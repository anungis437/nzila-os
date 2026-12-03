/**
 * Restore verification CLI (OPS-04). Read-only.
 *
 *   capture  --url <postgres-url> --out <manifest.json> [--schema public] [--tables a,b] [--snapshot-id exported-id]
 *   verify   --url <postgres-url> --manifest <manifest.json> --out <report.json>
 *            [--incident-at ISO] [--restore-started-at ISO] [--restore-completed-at ISO] [--last-source-write-at ISO]
 *
 * capture runs against the database being backed up, at backup time; verify runs against the restored copy and reports, per
 * table, MATCH / MISSING_TABLE / COUNT_MISMATCH / CHECKSUM_MISMATCH. Supplied timestamp arithmetic is classified separately; this command does not execute or measure recovery.
 * It exits 1 when table contents or the exact schema table set do not match. A partial manifest cannot attest full recovery.
 *
 * LOCAL BY DEFAULT. A URL whose host is not localhost/127.0.0.1/::1 is refused unless UE_RESTORE_VERIFY_AUTHORIZED_DRILL names
 * the founder-authorized drill it belongs to. Running a real restore drill against Azure, staging or production is a
 * founder-authorized step; this tool does not perform restores.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import pg from 'pg'
import { createHash } from 'node:crypto'
import {
  captureRestoreManifest,
  measureRecovery,
  restoreComparisonReport,
  restoreSnapshotImportSql,
  verifyRestore,
  assertRestoreManifest,
  assertRestoreSchema,
  type RestoreManifest,
} from '../../lib/operations/restore-verification'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])

export function assertPermittedTarget(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const host = new URL(url).hostname
  if (LOCAL_HOSTS.has(host)) return
  const drill = env.UE_RESTORE_VERIFY_AUTHORIZED_DRILL?.trim()
  if (!drill) {
    throw new Error(
      `Refusing ${host}: only a local disposable database is verified by default. A remote target is a founder-authorized drill; set UE_RESTORE_VERIFY_AUTHORIZED_DRILL to that drill's reference.`,
    )
  }
}

function arg(name: string, args: string[]): string | undefined {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

async function main(args: string[]): Promise<number> {
  const [command] = args
  const url = arg('url', args)
  const out = arg('out', args)
  if (!url || !out || (command !== 'capture' && command !== 'verify')) {
    console.error('usage: restore-verify.ts capture|verify --url <url> --out <file> [...]')
    return 2
  }
  assertPermittedTarget(url)
  const schema = arg('schema', args) ?? 'public'
  assertRestoreSchema(schema)
  let manifest: RestoreManifest | undefined
  if (command === 'verify') {
    const manifestPath = arg('manifest', args)
    if (!manifestPath) throw new Error('--manifest is required')
    const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'))
    assertRestoreManifest(parsed)
    if (arg('schema', args) !== undefined && schema !== parsed.schema)
      throw new Error('Requested schema does not match the restore manifest')
    manifest = parsed
  }
  const snapshotId = arg('snapshot-id', args)
  if (snapshotId && command !== 'capture')
    throw new Error('--snapshot-id is supported only for capture')
  const importSnapshot = snapshotId ? restoreSnapshotImportSql(snapshotId) : null
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    if (importSnapshot) await client.query(importSnapshot)
    await client.query("SET LOCAL timezone='UTC'")
    if (command === 'capture') {
      const tables = arg('tables', args)?.split(',').filter(Boolean)
      const manifest = await captureRestoreManifest(client, { schema, tables })
      const bytes = JSON.stringify(manifest, null, 2) + '\n'
      writeFileSync(out, bytes, { mode: 0o600 })
      console.log(`captured ${manifest.tables.length} tables`)
      console.log(
        'UE_RESTORE_MANIFEST_RECEIPT ' +
          JSON.stringify({
            version: 1,
            schema,
            snapshotId: snapshotId ?? null,
            sharedBackupSnapshot: !!snapshotId,
            manifestSha256: createHash('sha256').update(bytes).digest('hex'),
            tables: manifest.tables.length,
          }),
      )
      return 0
    }
    if (!manifest) throw new Error('Validated restore manifest required')
    const verification = await verifyRestore(client, manifest)
    const measurement = measureRecovery({
      incidentAt: arg('incident-at', args),
      restoreStartedAt: arg('restore-started-at', args),
      restoreCompletedAt: arg('restore-completed-at', args),
      lastSourceWriteAt: arg('last-source-write-at', args),
      restoredLatestWriteAt: verification.restoredLatestWriteAt,
    })
    writeFileSync(
      out,
      JSON.stringify(restoreComparisonReport(verification, measurement), null, 2) + '\n',
    )
    const mismatched = verification.tables.filter((t) => t.verdict !== 'MATCH')
    console.log(
      `${verification.tables.length - mismatched.length}/${verification.tables.length} tables match; service RTO/RPO unmeasured; supplied timestamp arithmetic is reported separately`,
    )
    return verification.allMatch ? 0 : 1
  } finally {
    try {
      await client.query('ROLLBACK')
    } finally {
      await client.end()
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exit(2)
    },
  )
}
