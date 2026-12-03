/** Recovery source preflight or an explicitly requested migration rehearsal.
 * --evidence records source/document checks without database/child validation.
 * --rehearse-migrations runs legacy SQL only on a NEW local disposable database.
 * --execute is refused: SQL replay never restores backed-up application data.
 * No mode here measures service RTO/RPO or closes recovery maturity.
 */

import * as child_process from 'node:child_process'
import * as fs from 'node:fs'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { assertDisposableRestoreTarget } from '../../tooling/scripts/restore-union-eyes-snapshot.mjs'

const ROOT = path.resolve(__dirname, '..', '..')
const REPORTS_DIR = path.resolve(parseArg('--output-dir') ?? path.join(ROOT, 'reports', 'db'))
const DOCTOR_BASELINE_PATH = path.join(ROOT, 'ops', 'db', 'baselines', 'db-doctor-baseline.json')
const MIGRATION_SAFETY_BASELINE_PATH = path.join(
  ROOT,
  'ops',
  'db',
  'baselines',
  'migration-safety-baseline.json',
)
const MIGRATION_DIRS = ['migrations', 'migrations/platform', 'apps/union-eyes/db/migrations']

// ── Types ─────────────────────────────────────────────────────────────────────

interface DrillCheck {
  check: string
  status: 'pass' | 'fail' | 'skip'
  message: string
  durationMs?: number
}

interface BackupSource {
  type: 'pitr' | 'pg_dump' | 'blob_snapshot'
  location: string
  exists: boolean
  verification: 'UNVERIFIED' | 'LOCAL_FILE_PRESENT' | 'METADATA_REFERENCE_ONLY'
  sizeMB?: number
  lastModified?: string
  checksum?: string
}

interface DrillEvidence {
  drillId: string
  timestamp: string
  mode: 'dry-run' | 'migration-rehearsal' | 'evidence'
  evidenceClass: 'SOURCE_PREFLIGHT' | 'MIGRATION_REHEARSAL' | 'DOCUMENTATION_ONLY'
  restoreExecuted: false
  rpoActual: null
  environment: string
  backupSources: BackupSource[]
  checks: DrillCheck[]
  timing: {
    totalDurationMs: number
    restoreDurationMs: null
    migrationRehearsalDurationMs: number | null
    healthCheckDurationMs: number
  }
  overallStatus: 'pass' | 'fail'
  rtoTarget: string
  rtoActual: string | null
  rpoTarget: string
  operator: string
  migrationCount: number
  schemaVersion: 1
}

interface DbConfig {
  host: string
  port: number
  user: string
  adminDatabase: string
  password?: string
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function parseArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name)
  if (idx < 0) return undefined
  return process.argv[idx + 1]
}

function hasFlag(name: string): boolean {
  return process.argv.includes(name)
}

