/**
 * Restore verification (OPS-04): did a restore bring back the data that was backed up, and how long and how much did it cost?
 *
 *   1. At backup time, captureRestoreManifest() records, per table, the row count and an order-independent checksum of every
 *      row, and the latest write time it can see (the greatest created_at/updated_at of the tables that carry them).
 *   2. After a restore, verifyRestore() recomputes the same figures on the restored database and reports each table as
 *      MATCH, MISSING_TABLE, COUNT_MISMATCH or CHECKSUM_MISMATCH, plus tables present in the restore but not in the manifest.
 *   3. measureRecovery() derives RTO (restore completed − outage or restore start) and RPO (last write the source made before
 *      the incident − last write present in the restored database) from recorded timestamps. Nothing is estimated: a missing
 *      timestamp leaves the figure null.
 *
 * Read-only: it only runs SELECTs. It is meant for a disposable restore target. Pointing it at a managed cloud database is a
 * founder-authorized drill step and is refused by the CLI unless that authorization is stated (scripts/dr/restore-verify.ts).
 */

export interface Queryable {
  query<R extends Record<string, unknown> = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

export interface TableFigure {
  table: string;
  rowCount: number;
  /** md5 over the sorted md5 of every row's text form: independent of physical order, sensitive to any value change. */
  checksum: string;
}

export interface RestoreManifest {
  version: 1;
  capturedAt: string;
  schema: string;
  /** Greatest created_at/updated_at seen at capture, ISO; null when no table carries one. */
  latestWriteAt: string | null;
  tables: TableFigure[];
}

export type TableVerdict = 'MATCH' | 'MISSING_TABLE' | 'COUNT_MISMATCH' | 'CHECKSUM_MISMATCH';

export interface RestoreVerification {
  verifiedAt: string;
  allMatch: boolean;
  tables: Array<{ table: string; verdict: TableVerdict; expected: TableFigure; actual: Omit<TableFigure, 'table'> | null }>;
  /** Tables in the restored schema the manifest does not name. Reported, never treated as a match. */
  unexpectedTables: string[];
  restoredLatestWriteAt: string | null;
}

const IDENT = /^[a-z_][a-z0-9_]*$/;
const quoteIdent = (name: string) => {
  if (!IDENT.test(name)) throw new Error(`Refusing an unexpected identifier: ${name}`);
  return `"${name}"`;
};

async function listTables(db: Queryable, schema: string): Promise<string[]> {
  const { rows } = await db.query<{ table_name: string }>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = $1 AND table_type = 'BASE TABLE' ORDER BY table_name`,
    [schema],
  );
  return rows.map((r) => r.table_name).filter((t) => IDENT.test(t));
}

async function figure(db: Queryable, schema: string, table: string): Promise<Omit<TableFigure, 'table'>> {
  const { rows } = await db.query<{ n: string; checksum: string | null }>(
    `SELECT count(*)::text AS n, md5(coalesce(string_agg(h, '' ORDER BY h), '')) AS checksum
       FROM (SELECT md5(t::text) AS h FROM ${quoteIdent(schema)}.${quoteIdent(table)} t) rows`,
  );
  return { rowCount: Number(rows[0]?.n ?? 0), checksum: rows[0]?.checksum ?? '' };
}

async function latestWrite(db: Queryable, schema: string, tables: string[]): Promise<string | null> {
  const { rows } = await db.query<{ table_name: string; column_name: string }>(
    `SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = $1 AND column_name IN ('created_at', 'updated_at')
        AND data_type IN ('timestamp with time zone', 'timestamp without time zone')`,
    [schema],
  );
  let latest: Date | null = null;
  for (const { table_name, column_name } of rows) {
    if (!tables.includes(table_name) || !IDENT.test(column_name)) continue;
    const result = await db.query<{ at: Date | string | null }>(
      `SELECT max(${quoteIdent(column_name)}) AS at FROM ${quoteIdent(schema)}.${quoteIdent(table_name)}`,
    );
    const value = result.rows[0]?.at;
    if (value === null || value === undefined) continue;
    const at = value instanceof Date ? value : new Date(value);
    if (!Number.isNaN(at.getTime()) && (!latest || at > latest)) latest = at;
  }
  return latest ? latest.toISOString() : null;
}

/** Figures for every base table of the schema, or only the named ones. */
export async function captureRestoreManifest(db: Queryable, options: { schema?: string; tables?: string[]; now?: Date } = {}): Promise<RestoreManifest> {
  const schema = options.schema ?? 'public';
  const tables = options.tables ? [...options.tables].sort() : await listTables(db, schema);
  const figures: TableFigure[] = [];
  for (const table of tables) figures.push({ table, ...(await figure(db, schema, table)) });
  return {
    version: 1,
    capturedAt: (options.now ?? new Date()).toISOString(),
    schema,
    latestWriteAt: await latestWrite(db, schema, tables),
    tables: figures,
  };
}

export async function verifyRestore(db: Queryable, manifest: RestoreManifest, options: { now?: Date } = {}): Promise<RestoreVerification> {
  if (manifest.version !== 1) throw new Error(`Unsupported manifest version ${String(manifest.version)}`);
  const present = await listTables(db, manifest.schema);
  const results: RestoreVerification['tables'] = [];
  for (const expected of manifest.tables) {
    if (!present.includes(expected.table)) {
      results.push({ table: expected.table, verdict: 'MISSING_TABLE', expected, actual: null });
      continue;
    }
    const actual = await figure(db, manifest.schema, expected.table);
    const verdict: TableVerdict =
      actual.rowCount !== expected.rowCount ? 'COUNT_MISMATCH' : actual.checksum !== expected.checksum ? 'CHECKSUM_MISMATCH' : 'MATCH';
    results.push({ table: expected.table, verdict, expected, actual });
  }
  const named = new Set(manifest.tables.map((t) => t.table));
  const restoredTables = manifest.tables.map((t) => t.table).filter((t) => present.includes(t));
  return {
    verifiedAt: (options.now ?? new Date()).toISOString(),
    allMatch: results.every((r) => r.verdict === 'MATCH'),
    tables: results,
    unexpectedTables: present.filter((t) => !named.has(t)),
    restoredLatestWriteAt: await latestWrite(db, manifest.schema, restoredTables),
  };
}

export interface RecoveryTimestamps {
  /** When service was lost (or the drill's simulated incident); RTO is measured from here when given, else from restoreStartedAt. */
  incidentAt?: string | null;
  restoreStartedAt?: string | null;
  restoreCompletedAt?: string | null;
  /** The last write the source made before the incident, as recorded by the source (not the backup). */
  lastSourceWriteAt?: string | null;
  /** The last write present in the restored database (verifyRestore().restoredLatestWriteAt). */
  restoredLatestWriteAt?: string | null;
}

export interface RecoveryMeasurement {
  rtoSeconds: number | null;
  rpoSeconds: number | null;
  /** Why a figure is null, when it is. */
  notes: string[];
}

const seconds = (from: string, to: string) => (new Date(to).getTime() - new Date(from).getTime()) / 1000;
const valid = (value: string | null | undefined): value is string => !!value && !Number.isNaN(new Date(value).getTime());

export function measureRecovery(t: RecoveryTimestamps): RecoveryMeasurement {
  const notes: string[] = [];
  let rtoSeconds: number | null = null;
  const rtoFrom = valid(t.incidentAt) ? t.incidentAt : valid(t.restoreStartedAt) ? t.restoreStartedAt : null;
  if (rtoFrom && valid(t.restoreCompletedAt)) {
    rtoSeconds = seconds(rtoFrom, t.restoreCompletedAt);
    if (rtoSeconds < 0) {
      notes.push('RTO: the restore completed before the incident or start it is measured from; timestamps are inconsistent');
      rtoSeconds = null;
    }
  } else notes.push('RTO: needs restoreCompletedAt and either incidentAt or restoreStartedAt');

  let rpoSeconds: number | null = null;
  if (valid(t.lastSourceWriteAt) && valid(t.restoredLatestWriteAt)) {
    rpoSeconds = Math.max(0, seconds(t.restoredLatestWriteAt, t.lastSourceWriteAt));
  } else notes.push('RPO: needs lastSourceWriteAt and restoredLatestWriteAt');
  return { rtoSeconds, rpoSeconds, notes };
}
