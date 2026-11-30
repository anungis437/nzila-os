/** Restore inputs for an owned managed-forward rehearsal. Observed metadata is
 * preservation evidence only: it never becomes an executed migration prefix. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type pg from 'pg'

type BoundFile = { path: string; sha256: string }
type LedgerRow = { id: number; hash: string; created_at: string }
type BootstrapRow = { contract_version: string; source_digest: string; catalog_digest: string }
export interface ObservedForwardBaselineManifest {
  version: 'UE_OBSERVED_CANONICAL_FORWARD_BASELINE/1'
  applicationSourceSha: string
  artifactManifest: BoundFile
  sourcePlan: BoundFile
  files: Record<'schema.sql' | 'roles.sql' | 'schema-restore.sql' | 'expected-catalog.json' | 'export-qualification.json' | 'catalog-queries.json', BoundFile>
  observedMetadata: BoundFile
}
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const digestPattern = /^[a-f0-9]{64}$/
const plain = (value: unknown): Record<string, unknown> => {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'OBSERVED_BASELINE_OBJECT_REQUIRED')
  return value as Record<string, unknown>
}
function boundBytes(value: unknown) {
  const file = plain(value)
  assert.deepEqual(Object.keys(file).sort(), ['path', 'sha256'])
  assert(typeof file.path === 'string' && path.isAbsolute(file.path), 'OBSERVED_BASELINE_ABSOLUTE_FILE_REQUIRED')
  assert(typeof file.sha256 === 'string' && digestPattern.test(file.sha256), 'OBSERVED_BASELINE_FILE_DIGEST_REQUIRED')
  assert(fs.lstatSync(file.path).isFile(), 'OBSERVED_BASELINE_REGULAR_FILE_REQUIRED')
  const bytes = fs.readFileSync(file.path)
  assert.equal(hash(bytes), file.sha256, 'OBSERVED_BASELINE_FILE_CHANGED')
  return bytes
}
export function loadObservedForwardBaseline(manifestPath: string, expectedSha256: string) {
  assert(path.isAbsolute(manifestPath), 'OBSERVED_BASELINE_ABSOLUTE_MANIFEST_REQUIRED')
  assert(digestPattern.test(expectedSha256), 'OBSERVED_BASELINE_REVIEWED_MANIFEST_DIGEST_REQUIRED')
  const bytes = boundBytes({ path: manifestPath, sha256: expectedSha256 })
  const manifest = plain(JSON.parse(bytes.toString())) as unknown as ObservedForwardBaselineManifest
  assert.equal(manifest.version, 'UE_OBSERVED_CANONICAL_FORWARD_BASELINE/1')
  assert(/^[a-f0-9]{40}$/.test(manifest.applicationSourceSha), 'OBSERVED_BASELINE_RELEASE_SOURCE_REQUIRED')
  const artifact = plain(JSON.parse(boundBytes(manifest.artifactManifest).toString()))
  assert.equal(artifact.version, 1)
  assert.equal(artifact.applicationSourceSha, manifest.applicationSourceSha)
  assert.equal(artifact.sourceBindingsVerifiedAgainstApplication, true)
  assert.equal(artifact.queryProgramGenerationOnly, true)
  const files = plain(manifest.files)
  assert.deepEqual(Object.keys(files).sort(), ['catalog-queries.json', 'expected-catalog.json', 'export-qualification.json', 'roles.sql', 'schema-restore.sql', 'schema.sql'])
  const contents = Object.fromEntries(Object.entries(files).map(([name, value]) => [name, boundBytes(value)]))
  const artifactFiles = plain(artifact.files)
  for (const name of ['schema.sql', 'expected-catalog.json', 'export-qualification.json', 'catalog-queries.json'])
    assert.equal(hash(contents[name]), artifactFiles[name], 'OBSERVED_BASELINE_ARCHIVE_FILE_MISMATCH')
  const report = plain(JSON.parse(contents['export-qualification.json'].toString()))
  assert.equal(report.localOnly, true)
  assert.equal(report.stagingAcceptance, false)
  assert.equal(report.restoredDump, 'PASS')
  assert.equal(report.privilegeStatus, 'PASS_PUBLIC_AND_AUTH_NATIVE_PRIVILEGES')
  assert.deepEqual(report.privilegeMismatches, [])
  assert.equal(report.applicationSourceSha, artifact.operatorSourceSha, 'OBSERVED_BASELINE_EXPORTER_SOURCE_MISMATCH')
  const reportFiles = plain(report.files)
  for (const name of ['schema.sql', 'roles.sql', 'schema-restore.sql'])
    assert.equal(hash(contents[name]), plain(reportFiles[name]).sha256, 'OBSERVED_BASELINE_RESTORE_BYTES_MISMATCH')
  const plan = plain(JSON.parse(boundBytes(manifest.sourcePlan).toString()))
  const sourcePlanDigest = hash(JSON.stringify(plan))
  assert.equal(sourcePlanDigest, artifact.sourcePlanDigest)
  assert.equal(sourcePlanDigest, report.sourcePlanDigest)
  const catalog = JSON.parse(contents['expected-catalog.json'].toString()) as unknown
  assert(Array.isArray(catalog) && catalog.length > 0, 'OBSERVED_BASELINE_SOURCE_CATALOG_REQUIRED')
  const queries = JSON.parse(contents['catalog-queries.json'].toString()) as unknown
  assert(Array.isArray(queries) && queries.length > 0 && queries.every(sql => typeof sql === 'string' && /^SELECT\s/i.test(sql) && !sql.includes('\0')), 'OBSERVED_BASELINE_ARCHIVED_READ_PROGRAM_REQUIRED')
  const metadata = plain(JSON.parse(boundBytes(manifest.observedMetadata).toString()))
  assert.equal(metadata.businessRecordsReadOrSaved, false)
  assert.equal(metadata.liveConnection, false)
  assert.equal(metadata.privateKeyCopied, false)
  assert(Number.isSafeInteger(metadata.sourceArtifactId) && Number(metadata.sourceArtifactId) > 0)
  assert(typeof metadata.sourceZipSha256 === 'string' && digestPattern.test(metadata.sourceZipSha256))
  assert(typeof metadata.observedAt === 'string' && Number.isFinite(Date.parse(metadata.observedAt)))
  assert.equal(plain(metadata.identity).database, 'ue_v2_staging')
  assert(Array.isArray(metadata.queries) && metadata.queries.length === 2)
  const ledgerQuery = metadata.queries.find(q => plain(q).id === 'drizzle_rows')
  const receiptQuery = metadata.queries.find(q => plain(q).id === 'installer_receipt')
  const ledger = plain(ledgerQuery), receipt = plain(receiptQuery)
  assert(Array.isArray(ledger.rows) && ledger.rows.length > 0 && ledger.rowCount === ledger.rows.length)
  let previous = 0
  for (const value of ledger.rows) {
    const row = plain(value)
    assert.deepEqual(Object.keys(row).sort(), ['created_at', 'hash', 'id'])
    assert(Number.isSafeInteger(row.id) && Number(row.id) > previous, 'OBSERVED_BASELINE_LEDGER_ORDER_REQUIRED')
    assert(typeof row.hash === 'string' && digestPattern.test(row.hash))
    assert(typeof row.created_at === 'string' && /^\d{1,20}$/.test(row.created_at))
    previous = Number(row.id)
  }
  assert(Array.isArray(receipt.rows) && receipt.rows.length === 1 && receipt.rowCount === 1)
  const bootstrap = plain(receipt.rows[0])
  assert.deepEqual(Object.keys(bootstrap).sort(), ['catalog_digest', 'contract_version', 'source_digest'])
  assert.equal(bootstrap.contract_version, '2.0')
  for (const key of ['source_digest', 'catalog_digest'])
    assert(typeof bootstrap[key] === 'string' && digestPattern.test(bootstrap[key] as string))
  return {
    manifest, manifestSha256: expectedSha256, report, sourcePlanDigest,
    schema: contents['schema.sql'].toString(), roles: contents['roles.sql'].toString(),
    schemaRestore: contents['schema-restore.sql'].toString(), catalog, queries: queries as string[],
    ledger: ledger.rows as LedgerRow[], bootstrap: bootstrap as BootstrapRow,
    metadataObservedAt: metadata.observedAt,
    metadataArtifactId: metadata.sourceArtifactId,
    metadataFileSha256: manifest.observedMetadata.sha256,
    classification: 'OBSERVED_METADATA_ONLY_NOT_A_HISTORICAL_EXECUTION_WITNESS' as const,
  }
}
export type ObservedForwardBaseline = ReturnType<typeof loadObservedForwardBaseline>

// One source declaration drives both the owned metadata restore and its
// predecessor descriptor. This is not an applied historical-prefix witness.
const observedLedgerNamespace=Object.freeze({name:'drizzle',owner:'uev2admin'})
export function observedLedgerNamespaceCatalog(): Array<{kind:string;id:string;definition:{owner:string;acl:null}}>{
  return [{kind:'schema',id:observedLedgerNamespace.name,definition:{owner:observedLedgerNamespace.owner,acl:null}}]
}

/** Called only during the existing owned restore, while its SET-only owner
 * lease is open. All observed values are parameters, never executable SQL. */
