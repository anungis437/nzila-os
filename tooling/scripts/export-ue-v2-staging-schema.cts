/** Local-only current-plan schema export. Requires the hash-locked wheelhouse and pinned Docker image; never connects to Azure. */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import pg from 'pg'
import { nativePostgres16Image } from '../../apps/union-eyes/scripts/bootstrap-v2/native-postgres-image'

const root = path.resolve(__dirname, '../..')
const base = path.join(root, 'apps/union-eyes/scripts/bootstrap-v2')
const {
  connectLocalV2,
  createCurrentState,
  applyV2,
  inspectCatalog,
  catalogDigest,
  verifyCurrentModels,
} = require(path.join(base, 'installer.ts'))
const { compileMinimumRoleProvisioningSql } = require(path.join(base, 'minimum-installer.ts'))
const { qualifyNativePrivileges } = require(path.join(base, 'manifest-security.ts'))
const { canonicalCatalogObject } = require(path.join(base, 'catalog-normalization.ts'))
const { sqlFromGuardedDump } = require('./lib/ue-guarded-postgres-dump.mjs')
const { transformSchemaDump, transformReceiptDump } = require(
  path.join(root, 'apps/union-eyes/scripts/production/prepare-bootstrap-restore.ts'),
)
const hash = (x: string | Buffer) => createHash('sha256').update(x).digest('hex')
const image = nativePostgres16Image()
const name = 'ue-v2-export-' + randomUUID()
const out = ((): string => {
  const outIndex = process.argv.indexOf('--out')
  const requestedOut = outIndex >= 0 ? process.argv[outIndex + 1] : undefined
  if (!requestedOut || !path.isAbsolute(requestedOut))
    throw new Error('UE_V2_EXPORT_ABSOLUTE_OUTPUT_REQUIRED')
  return requestedOut
})()
if (fs.existsSync(out) && fs.readdirSync(out).length)
  throw new Error('UE_V2_EXPORT_OUTPUT_NOT_EMPTY')
const password = randomBytes(32).toString('hex')
const clients: pg.Client[] = []
let container: string | undefined
let phase = 'PREFLIGHT'
function docker(args: string[]) {
  return execFileSync('docker', args, {
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env, POSTGRES_PASSWORD: password },
    maxBuffer: 64 * 1024 * 1024,
  }).trim()
}
/** Full aggregate source-contract check over genuine native catalogue rows.
 * This is not an application LOGIN, metadata-selector or default-pool proof. */
