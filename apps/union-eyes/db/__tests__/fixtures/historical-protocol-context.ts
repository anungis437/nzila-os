/** Explicit source-qualified migration context; never application authentication. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import type pg from 'pg'

export interface HistoricalColumnGrant { schema: string; table: string; role: string; privilege: string; columns: string[] }
interface BoundFile { path: string; sha256: string }
export interface HistoricalCaseProfile {
  version: 'UE_SOURCE_QUALIFIED_HISTORICAL_CASE_BINDING/1'
  caseFile: string
  cloneDatabase: string
  sourcePreimage: BoundFile
  sourcePublicationReceipt: BoundFile
  qualifiedParentReceipt: BoundFile
  target: { id: string; name: string; port: number; image: string; owner: string }
  applicationReady: false
}
const sourceFiles = new Set(['platform-0070-0071.postgres.test.ts','platform-0072-0074.postgres.test.ts',
  'platform-0075-0076.postgres.test.ts','platform-0077.postgres.test.ts','platform-0089.postgres.test.ts','reachable-stub-shape-2.postgres.test.ts'])
const object = (value: unknown): Record<string, unknown> => {
  assert.ok(value && typeof value === 'object' && !Array.isArray(value), 'Historical context object required')
  return value as Record<string, unknown>
}
const boundFile = (value: unknown): BoundFile => {
  const file = object(value)
  assert.ok(typeof file.path === 'string' && path.isAbsolute(file.path))
  assert.ok(typeof file.sha256 === 'string' && /^[a-f0-9]{64}$/.test(file.sha256))
  return { path: file.path, sha256: file.sha256 }
}
/** Pure binding checks do not establish prefix or policy qualification. */
export function assertHistoricalCaseProfile(value: unknown, expectedFile: string, connection: unknown): HistoricalCaseProfile {
  assert.ok(sourceFiles.has(expectedFile), 'Only the fixed original six files may consume this context')
  const profile = object(value), target = object(profile.target), parameters = object(connection)
  assert.equal(profile.version, 'UE_SOURCE_QUALIFIED_HISTORICAL_CASE_BINDING/1')
  assert.equal(profile.caseFile, expectedFile)
  assert.equal(profile.applicationReady, false)
  assert.ok(typeof profile.cloneDatabase === 'string' && /^ue_hist54_[a-f0-9]{12}_[0-5]$/.test(profile.cloneDatabase))
  assert.ok(typeof target.id === 'string' && /^[a-f0-9]{64}$/.test(target.id))
  assert.ok(typeof target.name === 'string' && /^ue-runtime-pg-hist-val-[a-z0-9-]+$/.test(target.name))
  assert.ok(typeof target.owner === 'string' && /^[a-f0-9]{32}$/.test(target.owner))
  assert.ok(typeof target.image === 'string' && /@sha256:[a-f0-9]{64}$/.test(target.image))
  assert.ok(typeof target.port === 'number' && Number.isInteger(target.port) && target.port > 1024 && target.port < 65536)
  assert.equal(parameters.host, '127.0.0.1')
  assert.equal(String(parameters.port), String(target.port))
  assert.equal(parameters.user, 'uev2admin')
  assert.equal(parameters.database, profile.cloneDatabase)
  return { version: 'UE_SOURCE_QUALIFIED_HISTORICAL_CASE_BINDING/1', caseFile: expectedFile, cloneDatabase: profile.cloneDatabase,
    sourcePreimage: boundFile(profile.sourcePreimage), sourcePublicationReceipt: boundFile(profile.sourcePublicationReceipt),
    qualifiedParentReceipt: boundFile(profile.qualifiedParentReceipt), target: { id: target.id, name: target.name,
      port: target.port, image: target.image, owner: target.owner }, applicationReady: false }
}
const readBound = (file: BoundFile): Buffer => {
  assert.ok(fs.lstatSync(file.path).isFile(), 'Historical context must be a regular private artifact')
  assert.equal(fs.statSync(file.path).mode & 0o077, 0, 'Historical case binding must remain private')
  const bytes = fs.readFileSync(file.path)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, 'Historical context artifact changed')
  return bytes
}
const grantsFromSource = (value: unknown): HistoricalColumnGrant[] => {
  assert.ok(Array.isArray(value))
  return value.map((row: unknown) => {
    const grant = object(row)
    for (const key of ['schema','table','role']) assert.ok(typeof grant[key] === 'string' && /^[a-z_][a-z0-9_]*$/.test(grant[key] as string))
    assert.ok(typeof grant.privilege === 'string' && ['SELECT','INSERT','UPDATE','REFERENCES'].includes(grant.privilege))
    assert.ok(Array.isArray(grant.columns) && grant.columns.length > 0 && grant.columns.every(column => typeof column === 'string' && /^[a-z_][a-z0-9_]*$/.test(column)))
    assert.equal(new Set(grant.columns).size, grant.columns.length)
    return { schema: grant.schema as string, table: grant.table as string, role: grant.role as string,
      privilege: grant.privilege, columns: [...grant.columns] as string[] }
  })
}
/** A mode flag only selects verification; it cannot certify a context or infer it from errors. */
export async function verifyHistoricalCaseContext(client: pg.Client, expectedFile: string): Promise<null | { approvedColumnGrants: HistoricalColumnGrant[]; sourcePreimageSha256: string }> {
  if (process.env.UE_CANONICAL_BOOTSTRAP_V2 === '1') {
    assert.ok(!process.env.UE_HISTORICAL_CASE_PROFILE_PATH && !process.env.UE_HISTORICAL_CASE_PROFILE_SHA256)
    const result = await client.query("SELECT EXISTS(SELECT FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid WHERE n.nspname='public' AND c.relname='ue_v2_bootstrap_receipt' AND c.relkind='r') AS present")
    assert.deepEqual(result.rows, [{ present: true }], 'Explicit current assertions require the canonical receipt')
    return null
  }
  assert.equal(process.env.UE_CANONICAL_BOOTSTRAP_V2, '0', 'Explicit verified context selection required')
  const file = boundFile({ path: process.env.UE_HISTORICAL_CASE_PROFILE_PATH, sha256: process.env.UE_HISTORICAL_CASE_PROFILE_SHA256 })
  const profile = assertHistoricalCaseProfile(JSON.parse(readBound(file).toString()), expectedFile, Reflect.get(client, 'connectionParameters'))
  const sourceBytes = readBound(profile.sourcePreimage)
  const publication = object(JSON.parse(readBound(profile.sourcePublicationReceipt).toString()))
  assert.equal(publication.sourceCompilerConstructed, true)
  assert.equal(publication.sourcePreimagePublished, true)
  assert.equal(publication.fullSourceScopeAndIndexHeld, true)
  assert.equal(object(publication.constructorOutcome).exit, 0)
  assert.equal(publication.watchdogTerminated, false)
  assert.equal(publication.constructorTimedOut, false)
  assert.deepEqual(boundFile(publication.artifact), profile.sourcePreimage)
  const parent = object(JSON.parse(readBound(profile.qualifiedParentReceipt).toString()))
  assert.equal(parent.historicalProtocolContextQualified, true)
  assert.equal(parent.sourcePreimageSha256, profile.sourcePreimage.sha256)
  assert.equal(parent.validationContainerId, profile.target.id)
  assert.equal(parent.applicationReady, false)
  const root = path.resolve(__dirname, '../../../../..')
  const helper = await import(pathToFileURL(path.join(root, 'tooling/scripts/lib/ue-historical-qualification.mjs')).href)
  const actual = JSON.parse(execFileSync('docker', ['inspect', profile.target.id], { encoding: 'utf8' }))[0]
  assert.equal(actual.Id, profile.target.id)
  assert.equal(fs.readFileSync(path.join(root, '.ue-runtime/runtime-owner.txt'), 'utf8').trim(), profile.target.owner)
  helper.validateHistoricalOwnedContainer(actual, { container: profile.target.name, port: String(profile.target.port) }, profile.target.owner, profile.target.image)
  const api = await import(pathToFileURL(path.join(root, 'tooling/scripts/lib/ue-historical-protocol-preimage-v1.mjs')).href)
  const qualified = await api.verifyHistoricalProtocolContext(client, { repoRoot: root, preimageBytes: sourceBytes,
    preimageSha256: profile.sourcePreimage.sha256, validationContainerId: actual.Id })
  assert.equal(qualified.historicalProtocolContextQualified, true)
  assert.equal(qualified.applicationReady, false)
  const source = await import(pathToFileURL(path.join(root, 'tooling/scripts/lib/ue-historical-protocol-source-v1.mjs')).href)
  const projection = await source.compileHistoricalProtocolSource(root)
  assert.ok(projection.cohort.files.includes(expectedFile))
  return { approvedColumnGrants: grantsFromSource(projection.contract.payload.approvedColumnGrants), sourcePreimageSha256: profile.sourcePreimage.sha256 }
}