export async function restoreObservedBootstrap(client: pg.Client, baseline: ObservedForwardBaseline) {
  await client.query('SET LOCAL ROLE ue_v2_owner')
  const { contract_version, source_digest, catalog_digest } = baseline.bootstrap
  await client.query('INSERT INTO public.ue_v2_bootstrap_receipt(singleton,contract_version,source_digest,catalog_digest) VALUES(true,$1,$2,$3)', [contract_version, source_digest, catalog_digest])
  await client.query('RESET ROLE')
}
/** Restore actual observed metadata into the disposable model, not an applied
 * prefix certification. The relation must be absent; no overwrite is allowed. */
export async function restoreObservedLedger(provider: pg.Client, operator: pg.Client, baseline: ObservedForwardBaseline) {
  await provider.query(`CREATE SCHEMA ${observedLedgerNamespace.name} AUTHORIZATION ${observedLedgerNamespace.owner}`)
  await operator.query('BEGIN')
  try {
    await operator.query('CREATE TABLE drizzle.__drizzle_migrations(id serial PRIMARY KEY,hash text NOT NULL,created_at bigint)')
    for (const row of baseline.ledger)
      await operator.query('INSERT INTO drizzle.__drizzle_migrations(id,hash,created_at) VALUES($1,$2,$3)', [row.id, row.hash, row.created_at])
    await operator.query("SELECT setval('drizzle.__drizzle_migrations_id_seq',$1,true)", [baseline.ledger.at(-1)!.id])
    await operator.query('COMMIT')
  } catch (error) { await operator.query('ROLLBACK'); throw error }
}
export async function assertObservedMetadataPreserved(client: pg.Client, baseline: ObservedForwardBaseline) {
  const bootstrap = await client.query('SELECT contract_version,source_digest,catalog_digest FROM public.ue_v2_bootstrap_receipt WHERE singleton=true')
  const ledger = await client.query('SELECT id,hash,created_at FROM drizzle.__drizzle_migrations ORDER BY id')
  assert.deepEqual(bootstrap.rows, [baseline.bootstrap], 'OBSERVED_BASELINE_ORIGINAL_ANCHOR_CHANGED')
  assert.deepEqual(ledger.rows, baseline.ledger, 'OBSERVED_BASELINE_ORIGINAL_LEDGER_CHANGED')
}