async function qualifyAggregateCatalogAdmission(client: pg.Client, stage: 'fresh' | 'roundtrip') {
  const { admissionQueries, assessCatalogAdmission } = require(path.join(root, 'apps/union-eyes/lib/operations/catalog-admission-core.mjs'))
  const { canonicalCatalogContract } = require(path.join(root, 'apps/union-eyes/lib/operations/canonical-catalog-admission.ts'))
  const contract = canonicalCatalogContract()
  const evidencePath = out + '.aggregate-admission-' + stage + '.json'
  const sessionQuery = `SELECT session_user::text AS login,current_user::text AS role,pg_catalog.current_setting('search_path') AS search_path,pg_catalog.current_setting('transaction_read_only') AS read_only,pg_catalog.current_setting('transaction_isolation') AS isolation`
  const original = (await client.query(sessionQuery)).rows
  assert.equal(original.length, 1)
  let began = false, report: { ok: boolean; violations: string[] } | undefined
  let failed = false, failure: unknown
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    began = true
    await client.query('SET LOCAL ROLE union_eyes_runtime')
    await client.query('SET LOCAL search_path=pg_catalog,public')
    const identityQuery = `SELECT session_user::text AS login,current_user::text AS role,pg_catalog.pg_backend_pid() AS backend_pid,pg_catalog.transaction_timestamp()::text AS transaction_started,pg_catalog.current_setting('transaction_read_only') AS read_only,pg_catalog.current_setting('transaction_isolation') AS isolation,pg_catalog.current_setting('search_path') AS search_path`
    const before = (await client.query(identityQuery)).rows
    assert.equal(before.length, 1)
    assert.equal(before[0].login, original[0].login)
    assert.equal(before[0].role, 'union_eyes_runtime')
    assert.equal(before[0].read_only, 'on')
    assert.equal(before[0].isolation, 'repeatable read')
    assert.equal(before[0].search_path, 'pg_catalog, public')
    const snapshots: Record<string, Record<string, unknown>[]> = {}
    for (const query of admissionQueries) snapshots[query.name] = (await client.query(query.sql)).rows
    report = assessCatalogAdmission(contract, snapshots, 'local-source-export')
    assert(report, 'EXPORT_AGGREGATE_REPORT_REQUIRED')
    assert.deepEqual((await client.query(identityQuery)).rows, before, 'EXPORT_AGGREGATE_SNAPSHOT_TRANSACTION_CHANGED')
    fs.writeFileSync(evidencePath, JSON.stringify({ classification: 'ACTUAL_NATIVE_FULL_AGGREGATE_SOURCE_CONTRACT_ADMISSION_NOT_APPLICATION_STARTUP', stage, contractDigest: contract.digest, readSnapshot: before[0], orderedQueries: admissionQueries.map((query: { name: string; sql: string }) => ({ name: query.name, sqlSha256: hash(query.sql) })), report, genuineApplicationLoginProven: false, metadataChooserOrDefaultPoolProven: false, releaseQualified: false }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    assert.equal(report.ok, true, 'UE_V2_EXPORT_AGGREGATE_CATALOG_ADMISSION_FAILED:' + stage + ':' + report.violations.join('|'))
  } catch (error) {
    failed = true; failure = error; throw error
  } finally {
    const cleanupErrors: unknown[] = []
    if (began) try { await client.query('ROLLBACK') } catch (error) { cleanupErrors.push(error) }
    try { assert.deepEqual((await client.query(sessionQuery)).rows, original, 'EXPORT_AGGREGATE_SESSION_NOT_RESTORED') } catch (error) { cleanupErrors.push(error) }
    if (cleanupErrors.length) throw new AggregateError([...(failed ? [failure] : []), ...cleanupErrors], 'UE_V2_EXPORT_AGGREGATE_ADMISSION_CLEANUP_FAILED', { cause: failure })
  }
  assert(report?.ok)
  return { status: 'PASS', report, evidenceSha256: hash(fs.readFileSync(evidencePath)), scope: 'FULL_AGGREGATE_SOURCE_CONTRACT_ONLY', actualReadOnlyRepeatableRead: true, roleAndSearchPathTransactionLocal: true }
}

async function main() {
  const wheelhouse = process.env.UE_V2_WHEELHOUSE
  if (!wheelhouse || !path.isAbsolute(wheelhouse)) throw new Error('UE_V2_WHEELHOUSE_REQUIRED')
  phase = 'SOURCE_PLAN_CHECK'
  execFileSync('pnpm', ['exec', 'tsx', path.join(base, 'plan.ts'), '--self-test', '--check'], {
    cwd: root,
    env: { ...process.env, TSX_TSCONFIG_PATH: path.join(root, 'apps/union-eyes/tsconfig.json') },
    stdio: 'pipe',
    timeout: 240000,
    maxBuffer: 4 * 1024 * 1024,
  })
  const applicationSourceSha = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim()
  const plan = JSON.parse(
    fs.readFileSync(
      path.join(root, 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),
      'utf8',
    ),
  )
  for (const [source, digest] of Object.entries(plan.sourceCommitments)) {
    if (source.startsWith('python:')) continue
    assert.equal(
      hash(fs.readFileSync(path.join(root, source))),
      digest,
      'SOURCE_COMMITMENT_MISMATCH:' + source,
    )
  }
  const dirty = execFileSync(
    'git',
    [
      'status',
      '--porcelain',
      '--',
      'apps/union-eyes',
      'packages/db',
      'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',
      'tooling/scripts/export-ue-v2-staging-schema.cts',
      'tooling/scripts/lib/ue-guarded-postgres-dump.mjs',
    ],
    { cwd: root, encoding: 'utf8', stdio: 'pipe' },
  )
  assert.equal(dirty.trim(), '', 'UE_V2_EXPORT_CLEAN_COMMITTED_SOURCE_REQUIRED')
  container = docker([
    'run',
    '-d',
    '--rm',
    '--pull',
    'never',
    '--name',
    name,
    '--label',
    'nzila.mission=UE_V2_CURRENT_EXPORT',
    '--memory',
    '2g',
    '-p',
    '127.0.0.1::5432',
    '-e',
    'POSTGRES_PASSWORD',
    image,
  ])
  const binding = JSON.parse(
    docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', container]),
  )
  const config = {
    host: '127.0.0.1',
    port: Number(binding['5432/tcp'][0].HostPort),
    user: 'postgres',
    password,
  }
  let admin: pg.Client | undefined
  for (let i = 0; i < 80; i++) {
    const c = new pg.Client({ ...config, database: 'postgres', connectionTimeoutMillis: 1000 })
    try {
      await c.connect()
      admin = c
      clients.push(c)
      break
    } catch {
      await c.end()
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  assert(admin, 'DISPOSABLE_POSTGRES_NOT_RESPONSIVE')
  phase = 'ROLE_PROVISIONING'
  const roles = compileMinimumRoleProvisioningSql()
  await admin.query(roles)
  for (const db of ['ue_v2_clean_export_reference', 'ue_v2_clean_export_qualified'])
    await admin.query(`CREATE DATABASE ${db} OWNER ue_v2_owner`)
  const reference = await connectLocalV2({ ...config, database: 'ue_v2_clean_export_reference' })
  clients.push(reference)
  phase = 'REFERENCE_CONSTRUCTION'
  await reference.query('BEGIN')
  await createCurrentState(reference, plan)
  await reference.query('COMMIT')
  const expected = await inspectCatalog(reference)
  await verifyCurrentModels(reference, plan)
  const qualified = await connectLocalV2({ ...config, database: 'ue_v2_clean_export_qualified' })
  clients.push(qualified)
  phase = 'FRESH_APPLY'
  const installed = await applyV2(qualified, plan, expected)
  phase = 'REPEAT_APPLY'
  const repeated = await applyV2(qualified, plan, expected)
  assert.equal(repeated.result, 'NOOP')
  phase = 'FRESH_PRIVILEGES'
  const privileges = await qualifyNativePrivileges(qualified, plan)
  assert.deepEqual(privileges.mismatches, [], 'NATIVE_PRIVILEGE_QUALIFICATION_FAILED')
  const catalog = await inspectCatalog(qualified)
  assert.equal(catalogDigest(catalog), catalogDigest(expected))
  phase = 'FRESH_AGGREGATE_CATALOG_ADMISSION'
  const freshAggregateAdmission = await qualifyAggregateCatalogAdmission(qualified, 'fresh')
  phase = 'SCHEMA_DUMP'
  const schema =
    docker([
      'exec',
      container,
      'pg_dump',
      '-U',
      'postgres',
      '-d',
      'ue_v2_clean_export_qualified',
      '--schema-only',
    ]) + '\n'
  const receipt =
    docker([
      'exec',
      container,
      'pg_dump',
      '-U',
      'postgres',
      '-d',
      'ue_v2_clean_export_qualified',
      '--data-only',
      '--inserts',
      '--table=public.ue_v2_bootstrap_receipt',
    ]) + '\n'
  phase = 'RESTORE_TRANSFORM'
  const files = {
    'schema.sql': schema,
    'receipt.sql': receipt,
    'roles.sql': roles + '\n',
    'schema-restore.sql': transformSchemaDump(schema, {
      vectorExtensionExpected: plan.statements.some((s: { canonicalId: string }) => s.canonicalId === 'CURRENT_EXTENSION:vector'),
    }),
    'receipt-restore.sql': transformReceiptDump(receipt),
  }
  // Verify the actual transformed dump, not only the installer that produced it.
  // The protocol driver rejects client commands instead of interpreting them.
  await admin.query('CREATE DATABASE ue_v2_clean_export_roundtrip OWNER ue_v2_owner')
  const roundtrip = await connectLocalV2({ ...config, database: 'ue_v2_clean_export_roundtrip' })
  clients.push(roundtrip)
  phase = 'ROUNDTRIP_RESTORE'
  await roundtrip.query('BEGIN')
  await roundtrip.query(sqlFromGuardedDump(files['schema-restore.sql']))
  await roundtrip.query(sqlFromGuardedDump(files['receipt-restore.sql']))
  // pg_dump changes session search_path/role/settings. Inspect with the same
  // normal session context as the reference, so regprocedure/type names agree.
  await roundtrip.query('RESET ROLE; RESET ALL;')
  phase = 'ROUNDTRIP_CATALOG'
  const restoredCatalog = await inspectCatalog(roundtrip)
  if (catalogDigest(restoredCatalog) !== catalogDigest(expected)) {
    const expectedById = new Map(expected.map((o: any) => [`${o.kind}:${o.id}`, o]))
    const actualById = new Map(restoredCatalog.map((o: any) => [`${o.kind}:${o.id}`, o]))
    const rawDifferences = [...new Set([...expectedById.keys(), ...actualById.keys()])].flatMap(id => {
      const a: any = expectedById.get(id), b: any = actualById.get(id)
      if (JSON.stringify(a) === JSON.stringify(b)) return []
      return [{ id, expected: a, actual: b }]
    })
    const differences = rawDifferences.filter(d => !d.expected || !d.actual ||
      JSON.stringify(canonicalCatalogObject(d.expected)) !== JSON.stringify(canonicalCatalogObject(d.actual)))
    fs.writeFileSync(out + '.raw-catalog-differences.json', JSON.stringify(rawDifferences, null, 2) + '\n')
    fs.writeFileSync(out + '.catalog-differences.json', JSON.stringify(differences, null, 2) + '\n')
    console.error(JSON.stringify({ restoreCatalogDifferences: differences.length, rawCatalogDifferences: rawDifferences.length, examples: differences.slice(0, 12).map(d => ({ id: d.id, expected: JSON.stringify(d.expected?.definition).slice(0, 450), actual: JSON.stringify(d.actual?.definition).slice(0, 450) })) }))
    throw new Error('RESTORE_CATALOG_MISMATCH')
  }
  phase = 'ROUNDTRIP_PRIVILEGES'
  const restorePrivileges = await qualifyNativePrivileges(roundtrip, plan)
  assert.deepEqual(restorePrivileges.mismatches, [], 'RESTORE_PRIVILEGE_MISMATCH')
  await roundtrip.query('COMMIT')
  phase = 'RESTORED_REPEAT'
  const restoredRepeat = await applyV2(roundtrip, plan, expected)
  assert.equal(restoredRepeat.result, 'NOOP', 'RESTORED_RECEIPT_NOT_ACCEPTED')
  phase = 'ROUNDTRIP_AGGREGATE_CATALOG_ADMISSION'
  const restoredAggregateAdmission = await qualifyAggregateCatalogAdmission(roundtrip, 'roundtrip')
  phase = 'PUBLISH_QUALIFIED_EXPORT'
  fs.mkdirSync(out, { recursive: true })
  for (const [file, bytes] of Object.entries(files)) fs.writeFileSync(path.join(out, file), bytes)
  fs.writeFileSync(path.join(out, 'expected-catalog.json'), JSON.stringify(catalog, null, 2) + '\n')
  const report = {
    applicationSourceSha,
    exporterSourceDigest: hash(fs.readFileSync(__filename)),
    sourcePlanDigest: hash(JSON.stringify(plan)),
    catalogNormalization: 'PG16_DUMP_EQUIVALENCE_V1',
    extensions: plan.statements.filter((s: { canonicalId: string }) => s.canonicalId.startsWith('CURRENT_EXTENSION:')).map((s: { canonicalId: string }) => s.canonicalId),
    image,
    tables: plan.tables.length,
    statements: plan.statements.length,
    catalogObjects: catalog.length,
    catalogDigest: catalogDigest(catalog),
    installation: installed.result,
    repeat: repeated.result,
    restoredDump: 'PASS',
    restoredRepeat: restoredRepeat.result,
    privilegeStatus: privileges.status,
    privilegeMismatches: privileges.mismatches,
    aggregateCatalogAdmission: { fresh: freshAggregateAdmission, roundtrip: restoredAggregateAdmission },
    files: Object.fromEntries(
      Object.entries(files).map(([k, v]) => [k, { bytes: Buffer.byteLength(v), sha256: hash(v) }]),
    ),
    localOnly: true,
    stagingAcceptance: false,
  }
  fs.writeFileSync(
    path.join(out, 'export-qualification.json'),
    JSON.stringify(report, null, 2) + '\n',
  )
  console.log(JSON.stringify(report))
}
main()
  .catch((e) => {
    console.error(JSON.stringify({ status: 'FAIL', phase, code: typeof e.code === 'string' ? e.code : null, message: e.message }))
    process.exitCode = 1
  })
  .finally(async () => {
    for (const c of clients.reverse()) await c.end().catch(() => {})
    if (container) docker(['rm', '-f', '-v', container])
  })
