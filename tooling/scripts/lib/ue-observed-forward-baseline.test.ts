import { afterEach, it } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type pg from 'pg'
import { loadObservedForwardBaseline,restoreObservedLedger,observedLedgerNamespaceCatalog } from './ue-observed-forward-baseline'

const folders: string[] = []
afterEach(() => { for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true }) })
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), 'ue-observed-baseline-')); folders.push(dir)
  const write = (file: string, value: unknown) => {
    const bytes = typeof value === 'string' ? value : JSON.stringify(value)
    const target = path.join(dir, file); writeFileSync(target, bytes)
    return { path: target, sha256: hash(bytes) }
  }
  const sourcePlan = write('plan.json', { contractVersion: '2.0' })
  const planDigest = sourcePlan.sha256
  const files = {
    'schema.sql': write('schema.sql', '-- synthetic source only\n'),
    'roles.sql': write('roles.sql', '-- synthetic roles only\n'),
    'schema-restore.sql': write('schema-restore.sql', '-- synthetic restore only\n'),
    'expected-catalog.json': write('expected-catalog.json', [{ kind: 'schema', id: 'public', definition: {} }]),
    'catalog-queries.json': write('catalog-queries.json', ['SELECT 1']),
    'export-qualification.json': { path: '', sha256: '' },
  }
  const report = {
    localOnly: true, stagingAcceptance: false, restoredDump: 'PASS',
    privilegeStatus: 'PASS_PUBLIC_AND_AUTH_NATIVE_PRIVILEGES', privilegeMismatches: [],
    applicationSourceSha: 'b'.repeat(40), sourcePlanDigest: planDigest,
    files: Object.fromEntries(['schema.sql', 'roles.sql', 'schema-restore.sql'].map(name => [name, files[name as keyof typeof files]])),
  }
  files['export-qualification.json'] = write('export-qualification.json', report)
  const artifact = { version: 1, applicationSourceSha: 'a'.repeat(40), operatorSourceSha: 'b'.repeat(40),
    sourceBindingsVerifiedAgainstApplication: true, queryProgramGenerationOnly: true, sourcePlanDigest: planDigest,
    files: Object.fromEntries(['schema.sql', 'expected-catalog.json', 'export-qualification.json', 'catalog-queries.json'].map(name => [name, files[name as keyof typeof files].sha256])) }
  const metadata = { sourceArtifactId: 100, sourceZipSha256: 'e'.repeat(64), observedAt: '2026-01-01T00:00:00Z',
    identity: { database: 'ue_v2_staging' }, businessRecordsReadOrSaved: false, liveConnection: false, privateKeyCopied: false,
    queries: [
      { id: 'drizzle_rows', rowCount: 2, rows: [{ id: 1, hash: 'c'.repeat(64), created_at: '100' }, { id: 2, hash: 'd'.repeat(64), created_at: '90' }] },
      { id: 'installer_receipt', rowCount: 1, rows: [{ contract_version: '2.0', source_digest: 'f'.repeat(64), catalog_digest: '1'.repeat(64) }] },
    ] }
  const manifest = { version: 'UE_OBSERVED_CANONICAL_FORWARD_BASELINE/1', applicationSourceSha: artifact.applicationSourceSha,
    artifactManifest: write('artifact.json', artifact), sourcePlan, files, observedMetadata: write('metadata.json', metadata) }
  const commit = () => write('manifest.json', manifest)
  const load = () => { const reviewed = commit(); return loadObservedForwardBaseline(reviewed.path, reviewed.sha256) }
  return { dir, write, manifest, metadata, artifact, report, load, commit }
}
it('keeps the original observed anchor separate from the later release plan and does not certify a prefix', () => {
  const f = fixture(), result = f.load()
  assert.notEqual(result.bootstrap.source_digest, result.sourcePlanDigest)
  assert.notEqual(result.manifest.applicationSourceSha, result.report.applicationSourceSha)
  assert.deepEqual(result.ledger.map(row => row.created_at), ['100', '90'])
  assert.equal(result.classification, 'OBSERVED_METADATA_ONLY_NOT_A_HISTORICAL_EXECUTION_WITNESS')
})
it('requires the exact reviewed manifest before reading its bound inputs', () => {
  const f = fixture(), bound = f.commit()
  assert.throws(() => loadObservedForwardBaseline(bound.path, '0'.repeat(64)), /OBSERVED_BASELINE_FILE_CHANGED/)
  assert.throws(() => loadObservedForwardBaseline(bound.path, ''), /OBSERVED_BASELINE_REVIEWED_MANIFEST_DIGEST_REQUIRED/)
})
it('refuses changed SQL even if a new outer manifest blesses its file hash', () => {
  const f = fixture(); f.manifest.files['roles.sql'] = f.write('roles.sql', 'CREATE ROLE unrelated;')
  assert.throws(f.load, /OBSERVED_BASELINE_RESTORE_BYTES_MISMATCH/)
})
it('refuses swapped application and exporter identities', () => {
  const f = fixture(); f.manifest.applicationSourceSha = 'b'.repeat(40)
  assert.throws(f.load)
})
it('refuses a substituted source plan despite a valid outer file binding', () => {
  const f = fixture(); f.manifest.sourcePlan = f.write('plan.json', { contractVersion: 'other' })
  assert.throws(f.load)
})
it('requires every source-bound restore/catalogue file, with no extra executable input', () => {
  for (const mode of ['missing', 'extra']) {
    const f = fixture(), files = f.manifest.files as Record<string, unknown>
    if (mode === 'missing') delete files['schema-restore.sql']; else files['extra.sql'] = f.write('extra.sql', 'SELECT 1')
    assert.throws(f.load)
  }
})
it('refuses a changed archived catalogue even when its outer hash is refreshed', () => {
  const f = fixture(); f.manifest.files['expected-catalog.json'] = f.write('expected-catalog.json', [{ kind: 'schema', id: 'other' }])
  assert.throws(f.load, /OBSERVED_BASELINE_ARCHIVE_FILE_MISMATCH/)
})
it('refuses a modified read programme and preserves the archive binding', () => {
  const f = fixture(); f.manifest.files['catalog-queries.json'] = f.write('catalog-queries.json', ['DELETE FROM public.organizations'])
  assert.throws(f.load, /OBSERVED_BASELINE_ARCHIVE_FILE_MISMATCH/)
})
for (const mode of ['duplicate', 'reordered', 'invalid-hash', 'unexpected-field', 'missing-rows'] as const) it(`refuses ${mode} observed ledger metadata before any restore`, () => {
  const f = fixture(), rows = f.metadata.queries[0].rows as unknown as Record<string, unknown>[]
  if (mode === 'duplicate') rows[1].id = 1
  if (mode === 'reordered') rows.reverse()
  if (mode === 'invalid-hash') rows[0].hash = 'not-a-source-hash'
  if (mode === 'unexpected-field') rows[0].payload = 'must never become business data'
  if (mode === 'missing-rows') rows.pop()
  f.manifest.observedMetadata = f.write('metadata.json', f.metadata)
  assert.throws(f.load)
})
for (const field of ['businessRecordsReadOrSaved', 'liveConnection', 'privateKeyCopied'] as const) it(`refuses unapproved ${field} metadata scope`, () => {
  const f = fixture(); f.metadata[field] = true; f.manifest.observedMetadata = f.write('metadata.json', f.metadata)
  assert.throws(f.load)
})
it('refuses a missing original receipt instead of substituting the current release digest', () => {
  const f = fixture(); f.metadata.queries.pop(); f.manifest.observedMetadata = f.write('metadata.json', f.metadata)
  assert.throws(f.load)
})

it('derives the retained namespace from the same fixed metadata restore declaration', async()=>{
  const baseline=fixture().load(),providerQueries:string[]=[],operatorQueries:Array<{sql:string;args:unknown}> = []
  await restoreObservedLedger({query:async(sql:string)=>{providerQueries.push(sql);return {rows:[]}}} as unknown as pg.Client,{query:async(sql:string,args:unknown)=>{operatorQueries.push({sql,args});return {rows:[]}}} as unknown as pg.Client,baseline)
  assert.deepEqual(providerQueries,['CREATE SCHEMA drizzle AUTHORIZATION uev2admin'])
  assert.deepEqual(observedLedgerNamespaceCatalog(),[{kind:'schema',id:'drizzle',definition:{owner:'uev2admin',acl:null}}])
  assert.deepEqual(operatorQueries.filter(q=>q.sql.startsWith('INSERT INTO')).map(q=>q.args),baseline.ledger.map(row=>[row.id,row.hash,row.created_at]))
  assert.equal(operatorQueries.at(-1)?.sql,'COMMIT')
  const changed=observedLedgerNamespaceCatalog();changed[0].definition.owner='caller_copy_only'
  assert.equal(observedLedgerNamespaceCatalog()[0].definition.owner,'uev2admin')
})
