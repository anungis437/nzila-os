/** Explicit sibling library cohort. Reuses independent prefix evidence, never its54-case scope or application authority. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { compileHistoricalProtocolSource } from './ue-historical-protocol-source-v1.mjs'
import { historicalProtocolCatalogProgramme, readHistoricalProtocolPreimage, observeHistoricalProtocolCatalogue, verifyHistoricalProtocolContext } from './ue-historical-protocol-preimage-v1.mjs'
import { validateHistoricalOwnedContainer } from './ue-historical-qualification.mjs'
const sha = value => createHash('sha256').update(value).digest('hex')
const COHORT_SHA = 'fb7451b327a323c105e12c11b6f05e8e9de1329d2ec1391315b0a10f17479e39'
const FILE = 'enhanced-rbac.postgres.test.ts'
const VERSION = 'UE_SOURCE_QUALIFIED_ENHANCED_LIBRARY_BINDING/1'
const contexts = new WeakMap()
const ref = file => ({ path: file, sha256: sha(fs.readFileSync(file)) })
export function readEnhancedLibraryCohort(repoRoot) {
  const bytes = fs.readFileSync(new URL('./ue-historical-library-cohort-v1.json', import.meta.url))
  assert.equal(sha(bytes), COHORT_SHA)
  const value = JSON.parse(bytes)
  assert.equal(value.version, 'UE_SOURCE_QUALIFIED_ENHANCED_LIBRARY_COHORT/1')
  assert.equal(value.file, FILE); assert.equal(value.cases.length, 26)
  assert.equal(value.applicationReady, false); assert.equal(value.original54Changed, false)
  assert.equal(value.original953Changed, false); assert.equal(value.additional12Changed, false)
  assert.equal(new Set(value.cases.map(row => row.caseKeySha256)).size, 26)
  for (const row of value.cases) {
    assert.equal(row.file, FILE); assert.equal(row.caseKeySha256, sha(FILE + '\0' + row.fullName))
  }
  for (const row of value.productionInputs) assert.equal(sha(fs.readFileSync(path.join(repoRoot, row.path))), row.sha256, 'Published library source changed: ' + row.path)
  return value
}
function privateBytes(reference) {
  assert(path.isAbsolute(reference.path)); assert.match(reference.sha256, /^[a-f0-9]{64}$/)
  const stat = fs.lstatSync(reference.path); assert(stat.isFile() && (stat.mode & 0o077) === 0)
  const bytes = fs.readFileSync(reference.path); assert.equal(sha(bytes), reference.sha256)
  return bytes
}
function localOperator(url, database) {
  const parsed = new URL(url)
  assert(['postgres:', 'postgresql:'].includes(parsed.protocol)); assert.equal(parsed.hostname, '127.0.0.1')
  assert.equal(decodeURIComponent(parsed.username), 'uev2admin'); assert(parsed.password && !parsed.search && !parsed.hash)
  assert(Number(parsed.port) > 1024 && Number(parsed.port) < 65536)
  assert.equal(decodeURIComponent(parsed.pathname.slice(1)), database)
  return parsed
}
export function assertEnhancedLibraryBinding(binding, cohort, url) {
  assert.equal(binding.version, VERSION); assert.equal(binding.applicationReady, false)
  assert.equal(binding.libraryCohortId, cohort.cohortId); assert.equal(binding.caseFile, FILE)
  assert.deepEqual(binding.caseKeys, cohort.cases.map(row => row.caseKeySha256))
  assert.equal(binding.caseKeys.length, 26); assert.match(binding.database, /^ue_histlib26_[a-f0-9]{16}$/)
  assert.match(binding.validationTarget.id, /^[a-f0-9]{64}$/)
  assert.match(binding.sourceCompilerContainerId, /^[a-f0-9]{64}$/)
  assert.notEqual(binding.validationTarget.id, binding.sourceCompilerContainerId)
  const parsed = localOperator(url, binding.database)
  assert.equal(parsed.port, String(binding.validationTarget.port))
  assert.equal(binding.operatorUrl, url)
  assert.equal(binding.original54ExecutedClaimed, false)
  assert.equal(binding.canonicalApplicationAuthenticationClaimed, false)
  return binding
}
function inspectedTarget(target, url) {
  const parsed = new URL(url)
  assert.equal(String(target.port), parsed.port)
  const values = JSON.parse(execFileSync('docker', ['inspect', target.id], { encoding: 'utf8' }))
  assert.equal(values.length, 1); assert.equal(values[0].Id, target.id)
  validateHistoricalOwnedContainer(values[0], { container: target.name, port: parsed.port }, target.owner, target.image)
  return values[0]
}
async function inputs(repoRoot, sourcePreimage, sourcePublicationReceipt, qualifiedValidationParentReceipt, validationTarget) {
  const cohort = readEnhancedLibraryCohort(repoRoot)
  const publication = JSON.parse(privateBytes(sourcePublicationReceipt))
  assert.equal(publication.sourceCompilerConstructed, true); assert.equal(publication.sourcePreimagePublished, true)
  assert.equal(publication.fullSourceScopeAndIndexHeld, true); assert.equal(publication.constructorOutcome.exit, 0)
  assert.equal(publication.watchdogTerminated, false); assert.equal(publication.constructorTimedOut, false)
  assert.deepEqual(publication.artifact, sourcePreimage)
  const profile = await compileHistoricalProtocolSource(repoRoot), programme = await historicalProtocolCatalogProgramme(repoRoot)
  const bytes = privateBytes(sourcePreimage), source = readHistoricalProtocolPreimage(bytes, sourcePreimage.sha256, profile, programme)
  assert.notEqual(source.artifact.sourceCompiler.containerId, validationTarget.id)
  const parent = JSON.parse(privateBytes(qualifiedValidationParentReceipt))
  assert.equal(parent.historicalProtocolContextQualified, true); assert.equal(parent.applicationReady, false)
  assert.equal(parent.sourcePreimageSha256, sourcePreimage.sha256); assert.equal(parent.validationContainerId, validationTarget.id)
  const seeds = source.objects.filter(row => row.kind === 'historical_role_seed')
  assert.equal(seeds.length, 11, 'Exact published0076 source seed required')
  assert(seeds.every(row => row.definition.is_system_role === true && row.definition.is_active === true))
  return { cohort, source, programme, bytes }
}
/** Provision only a new sibling clone. Both independent parents must already have qualified their genuine source. */
export async function provisionEnhancedLibraryNativeContext({ repoRoot, outputDirectory, sourceOperatorUrl, validationOperatorUrl,
  sourcePreimage, sourcePublicationReceipt, qualifiedValidationParentReceipt, validationTarget }) {
  assert(path.isAbsolute(outputDirectory)); assert(!fs.existsSync(outputDirectory)); fs.mkdirSync(outputDirectory, { mode: 0o700 })
  localOperator(sourceOperatorUrl, 'ue_runtime'); localOperator(validationOperatorUrl, 'ue_runtime')
  assert.notEqual(new URL(sourceOperatorUrl).host, new URL(validationOperatorUrl).host)
  inspectedTarget(validationTarget, validationOperatorUrl)
  const prepared = await inputs(repoRoot, sourcePreimage, sourcePublicationReceipt, qualifiedValidationParentReceipt, validationTarget)
  const sourceContainer = JSON.parse(execFileSync('docker', ['inspect', prepared.source.artifact.sourceCompiler.containerId], { encoding: 'utf8' }))[0]
  validateHistoricalOwnedContainer(sourceContainer, { container: 'ue-runtime-pg-' + prepared.source.artifact.sourceCompiler.runtimeId, port: new URL(sourceOperatorUrl).port }, validationTarget.owner, prepared.source.artifact.sourceCompiler.image)
  const sourceClient = new pg.Client({ connectionString: sourceOperatorUrl }), parent = new pg.Client({ connectionString: validationOperatorUrl })
  const maintenanceUrl = new URL(validationOperatorUrl); maintenanceUrl.pathname = '/postgres'
  const maintenance = new pg.Client({ connectionString: maintenanceUrl.toString() })
  const database = 'ue_histlib26_' + randomBytes(8).toString('hex')
  let created = false, sourceOpen = false, parentOpen = false, maintenanceOpen = false
  try {
    await sourceClient.connect(); sourceOpen = true
    await parent.connect(); parentOpen = true
    await sourceClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    try { assert.deepEqual(await observeHistoricalProtocolCatalogue(sourceClient, prepared.programme), prepared.source.objects, 'SOURCE parent changed after publication') }
    finally { await sourceClient.query('ROLLBACK') }
    const parentProof = await verifyHistoricalProtocolContext(parent, { repoRoot, preimageBytes: prepared.bytes, preimageSha256: sourcePreimage.sha256, validationContainerId: validationTarget.id })
    // The verified template must have no live source connection when copied.
    await parent.end(); parentOpen = false
    await sourceClient.end(); sourceOpen = false
    await maintenance.connect(); maintenanceOpen = true
    await maintenance.query(`CREATE DATABASE ${database} TEMPLATE ue_runtime`); created = true
    const url = new URL(validationOperatorUrl); url.pathname = '/' + database
    const binding = { version: VERSION, applicationReady: false, libraryCohortId: prepared.cohort.cohortId, caseFile: FILE,
      caseKeys: prepared.cohort.cases.map(row => row.caseKeySha256), database, operatorUrl: url.toString(), validationTarget,
      sourceCompilerContainerId: prepared.source.artifact.sourceCompiler.containerId, sourcePreimage, sourcePublicationReceipt,
      qualifiedValidationParentReceipt, original54ExecutedClaimed: false, canonicalApplicationAuthenticationClaimed: false }
    assertEnhancedLibraryBinding(binding, prepared.cohort, url.toString())
    const clone = new pg.Client({ connectionString: url.toString() }); await clone.connect()
    let cloneProof
    try { cloneProof = await verifyHistoricalProtocolContext(clone, { repoRoot, preimageBytes: prepared.bytes, preimageSha256: sourcePreimage.sha256, validationContainerId: validationTarget.id }) }
    finally { await clone.end() }
    const destination = path.join(outputDirectory, 'LIBRARY_CASE_BINDING.json')
    fs.writeFileSync(destination, JSON.stringify(binding, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    const receipt = { classification: 'DISTINCT_SOURCE_QUALIFIED_LIBRARY_26_PROVISIONED_NOT_EXECUTED', sourcePreimage, sourcePublicationReceipt,
      qualifiedValidationParentReceipt, libraryCohort: ref(fileURLToPath(new URL('./ue-historical-library-cohort-v1.json', import.meta.url))),
      binding: ref(destination), parentProof, cloneProof, original54Expanded: false, additional12Expanded: false, applicationReady: false, casesExecuted: 0 }
    fs.writeFileSync(path.join(outputDirectory, 'PROVISIONING_RECEIPT.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    return { binding: ref(destination), receipt: ref(path.join(outputDirectory, 'PROVISIONING_RECEIPT.json')),
      environment: { UE_ENHANCED_LIBRARY_BINDING_PATH: destination, UE_ENHANCED_LIBRARY_BINDING_SHA256: ref(destination).sha256 } }
  } catch (error) {
    fs.writeFileSync(path.join(outputDirectory, 'FAILED_PROVISIONING.json'), JSON.stringify({ database, cloneCreated: created,
      cloneRetainedForDiagnosis: created, error: String(error), casesExecuted: 0, applicationReady: false }, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    throw error
  } finally {
    const cleanup = await Promise.allSettled([...(sourceOpen ? [sourceClient] : []), ...(parentOpen ? [parent] : []), ...(maintenanceOpen ? [maintenance] : [])].map(client => client.end()))
    const failed = cleanup.filter(row => row.status === 'rejected')
    if (failed.length) throw new AggregateError(failed.map(row => row.reason), 'Library provisioning connections did not close')
  }
}
/** Actual per-file admission; no flag, receipt absence or caller boolean creates an opaque library context. */
export async function qualifyEnhancedLibraryContext(client, { repoRoot, operatorUrl, bindingReference }) {
  const binding = JSON.parse(privateBytes(bindingReference)), cohort = readEnhancedLibraryCohort(repoRoot)
  assertEnhancedLibraryBinding(binding, cohort, operatorUrl); inspectedTarget(binding.validationTarget, operatorUrl)
  const connection = client.connectionParameters, parsed = new URL(operatorUrl)
  assert.equal(connection.host, parsed.hostname); assert.equal(String(connection.port), parsed.port)
  assert.equal(connection.database, binding.database); assert.equal(connection.user, 'uev2admin')
  const prepared = await inputs(repoRoot, binding.sourcePreimage, binding.sourcePublicationReceipt, binding.qualifiedValidationParentReceipt, binding.validationTarget)
  assert.equal(binding.sourceCompilerContainerId, prepared.source.artifact.sourceCompiler.containerId, 'Binding SOURCE identity differs from its independently published preimage')
  const proof = await verifyHistoricalProtocolContext(client, { repoRoot, preimageBytes: prepared.bytes,
    preimageSha256: binding.sourcePreimage.sha256, validationContainerId: binding.validationTarget.id })
  const context = Object.freeze({ mode: 'SOURCE_QUALIFIED_LEGACY_LIBRARY', cohort: cohort.cohortId, cases: 26, applicationReady: false })
  contexts.set(context, { binding, cohort, proof, client, repoRoot, bytes: prepared.bytes })
  return context
}
export function assertEnhancedLibraryCase(context, fullName, role) {
  const stored = contexts.get(context); assert(stored, 'Opaque admitted library context required')
  assert(stored.cohort.cases.some(row => row.fullName === fullName), 'Case is outside the fixed26 library cohort')
  assert(['union_eyes_runtime', 'union_eyes_system'].includes(role), 'Library fixture may not request an owner or application login')
  return true
}
export async function assertEnhancedLibrarySourceUnchanged(context, client) {
  const stored = contexts.get(context); assert(stored && stored.client === client)
  return verifyHistoricalProtocolContext(client, { repoRoot: stored.repoRoot, preimageBytes: stored.bytes,
    preimageSha256: stored.binding.sourcePreimage.sha256, validationContainerId: stored.binding.validationTarget.id })
}
/** Only the exact new sibling database may be cleaned; never a parent, CURRENT clone or live database. */
export async function cleanupEnhancedLibraryClone({ repoRoot, bindingReference }) {
  const binding = JSON.parse(privateBytes(bindingReference)), cohort = readEnhancedLibraryCohort(repoRoot)
  assertEnhancedLibraryBinding(binding, cohort, binding.operatorUrl); inspectedTarget(binding.validationTarget, binding.operatorUrl)
  const maintenance = new URL(binding.operatorUrl); maintenance.pathname = '/postgres'
  const client = new pg.Client({ connectionString: maintenance.toString() }); await client.connect()
  try { await client.query(`DROP DATABASE ${binding.database} WITH (FORCE)`) }
  finally { await client.end() }
}
