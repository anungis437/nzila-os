#!/usr/bin/env node
/**
 * Union Eyes — Canonical snapshot restore (interface).
 *
 * This script is the only legitimate interface between
 * `run-union-eyes-drizzle-bootstrap.mjs` and the canonical operational
 * snapshot of the Django-owned schema.
 *
 * Per docs/architecture/orm-governance/environment-bootstrap-strategy.md
 * and docs/architecture/orm-governance/fresh-database-bootstrap-reference-implementation.md,
 * demo/pilot environments must be bootstrapped from a canonical snapshot
 * — never from frozen Drizzle lineage replay.
 *
 * INPUTS (env)
 *   DATABASE_URL              Target Postgres. Required.
 *   UE_DB_RESTORE_EXPECTED_SHA256  Trusted archive SHA-256. Required before pre-clean.
 *   UE_DB_RESTORE_EXPECTED_BYTES   Trusted archive byte size. Required before pre-clean.
 *   UE_DB_RESTORE_PRESERVE_AUTHORITY=1  Only for verified owned local native-clone qualification.
 *   UE_DB_RESTORE_SNAPSHOT_URL  Source snapshot URI. Required.
 *                              Supported schemes today:
 *                                - https://...   (signed pg_dump archive)
 *                                - azure://<account>/<container>/<blob>
 *                                - file:///abs/path/to/dump.sql
 *
 * BEHAVIOR
 *   - Validates URL scheme is recognized.
 *   - Validates the target DB is NOT a production target (production
 *     restores follow a different governance path; see
 *     deployment-legitimacy-reconciliation.md).
 *   - Delegates the actual restore to the appropriate tool (pg_restore,
 *     psql, az storage) based on URL scheme.
 *
 * Restore implementations supported:
 *   file://    — pg_restore / psql against a local dump file.
 *   https://   — download the signed dump URL to a temp file, then restore.
 *   azure://   — az storage blob download to a temp file, then restore.
 *               Requires `az` CLI authenticated (login or managed identity).
 *               Optional: set AZURE_STORAGE_SAS_TOKEN for SAS auth.
 *
 * For custom-format (pg_dump -Fc) dumps, pg_restore is used; for plain .sql
 * files, psql stops on the first SQL error. Any interrupted/nonzero restore is a
 * failure; archive/client compatibility errors must not become restore evidence.
 *
 * Override binary paths via PG_RESTORE_PATH and PSQL_PATH env vars.
 */

