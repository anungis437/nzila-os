/**
 * Restore verification CLI (OPS-04). Read-only.
 *
 *   capture  --url <postgres-url> --out <manifest.json> [--schema public] [--tables a,b]
 *   verify   --url <postgres-url> --manifest <manifest.json> --out <report.json>
 *            [--incident-at ISO] [--restore-started-at ISO] [--restore-completed-at ISO] [--last-source-write-at ISO]
 *
 * capture runs against the database being backed up, at backup time; verify runs against the restored copy and reports, per
 * table, MATCH / MISSING_TABLE / COUNT_MISMATCH / CHECKSUM_MISMATCH, and RTO/RPO from the timestamps the drill recorded.
 * It exits 1 when any table does not match.
 *
 * LOCAL BY DEFAULT. A URL whose host is not localhost/127.0.0.1/::1 is refused unless UE_RESTORE_VERIFY_AUTHORIZED_DRILL names
 * the founder-authorized drill it belongs to. Running a real restore drill against Azure, staging or production is a
 * founder-authorized step; this tool does not perform restores.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import { captureRestoreManifest, measureRecovery, verifyRestore, type RestoreManifest } from '../../lib/operations/restore-verification';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function assertPermittedTarget(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const host = new URL(url).hostname;
  if (LOCAL_HOSTS.has(host)) return;
  const drill = env.UE_RESTORE_VERIFY_AUTHORIZED_DRILL?.trim();
  if (!drill) {
    throw new Error(`Refusing ${host}: only a local disposable database is verified by default. A remote target is a founder-authorized drill; set UE_RESTORE_VERIFY_AUTHORIZED_DRILL to that drill's reference.`);
  }
}

function arg(name: string, args: string[]): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

async function main(args: string[]): Promise<number> {
  const [command] = args;
  const url = arg('url', args);
  const out = arg('out', args);
  if (!url || !out || (command !== 'capture' && command !== 'verify')) {
    console.error('usage: restore-verify.ts capture|verify --url <url> --out <file> [...]');
    return 2;
  }
  assertPermittedTarget(url);
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('SET default_transaction_read_only = on');
    if (command === 'capture') {
      const tables = arg('tables', args)?.split(',').filter(Boolean);
      const manifest = await captureRestoreManifest(client, { schema: arg('schema', args) ?? 'public', tables });
      writeFileSync(out, JSON.stringify(manifest, null, 2) + '\n');
      console.log(`captured ${manifest.tables.length} tables`);
      return 0;
    }
    const manifestPath = arg('manifest', args);
    if (!manifestPath) throw new Error('--manifest is required');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as RestoreManifest;
    const verification = await verifyRestore(client, manifest);
    const measurement = measureRecovery({
      incidentAt: arg('incident-at', args),
      restoreStartedAt: arg('restore-started-at', args),
      restoreCompletedAt: arg('restore-completed-at', args),
      lastSourceWriteAt: arg('last-source-write-at', args),
      restoredLatestWriteAt: verification.restoredLatestWriteAt,
    });
    writeFileSync(out, JSON.stringify({ verification, measurement }, null, 2) + '\n');
    const mismatched = verification.tables.filter((t) => t.verdict !== 'MATCH');
    console.log(`${verification.tables.length - mismatched.length}/${verification.tables.length} tables match; RTO ${measurement.rtoSeconds ?? 'unmeasured'} s; RPO ${measurement.rpoSeconds ?? 'unmeasured'} s`);
    return verification.allMatch ? 0 : 1;
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  });
}