function commandAvailable(cmd: string): boolean {
  const resolver = process.platform === 'win32' ? 'where' : 'which'
  try {
    child_process.execSync(`${resolver} ${cmd}`, { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function quoteIdentifier(value: string): string {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(value)) {
    throw new Error(`Invalid identifier: ${value}`)
  }
  return `"${value}"`
}

function exec(
  cmd: string | string[],
  timeout = 30_000,
  env: NodeJS.ProcessEnv = process.env,
): { stdout: string; ok: boolean; durationMs: number } {
  const start = Date.now()
  try {
    const stdout = (
      Array.isArray(cmd)
        ? child_process.execFileSync(cmd[0], cmd.slice(1), { encoding: 'utf8', timeout, env })
        : child_process.execSync(cmd, { encoding: 'utf8', timeout, env })
    ).trim()
    return { stdout, ok: true, durationMs: Date.now() - start }
  } catch {
    return { stdout: '', ok: false, durationMs: Date.now() - start }
  }
}

function hashFile(filePath: string): string {
  const resolved = path.resolve(filePath)
  if (!resolved.startsWith(ROOT) || !fs.existsSync(resolved)) return 'file-not-found'
  const content = fs.readFileSync(resolved)
  return crypto.createHash('sha256').update(content).digest('hex').slice(0, 16)
}

function countMigrations(): number {
  let count = 0
  for (const dir of MIGRATION_DIRS) {
    const absDir = path.join(ROOT, dir)
    if (!fs.existsSync(absDir)) continue
    const files = fs.readdirSync(absDir).filter((f) => f.endsWith('.sql'))
    count += files.length
  }
  return count
}

// ── Mode Detection ────────────────────────────────────────────────────────────

if (hasFlag('--execute')) {
  console.error(
    'This legacy command replays migrations; it cannot execute or attest a backup restore. Use --rehearse-migrations for a new local disposable migration rehearsal. Actual restore requires the existing qualified snapshot restore and verification tools.',
  )
  process.exit(2)
}
const executeMode = hasFlag('--rehearse-migrations')
const evidenceOnly = hasFlag('--evidence')
const mode = executeMode ? 'migration-rehearsal' : evidenceOnly ? 'evidence' : 'dry-run'
const scratchDb =
  parseArg('--scratch-db') ??
  `ue_migration_rehearsal_${process.pid}_${crypto.randomBytes(4).toString('hex')}`
const dbConfig: DbConfig = {
  host: parseArg('--db-host') ?? process.env.DR_DB_HOST ?? 'localhost',
  port: Number.parseInt(parseArg('--db-port') ?? process.env.DR_DB_PORT ?? '5433', 10),
  user: parseArg('--db-user') ?? process.env.DR_DB_USER ?? 'nzila',
  adminDatabase: parseArg('--db-admin-db') ?? process.env.DR_DB_ADMIN_DB ?? 'postgres',
  password: parseArg('--db-password') ?? process.env.DR_DB_PASSWORD,
}
const readyUrl = parseArg('--ready-url') ?? process.env.DR_READY_URL
const dbEnv = dbConfig.password ? { ...process.env, PGPASSWORD: dbConfig.password } : process.env

function psql(database: string, args: string[]): string[] {
  return [
    'psql',
    '-v',
    'ON_ERROR_STOP=1',
    '-h',
    dbConfig.host,
    '-p',
    String(dbConfig.port),
    '-U',
    dbConfig.user,
    '-d',
    database,
    ...args,
  ]
}

if (executeMode) {
  if (!['localhost', '127.0.0.1', '::1', '[::1]'].includes(dbConfig.host))
    throw new Error('Migration rehearsal requires a local disposable server')
  assertDisposableRestoreTarget(scratchDb, process.env)
}

// ── Checks ────────────────────────────────────────────────────────────────────

const checks: DrillCheck[] = []
const backupSources: BackupSource[] = []
const drillStart = Date.now()
let migrationRehearsalDurationMs: number | null = null

console.log(`\n── Recovery Source Preflight / Migration Rehearsal ──────`)
console.log(`  Mode: ${mode}`)
if (executeMode) console.log(`  Scratch DB: ${scratchDb}`)
console.log('')

// Check 1: Enumerate backup sources
function checkBackupSources(): void {
  console.log('  Checking backup sources...')

  // Azure PITR (documented in DR plan: 1-hour RPO, 30-day retention)
  backupSources.push({
    type: 'pitr',
    location: 'Azure PostgreSQL Flexible Server — Point-in-Time Recovery',
    verification: 'UNVERIFIED',
    exists: false, // Availability is unverified until queried; never assume a provider backup exists.
    lastModified: 'continuous',
  })

  // Local pg_dump snapshots
  const backupDirs = [path.join(ROOT, 'ops', 'backups'), path.join(ROOT, 'reports', 'db')]
  for (const dir of backupDirs) {
    if (!fs.existsSync(dir)) continue
    const dumps = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.sql') || f.endsWith('.dump') || f.endsWith('.sql.gz'))
    for (const dump of dumps) {
      const full = path.join(dir, dump)
      const stat = fs.statSync(full)
      backupSources.push({
        type: 'pg_dump',
        location: path.relative(ROOT, full),
        exists: true,
        verification: 'LOCAL_FILE_PRESENT',
        sizeMB: Math.round((stat.size / 1024 / 1024) * 100) / 100,
        lastModified: stat.mtime.toISOString(),
        checksum: hashFile(full),
      })
    }
  }

  // Blob storage snapshots (check if reference exists)
  const blobRef = path.join(ROOT, 'ops', 'evidence', 'blob-backup-manifest.json')
  backupSources.push({
    type: 'blob_snapshot',
    location: 'Blob backup manifest reference (storage and restore not verified)',
    verification: 'METADATA_REFERENCE_ONLY',
    exists: fs.existsSync(blobRef),
  })

  checks.push({
    check: 'backup-sources',
    status: backupSources.some((source) => source.type === 'pg_dump' && source.exists)
      ? 'pass'
      : 'skip',
    message: `Catalogued ${backupSources.length} source references; local files present: ${backupSources.filter((source) => source.type === 'pg_dump' && source.exists).length}. Provider availability and restore usability are unverified.`,
  })
}

// Check 2: Migration file integrity
function checkMigrationIntegrity(): void {
  console.log('  Checking migration integrity...')
  const count = countMigrations()
  if (count === 0) {
    checks.push({ check: 'migration-files', status: 'fail', message: 'No migration files found' })
    return
  }
  checks.push({
    check: 'migration-files',
    status: 'pass',
    message: `${count} migration files across ${MIGRATION_DIRS.length} directories`,
  })
}

// Check 3: pg_isready / DB connectivity
function checkDbConnectivity(): void {
  console.log('  Checking database connectivity...')
  const { ok, durationMs } = exec(
    ['pg_isready', '-h', dbConfig.host, '-p', String(dbConfig.port), '-U', dbConfig.user],
    30_000,
    dbEnv,
  )
  checks.push({
    check: 'db-connectivity',
    status: ok ? 'pass' : 'skip',
    message: ok
      ? `PostgreSQL accepting connections (${dbConfig.host}:${dbConfig.port})`
      : `PostgreSQL not reachable at ${dbConfig.host}:${dbConfig.port} — skipping live checks`,
    durationMs,
  })
}

// Check 4: Migration rehearsal only; this never reads a backup archive.
function checkRestore(): void {
  if (!executeMode) {
    checks.push({
      check: 'migration-rehearsal',
      status: 'skip',
      message: `No migration rehearsal requested; no backup restore is performed by this command`,
    })
    return
  }

  if (!commandAvailable('psql')) {
    checks.push({
      check: 'migration-rehearsal',
      status: 'fail',
      message: 'psql command not found in PATH; cannot execute migration rehearsal',
    })
    return
  }

  const safeScratchDb = quoteIdentifier(scratchDb)
  console.log(`  Creating scratch database ${scratchDb} on ${dbConfig.host}:${dbConfig.port}...`)

  const { ok: createOk } = exec(
    psql(dbConfig.adminDatabase, ['-c', `CREATE DATABASE ${safeScratchDb}`]),
    30_000,
    dbEnv,
  )
  if (!createOk) {
    checks.push({
      check: 'migration-rehearsal',
      status: 'fail',
      message: `Failed to create scratch database ${scratchDb}`,
    })
    return
  }

  // Only a database successfully created by this run may be cleaned up.
  try {
    // Run migrations against scratch DB
    console.log(`  Running migrations on scratch DB...`)
    const rehearsalStart = Date.now()
    const migrationFiles = MIGRATION_DIRS.flatMap((dir) => {
      const absDir = path.join(ROOT, dir)
      if (!fs.existsSync(absDir)) return []
      return fs
        .readdirSync(absDir)
        .filter((f) => f.endsWith('.sql'))
        .sort()
        .map((f) => path.join(absDir, f))
    })
    if (migrationFiles.length > 0) {
      let failedCount = 0
      for (const migrationFile of migrationFiles) {
        const { ok } = exec(psql(scratchDb, ['-f', migrationFile]), 60_000, dbEnv)
        if (!ok) {
          failedCount++
          break
        }
      }
      migrationRehearsalDurationMs = Date.now() - rehearsalStart
      checks.push({
        check: 'migration-rehearsal',
        status: failedCount === 0 ? 'pass' : 'fail',
        message:
          failedCount === 0
            ? `Migrations applied successfully to ${scratchDb} (${migrationFiles.length} files)`
            : `${failedCount}/${migrationFiles.length} migrations failed`,
        durationMs: migrationRehearsalDurationMs,
      })
    } else {
      checks.push({
        check: 'migration-rehearsal',
        status: 'fail',
        message: 'No migration files found for replay',
      })
    }

    // Post-rehearsal schema check, not backed-up data reconciliation
    const { stdout: tableCount, ok: tableOk } = exec(
      psql(scratchDb, [
        '-t',
        '-c',
        "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'public';",
      ]),
      30_000,
      dbEnv,
    )
    if (tableOk) {
      const tableCountValue = Number.parseInt(tableCount.trim(), 10)
      checks.push({
        check: 'migration-rehearsal-table-count',
        status: tableCountValue > 0 ? 'pass' : 'fail',
        message: `${tableCount.trim()} tables after migration rehearsal; no backed-up data restored`,
      })
    } else
      checks.push({
        check: 'migration-rehearsal-table-count',
        status: 'fail',
        message: 'Rehearsal schema could not be measured',
      })

    if (readyUrl) {
      const { ok, durationMs } = exec(['curl', '-fsS', readyUrl], 20_000)
      checks.push({
        check: 'ready-endpoint',
        status: ok ? 'pass' : 'fail',
        message: ok
          ? `Ready endpoint reachable: ${readyUrl}`
          : `Ready endpoint check failed: ${readyUrl}`,
        durationMs,
      })
    } else {
      checks.push({
        check: 'ready-endpoint',
        status: 'skip',
        message: 'Skipped — set DR_READY_URL or pass --ready-url to validate app readiness',
      })
    }

    // Cleanup
  } finally {
    console.log(`  Cleaning up the database created by this rehearsal...`)
    const cleanup = exec(
      psql(dbConfig.adminDatabase, ['-c', `DROP DATABASE ${safeScratchDb}`]),
      30_000,
      dbEnv,
    )
    if (!cleanup.ok)
      checks.push({
        check: 'migration-rehearsal-cleanup',
        status: 'fail',
        message: 'Owned rehearsal database cleanup failed',
      })
  }
}

// Check 5: DR doc completeness
function checkDrDocs(): void {
  console.log('  Checking DR documentation...')
  const drPlan = path.join(ROOT, 'docs', 'ops', 'disaster-recovery.md')
  if (!fs.existsSync(drPlan)) {
    checks.push({
      check: 'dr-documentation',
      status: 'fail',
      message: 'Missing docs/ops/disaster-recovery.md',
    })
    return
  }
  const content = fs.readFileSync(drPlan, 'utf8')
  const hasRTO = content.includes('RTO')
  const hasRPO = content.includes('RPO')
  const hasRestore = content.toLowerCase().includes('restore')
  checks.push({
    check: 'dr-documentation',
    status: hasRTO && hasRPO && hasRestore ? 'pass' : 'fail',
    message:
      hasRTO && hasRPO && hasRestore
        ? 'DR plan present with RTO, RPO, and restore procedures'
        : `DR plan incomplete: RTO=${hasRTO}, RPO=${hasRPO}, restore=${hasRestore}`,
  })
}

// Check 6: Doctor and migration safety pass
function checkDoctorAndSafety(): void {
  const doctorBaselineArg = fs.existsSync(DOCTOR_BASELINE_PATH)
    ? ` --baseline "${DOCTOR_BASELINE_PATH}"`
    : ''
  const migrationSafetyBaselineArg = fs.existsSync(MIGRATION_SAFETY_BASELINE_PATH)
    ? ` --baseline "${MIGRATION_SAFETY_BASELINE_PATH}"`
    : ''

  console.log('  Running db:doctor...')
  const { ok: doctorOk, durationMs: doctorMs } = exec(
    `npx tsx scripts/db/doctor.ts${doctorBaselineArg}`,
    60_000,
    dbEnv,
  )
  checks.push({
    check: 'db-doctor',
    status: doctorOk ? 'pass' : 'fail',
    message: doctorOk
      ? `db:doctor passed${doctorBaselineArg ? ' (baseline-aware)' : ''}`
      : 'db:doctor failed',
    durationMs: doctorMs,
  })

  console.log('  Running migration-safety...')
  const { ok: safetyOk, durationMs: safetyMs } = exec(
    `npx tsx scripts/db/migration-safety.ts --review-ok${migrationSafetyBaselineArg}`,
    60_000,
    dbEnv,
  )
  checks.push({
    check: 'migration-safety',
    status: safetyOk ? 'pass' : 'fail',
    message: safetyOk
      ? `migration-safety passed${migrationSafetyBaselineArg ? ' (baseline-aware)' : ''}`
      : 'migration-safety failed',
    durationMs: safetyMs,
  })
}

// ── Run Drill ─────────────────────────────────────────────────────────────────

checkBackupSources()
checkMigrationIntegrity()
if (!evidenceOnly) checkDbConnectivity()
checkRestore()
checkDrDocs()
if (!evidenceOnly) checkDoctorAndSafety()

const totalDurationMs = Date.now() - drillStart
const healthCheckDurationMs = checks
  .filter((c) => c.check !== 'migration-rehearsal')
  .reduce((sum, c) => sum + (c.durationMs ?? 0), 0)
const failCount = checks.filter((c) => c.status === 'fail').length
const overallStatus = failCount > 0 ? 'fail' : 'pass'

// ── Print Results ─────────────────────────────────────────────────────────────

console.log('\n── Drill Results ───────────────────────────────────────')
for (const c of checks) {
  const icon = c.status === 'pass' ? '✓' : c.status === 'fail' ? '✗' : '–'
  const timing = c.durationMs ? ` (${c.durationMs}ms)` : ''
  console.log(`  ${icon}  [${c.check}] ${c.message}${timing}`)
}

const rtoActual = null // A migration replay is not a measured service recovery.

console.log('')
if (failCount > 0) {
  console.log(`✗ DRILL FAILED — ${failCount} issue(s) detected`)
} else {
  console.log(
    `✓ Source/rehearsal checks passed — ${checks.length} checks, ${mode}; backup recovery remains unmeasured`,
  )
}
console.log('  Backup restore, service RTO and RPO: unmeasured')

// ── Write Evidence ────────────────────────────────────────────────────────────

const now = new Date()
const drillId = `drill-${now.toISOString().slice(0, 7)}-${crypto.randomBytes(4).toString('hex')}`

const evidence: DrillEvidence = {
  drillId,
  timestamp: now.toISOString(),
  mode,
  evidenceClass:
    mode === 'migration-rehearsal'
      ? 'MIGRATION_REHEARSAL'
      : mode === 'evidence'
        ? 'DOCUMENTATION_ONLY'
        : 'SOURCE_PREFLIGHT',
  restoreExecuted: false,
  rpoActual: null,
  environment: process.env.ENVIRONMENT ?? 'local',
  backupSources,
  checks,
  timing: {
    totalDurationMs,
    restoreDurationMs: null,
    migrationRehearsalDurationMs,
    healthCheckDurationMs,
  },
  overallStatus,
  rtoTarget: '4 hours',
  rtoActual,
  rpoTarget: '1 hour',
  operator: process.env.GITHUB_ACTOR ?? process.env.USER ?? process.env.USERNAME ?? 'local',
  migrationCount: countMigrations(),
  schemaVersion: 1,
}

fs.mkdirSync(REPORTS_DIR, { recursive: true })
const reportPath = path.join(REPORTS_DIR, `restore-drill-${now.toISOString().slice(0, 7)}.json`)
fs.writeFileSync(reportPath, JSON.stringify(evidence, null, 2), 'utf8')
console.log(`\n  Evidence: reports/db/restore-drill-${now.toISOString().slice(0, 7)}.json`)

// Source preflight/migration rehearsal never closes backup or recovery maturity.
process.exit(failCount > 0 ? 1 : 0)