import { URL, fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createWriteStream, createReadStream, mkdtempSync, chmodSync, rmSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';

const SERVING_DATABASES = new Set([
  'postgres',
  'template0',
  'template1',
  'template2',
  'union_eyes',
  'union_eyes_lineage',
  'union_eyes_restore',
  'nzila',
  'production',
  'staging',
  'ue_v2_staging',
  'ue_v2_production',
]);

/**
 * Destructive pre-clean is only legal for a disposable database.
 * QA_TEST_ENV alone is not enough when the database name is a serving name.
 */
export function assertDisposableRestoreTarget(database, env = process.env) {
  const mode = String(env.UE_ENVIRONMENT || env.NZILA_MODE || '').toLowerCase();
  if (mode === 'production' || mode === 'prod' || mode === 'staging') {
    throw new Error(
      `Refusing snapshot pre-clean for environment ${mode}. This path is not a production restore.`,
    );
  }
  if (!database || SERVING_DATABASES.has(String(database).toLowerCase())) {
    throw new Error(`Refusing snapshot pre-clean of database ${database || '(none)'}.`);
  }
  const disposableName = /^(ci_|ue_|test_|tmp_)/.test(database);
  const explicit = env.UE_DISPOSABLE_DATABASE === '1';
  const qa = env.QA_TEST_ENV === 'true';
  if (!disposableName || (!explicit && !qa)) {
    throw new Error(
      `Refusing snapshot pre-clean of ${database}. Set QA_TEST_ENV=true or UE_DISPOSABLE_DATABASE=1 and use a ci_, ue_, test_, or tmp_ database name.`,
    );
  }
}

export function redactRestoreDiagnostic(value) {
  return String(value).replace(/(?:https?|azure|file|postgres(?:ql)?):\/\/[^\s<>]+/gi, '[redacted-uri]')
    .replace(/([?&](?:sig|token|access_token|password)=)[^&\s]+/gi, '$1[redacted]');
}

function fail(msg) {
  throw new Error(redactRestoreDiagnostic(msg));
}

function info(msg) {
  process.stdout.write(`[restore] ${redactRestoreDiagnostic(msg)}\n`);
}

let databaseUrl = process.env.DATABASE_URL;
let snapshotUrl = process.env.UE_DB_RESTORE_SNAPSHOT_URL;
let parsed;
let targetEnv = '';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Parse DATABASE_URL into pg connection parameters. */
function parseDatabaseUrl(raw) {
  const u = new URL(raw);
  return {
    host: u.hostname,
    port: u.port || '5432',
    // URL.password keeps percent-encoding (e.g. %25→%, %21→!); decodeURIComponent
    // yields the raw password string suitable for the PGPASSWORD env var.
    user: decodeURIComponent(u.username),
    password: decodeURIComponent(u.password),
    database: u.pathname.replace(/^\//, ''),
  };
}

/** Detect whether a dump file is pg_dump custom/directory format vs plain SQL. */
function isCustomFormatDump(filePath) {
  return !/\.sql$/i.test(filePath);
}

/** Return the path to pg_restore, checking common Windows install locations. */
function findPgRestore() {
  if (process.env.PG_RESTORE_PATH) return process.env.PG_RESTORE_PATH;
  const win17 = 'C:\\Program Files\\PostgreSQL\\17\\bin\\pg_restore.exe';
  const win16 = 'C:\\Program Files\\PostgreSQL\\16\\bin\\pg_restore.exe';
  if (process.platform === 'win32') {
    if (existsSync(win17)) return win17;
    if (existsSync(win16)) return win16;
  }
  return 'pg_restore';
}

/** Return the path to psql. */
function findPsql() {
  if (process.env.PSQL_PATH) return process.env.PSQL_PATH;
  const win17 = 'C:\\Program Files\\PostgreSQL\\17\\bin\\psql.exe';
  const win16 = 'C:\\Program Files\\PostgreSQL\\16\\bin\\psql.exe';
  if (process.platform === 'win32') {
    if (existsSync(win17)) return win17;
    if (existsSync(win16)) return win16;
  }
  return 'psql';
}

/**
 * Drop all user-defined schemas (CASCADE) and recreate an empty public schema.
 * This ensures pg_restore starts against a perfectly clean slate, avoiding any
 * "already exists" or "objects depend on it" errors on re-runs.
 */
function preCleanTarget(connInfo, pgEnv) {
  try {
    assertDisposableRestoreTarget(connInfo.database, process.env);
  } catch (error) {
    fail(error.message);
  }
  const psql = findPsql();
  info('Pre-cleaning target DB schemas...');

  // Fetch the list of user schemas from the target DB.
  const listResult = spawnSync(
    psql,
    [
      '-h', connInfo.host, '-U', connInfo.user, '-d', connInfo.database, '-p', connInfo.port,
      '-t', '-A', '-c',
      "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','pg_catalog') AND schema_name NOT LIKE 'pg_%'",
    ],
    { env: pgEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  if (listResult.error) fail(`Could not list schemas: ${listResult.error.message}`);
  if (listResult.status !== 0) fail(`Schema list query failed:\n${listResult.stderr?.toString().slice(0, 300)}`);

  const schemas = listResult.stdout
    .toString()
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);

  info(`Dropping ${schemas.length} schema(s): ${schemas.join(', ')}`);

  // Recreate public without granting it to PostgreSQL PUBLIC.
  // pg_restore --no-acl intentionally does not restore object privileges.
  // Scoped security effects are reconciled by migration 0017, not by this GRANT.
  const dropStmts = schemas.map((s) => `DROP SCHEMA IF EXISTS "${s.replaceAll('"', '""')}" CASCADE;`).join(' ');
  const sql = [
    dropStmts,
    'CREATE SCHEMA public;', 'REVOKE ALL ON SCHEMA public FROM PUBLIC;',
    `DO $restore$ BEGIN
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'union_eyes_runtime') THEN
         EXECUTE format('REVOKE ALL ON DATABASE %I FROM union_eyes_runtime', current_database());
       END IF;
       IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'union_eyes_system') THEN
         EXECUTE format('REVOKE ALL ON DATABASE %I FROM union_eyes_system', current_database());
       END IF;
     END $restore$;`,
  ].join(' ');

  const dropResult = spawnSync(psql, [
    '-h', connInfo.host, '-U', connInfo.user, '-d', connInfo.database, '-p', connInfo.port,
    '-c', sql,
  ], { env: pgEnv, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 10 * 1024 * 1024 });
  if (dropResult.error) fail(`Pre-clean failed: ${dropResult.error.message}`);
  if (dropResult.status !== 0) fail(`Pre-clean failed (status ${dropResult.status ?? 'none'}); raw DDL diagnostics are withheld`);

    info('Pre-clean complete.');
}

/**
 * Run pg_restore (custom format) or psql (plain SQL) against the target DB.
 * Pre-cleans all user schemas before restoring so the operation is idempotent.
 * Stop on SQL errors and require the real process to complete successfully.
 * A nonzero/signal outcome is never a successful restore, regardless of stderr wording.
 */
const ownedNativeRestoreProofs = new WeakMap();
const ownedStagedArchives = new WeakSet();

/** Existing native-clone ownership contract: actual owner, four restricted logins, exact edges and successful credentials. */
export async function verifyOwnedNativeRestoreTarget(connInfo, env = process.env, archive) {
  if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(connInfo.host) || !/^ue_native_[a-z0-9_]{1,54}$/.test(connInfo.database)
    || env.UE_DISPOSABLE_DATABASE !== '1') throw new Error('Authority preservation requires an owned local native clone');
  if (!archive || !ownedStagedArchives.has(archive)) throw new Error('A server-owned staged archive is required');
  assertSnapshotArchive(archive, snapshotArchiveExpectation(env));
  const parents = { runtime: 'union_eyes_runtime', system: 'union_eyes_system', auth: 'nzila_auth_gateway', authsystem: 'nzila_auth_system_gateway' };
  const keys = { runtime: 'UE_NATIVE_RUNTIME_URL', system: 'UE_NATIVE_SYSTEM_URL', auth: 'AUTH_DATABASE_URL', authsystem: 'AUTH_SYSTEM_DATABASE_URL' };
  const urls = Object.entries(keys).map(([kind, key]) => {
    const url = new URL(env[key] ?? '');
    if (!['postgres:', 'postgresql:'].includes(url.protocol) || url.hostname !== connInfo.host || (url.port || '5432') !== String(connInfo.port)
      || decodeURIComponent(url.pathname.slice(1)) !== connInfo.database || decodeURIComponent(url.username) !== connInfo.database + '_' + kind
      || !url.password || url.search || url.hash) throw new Error('Exact installed native clone credentials required');
    return { kind, url, username: decodeURIComponent(url.username), parent: parents[kind] };
  });
  const { default: pg } = await import('pg');
  const owner = new pg.Client({ host: connInfo.host, port: Number(connInfo.port), user: connInfo.user, password: connInfo.password, database: connInfo.database, ssl: false, options: '-c search_path=pg_catalog' });
  const opened = [];
  try {
    await owner.connect();
    const database = (await owner.query(`SELECT current_database() AS database,current_user AS actor,pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname=current_database()`)).rows[0];
    if (!database || database.database !== connInfo.database || database.actor !== connInfo.user || database.owner !== connInfo.user) throw new Error('Native database owner differs');
    const relationCount = (await owner.query("SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND c.relkind IN('r','p','v','m','S')")).rows[0]?.n;
    if (relationCount !== 0) throw new Error('Authority-preserving restore requires an empty owned target');
    const names = urls.map(item => item.username);
    const roles = (await owner.query(`SELECT rolname FROM pg_roles WHERE rolname=ANY($1::text[]) AND rolcanlogin AND NOT(rolinherit OR rolsuper OR rolbypassrls OR rolcreatedb OR rolcreaterole OR rolreplication)`, [names])).rows;
    const edges = (await owner.query(`SELECT child.rolname AS child,parent.rolname AS parent,m.admin_option AS admin,
      COALESCE((to_jsonb(m)->>'inherit_option')::boolean,child.rolinherit) AS inherit,COALESCE((to_jsonb(m)->>'set_option')::boolean,true) AS set
      FROM pg_auth_members m JOIN pg_roles child ON child.oid=m.member JOIN pg_roles parent ON parent.oid=m.roleid WHERE child.rolname=ANY($1::text[]) OR parent.rolname=ANY($1::text[])`, [names])).rows;
    const grants = (await owner.query(`SELECT r.rolname FROM pg_database d CROSS JOIN LATERAL aclexplode(COALESCE(d.datacl,acldefault('d',d.datdba))) a
      JOIN pg_roles r ON r.oid=a.grantee WHERE d.datname=current_database() AND r.rolname=ANY($1::text[]) AND a.privilege_type='CONNECT' AND NOT a.is_grantable`, [names])).rows;
    if (roles.length !== 4 || edges.length !== 4 || grants.length !== 4 || urls.some(item => !roles.some(row => row.rolname===item.username)
      || !grants.some(row => row.rolname===item.username) || !edges.some(row => row.child===item.username && row.parent===item.parent && row.admin===false && row.inherit===false && row.set===true))) throw new Error('Native clone ownership catalog differs');
    for (const item of urls) {
      const client = new pg.Client({ connectionString: item.url.toString(), ssl: false, options: '-c search_path=pg_catalog' });opened.push(client);await client.connect();
      const identity = (await client.query('SELECT current_database() AS database,session_user AS login')).rows[0];
      if (identity.database !== connInfo.database || identity.login !== item.username) throw new Error('Native clone credential identity differs');
    }
    const proof = Object.freeze({});
    ownedNativeRestoreProofs.set(proof, JSON.stringify([connInfo.host,String(connInfo.port),connInfo.user,connInfo.database,archive.archivePath]));
    return proof;
  } catch { throw new Error('Owned native restore target verification failed'); }
  finally { await Promise.allSettled([...opened.map(client => client.end()),owner.end()]); }
}

export function snapshotArchiveExpectation(env = process.env) {
  const sha256 = env.UE_DB_RESTORE_EXPECTED_SHA256 ?? '';
  const value = env.UE_DB_RESTORE_EXPECTED_BYTES ?? '';
  const bytes = Number(value);
  if (!/^[a-f0-9]{64}$/.test(sha256) || !/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(bytes) || bytes>MAX_ARCHIVE_BYTES)
    throw new Error('Trusted expected snapshot archive SHA256 and byte size are required');
  return { sha256, bytes };
}
export function assertSnapshotArchive(staged, expected) {
  if (staged.archiveSha256 !== expected.sha256 || staged.archiveBytes !== expected.bytes) throw new Error('Snapshot archive bytes do not match the trusted expectation');
}

/** @param {{ preserveAuthority?: boolean, authorityProof?: object }} options */
export function runRestore(dumpFilePath, connInfo, options = {}) {
  if (options.preserveAuthority && ownedNativeRestoreProofs.get(options.authorityProof) !== JSON.stringify([connInfo.host,String(connInfo.port),connInfo.user,connInfo.database,dumpFilePath]))
    throw new Error('Verified owned native restore authority is required');
  const pgEnv = {
    ...process.env,
    PGPASSWORD: connInfo.password,
    PGSSLMODE: options.preserveAuthority ? 'disable' : process.env.PGSSLMODE || 'require',
    ...(options.preserveAuthority ? { PGHOSTADDR: connInfo.host==='localhost' ? '127.0.0.1' : connInfo.host.replace(/^\[|\]$/g,''), PGSERVICE:'', PGSERVICEFILE:'', PGOPTIONS:'-c search_path=pg_catalog' } : {}),
  };

  const custom = isCustomFormatDump(dumpFilePath);
  if (custom) {
    const checked = spawnSync(findPgRestore(), ['--list', dumpFilePath], { env: pgEnv, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (checked.error || checked.signal || checked.status !== 0) fail('Snapshot archive preflight failed; no target schemas were changed');
  }
  // A pg_dump public-schema TOC entry does not imply CREATE SCHEMA: PostgreSQL
  // deliberately relies on the initdb public schema. Preserve that prerequisite.
  preCleanTarget(connInfo, pgEnv);

  if (custom) {
    const bin = findPgRestore();
    info('Running pg_restore (custom format) on the owned staged archive');
    const result = spawnSync(
      bin,
      [
        ...(options.preserveAuthority ? [] : ['--no-owner', '--no-acl']), '--exit-on-error', '--single-transaction',
        '-h', connInfo.host, '-U', connInfo.user, '-d', connInfo.database, '-p', connInfo.port,
        dumpFilePath,
      ],
      { env: pgEnv, stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 50 * 1024 * 1024 },
    );

    if (result.error) fail(`pg_restore failed to start: ${result.error.message}`);

    const stderr = result.stderr?.toString() ?? '';
    if (result.signal || result.status !== 0) {
      fail(`pg_restore failed (status ${result.status ?? 'none'}, signal ${result.signal ?? 'none'}); raw restore diagnostics are withheld`);
    }
    if (stderr.trim()) info('pg_restore emitted diagnostics; raw archive/data output is withheld');
  } else {
    const bin = findPsql();
    info('Running psql (plain SQL format) on the owned staged archive');
    const result = spawnSync(
      bin,
      ['-v', 'ON_ERROR_STOP=1', '--single-transaction', '-h', connInfo.host, '-U', connInfo.user, '-d', connInfo.database, '-p', connInfo.port, '-f', dumpFilePath],
      { env: pgEnv, stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 50 * 1024 * 1024 },
    );
    if (result.error) fail(`psql failed to start: ${result.error.message}`);
    if (result.signal || result.status !== 0) {
      fail(`psql restore failed (status ${result.status ?? 'none'}, signal ${result.signal ?? 'none'}); raw SQL diagnostics are withheld`);
    }
  }

  info('Restore complete.');
}

const MAX_ARCHIVE_BYTES = 8 * 1024 * 1024 * 1024;
function privateArchivePath(format = 'dump') {
  const folder = mkdtempSync(join(tmpdir(), 'ue-snapshot-owned-'));
  chmodSync(folder, 0o700);
  return join(folder, 'archive.' + format);
}

/** Copy client-writable input to this process's private bytes before hashing/restoring it. */
export async function stageSnapshotArchive(sourcePath) {
  const archivePath = privateArchivePath(isCustomFormatDump(sourcePath) ? 'dump' : 'sql');
  let bytes = 0;
  const digest = createHash('sha256');
  const meter = new Transform({ transform(chunk, _encoding, next) {
    bytes += chunk.length;
    if (bytes > MAX_ARCHIVE_BYTES) return next(new Error('Snapshot archive exceeds the supported byte limit'));
    digest.update(chunk); next(null, chunk);
  } });
  try {
    await pipeline(createReadStream(sourcePath), meter, createWriteStream(archivePath, { flags: 'wx', mode: 0o600 }));
    if (!bytes) throw new Error('Snapshot archive is empty');
    const staged = Object.freeze({ archivePath, archiveSha256: digest.digest('hex'), archiveBytes: bytes,
      format: isCustomFormatDump(archivePath) ? 'custom' : 'sql',
      dispose: () => rmSync(dirname(archivePath), { recursive: true, force: true }) });
    ownedStagedArchives.add(staged);
    return staged;
  } catch (error) { rmSync(dirname(archivePath), { recursive: true, force: true }); throw error; }
}

/** Existing download interface, with one bounded redirect and no signed locator in diagnostics. */
async function downloadHttp(url) {
  const tmpFile = privateArchivePath();
  try {
    let current = url;
    for (let redirects = 0; redirects <= 1; redirects++) {
      if (!['https:', 'http:'].includes(current.protocol)) throw new Error('Snapshot redirect protocol refused');
      const response = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(300_000) });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get('location');
        await response.body?.cancel();
        if (!location || redirects === 1) throw new Error('Snapshot redirect limit exceeded');
        current = new URL(location, current); continue;
      }
      if (!response.ok || !response.body) throw new Error(`Snapshot download failed (HTTP ${response.status})`);
      let bytes = 0;
      const meter = new Transform({ transform(chunk, _encoding, next) {
        bytes += chunk.length;
        next(bytes > MAX_ARCHIVE_BYTES ? new Error('Snapshot download exceeds the supported byte limit') : null, chunk);
      } });
      await pipeline(Readable.fromWeb(response.body), meter, createWriteStream(tmpFile, { flags: 'wx', mode: 0o600 }));
      return tmpFile;
    }
    throw new Error('Snapshot redirect limit exceeded');
  } catch (error) { rmSync(dirname(tmpFile), { recursive: true, force: true }); throw error; }
}

/**
 * Download an azure://<account>/<container>/<blob> URL via `az storage blob download`.
 * Requires `az` CLI to be available and authenticated (AZURE_STORAGE_ACCOUNT /
 * AZURE_STORAGE_SAS_TOKEN, or `az login` / managed identity).
 */
async function downloadAzureBlob(url) {
  const account = url.hostname;
  const parts = url.pathname.replace(/^\//, '').split('/');
  const container = parts[0];
  const blobName = parts.slice(1).join('/');

  if (!account || !container || !blobName) {
    fail('Invalid azure:// URL — expected azure://<account>/<container>/<blob-name>');
  }

  const tmpFile = privateArchivePath();
  info(`Downloading Azure Blob: ${account}/${container}/${blobName}...`);

  const azArgs = [
    'storage', 'blob', 'download',
    '--account-name', account,
    '--container-name', container,
    '--name', blobName,
    '--file', tmpFile,
    '--overwrite',
  ];

  // Prefer explicit SAS token if provided; fall back to `az login` identity.
  if (process.env.AZURE_STORAGE_SAS_TOKEN) {
    azArgs.push('--sas-token', process.env.AZURE_STORAGE_SAS_TOKEN);
  } else {
    azArgs.push('--auth-mode', 'login');
  }

  const result = spawnSync('az', azArgs, { stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000, maxBuffer: 1024 * 1024 });
  if (result.error || result.signal || result.status !== 0) {
    rmSync(dirname(tmpFile), { recursive: true, force: true });
    fail(`Azure snapshot download failed (status ${result.status ?? 'none'}, signal ${result.signal ?? 'none'})`);
  }

  info('Blob download complete.');
  return tmpFile;
}

/** Receipt attests only the bytes handed to a successful restore process, not application recovery. */
export function parseSnapshotRestoreReceipt(stdout) {
  const prefix = 'UE_SNAPSHOT_RESTORE_RECEIPT ';
  const lines = String(stdout).split(/\r?\n/).filter(line => line.startsWith(prefix));
  if (lines.length !== 1) throw new Error('Exactly one snapshot archive-byte receipt is required');
  let receipt;
  try { receipt = JSON.parse(lines[0].slice(prefix.length)); } catch { throw new Error('Invalid snapshot archive-byte receipt JSON'); }
  const keys = ['version', 'archiveSha256', 'archiveBytes', 'format', 'restoreProcessSucceeded', 'archiveExpectationMatched', 'restoreMode', 'dataReconciliation', 'serviceRtoRpo'];
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || Object.keys(receipt).length !== keys.length
    || !keys.every(key => Object.prototype.hasOwnProperty.call(receipt, key)) || receipt.version !== 2
    || !/^[a-f0-9]{64}$/.test(receipt.archiveSha256 ?? '') || !Number.isSafeInteger(receipt.archiveBytes)
    || receipt.archiveBytes <= 0 || receipt.archiveBytes > MAX_ARCHIVE_BYTES || !['custom', 'sql'].includes(receipt.format)
    || receipt.restoreProcessSucceeded !== true || receipt.archiveExpectationMatched !== true || !['owned-local-preserve-owner-acl', 'managed-reconcile'].includes(receipt.restoreMode) || receipt.dataReconciliation !== 'UNEXECUTED' || receipt.serviceRtoRpo !== 'UNMEASURED')
    throw new Error('Invalid snapshot archive-byte receipt');
  return receipt;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  databaseUrl = process.env.DATABASE_URL;
  snapshotUrl = process.env.UE_DB_RESTORE_SNAPSHOT_URL;
  if (!databaseUrl) fail('DATABASE_URL is required.');
  if (!snapshotUrl) fail('UE_DB_RESTORE_SNAPSHOT_URL is required.');
  targetEnv = (process.env.UE_ENVIRONMENT || process.env.NZILA_MODE || '').toLowerCase();
  try {
    parsed = new URL(snapshotUrl);
  } catch {
    fail('UE_DB_RESTORE_SNAPSHOT_URL is not a valid URL');
  }
  const supported = ['https:', 'http:', 'azure:', 'file:'];
  if (!supported.includes(parsed.protocol)) {
    fail(`Unsupported snapshot URL scheme: ${parsed.protocol}`);
  }
  info(`Snapshot source scheme: ${parsed.protocol}`);
  info(`Target environment: ${targetEnv || '(unspecified)'}`);

  const connInfo = parseDatabaseUrl(databaseUrl);
  const expected = snapshotArchiveExpectation();
  const preserveAuthority = process.env.UE_DB_RESTORE_PRESERVE_AUTHORITY === '1';
  let tmpFile = null;
  let staged;
  try {
    let sourcePath;
    if (parsed.protocol === 'file:') {
      sourcePath = fileURLToPath(snapshotUrl);
      if (!existsSync(sourcePath)) fail('Snapshot file not found');
    } else if (parsed.protocol === 'https:' || parsed.protocol === 'http:') sourcePath = tmpFile = await downloadHttp(parsed);
    else sourcePath = tmpFile = await downloadAzureBlob(parsed);
    staged = await stageSnapshotArchive(sourcePath);
    assertSnapshotArchive(staged, expected);
    const authorityProof = preserveAuthority ? await verifyOwnedNativeRestoreTarget(connInfo, process.env, staged) : undefined;
    runRestore(staged.archivePath, connInfo, { preserveAuthority, authorityProof });
    process.stdout.write('UE_SNAPSHOT_RESTORE_RECEIPT ' + JSON.stringify({ version: 2, archiveSha256: staged.archiveSha256,
      archiveBytes: staged.archiveBytes, format: staged.format, restoreProcessSucceeded: true, archiveExpectationMatched: true, restoreMode: preserveAuthority ? 'owned-local-preserve-owner-acl' : 'managed-reconcile',
      dataReconciliation: 'UNEXECUTED', serviceRtoRpo: 'UNMEASURED' }) + '\n');
  } finally {
    staged?.dispose();
    if (tmpFile) rmSync(dirname(tmpFile), { recursive: true, force: true });
  }
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((err) => { process.stderr.write(`[restore] ${redactRestoreDiagnostic(err.message)}\n`); process.exitCode = 1; });
}
