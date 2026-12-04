/** Minimal immutable historical script graph; no current manifest, checkout, bootstrap, or dependency installation. */
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync, mkdirSync, writeFileSync, mkdtempSync, symlinkSync, rmSync, statfsSync, realpathSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import pg from 'pg'
import { compilePublishedToolchainConfig, installPublishedToolchainLinks, assertPublishedToolchainConfig } from '../../../../../tooling/scripts/lib/ue-published-toolchain-config.mjs'
interface PublishedFile { path: string; gitBlob: string; sha256: string; bytes: number; mode: string }
interface PublishedGraph { version: string; publication: string; sourceGraphClosed: boolean; manifestEntries: number; files: PublishedFile[]; toolchainConfig: ReturnType<typeof compilePublishedToolchainConfig> }
export interface P4PublishedSource {
  readonly applicationRoot: string
  readonly graphDirectory: string
  readonly tsxCli: string
  readonly publication: string
  buildFixture(databaseUrl: string): void
  assertUnchanged(): void
  dispose(): void
}
const INPUT_SHA256 = '99fb4b200b3f289c16b1741998de38e2a487596dbacdd8d14dcb1378996b6f16'
const PUBLICATION = '3c57086c84ed81039afebc4bb0f98d99ce7ced2a'
const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
export function readP4PublishedGraph(bytes: Buffer): PublishedGraph {
  assert.equal(hash(bytes), INPUT_SHA256, 'Published P4 graph changed')
  const graph = JSON.parse(bytes.toString()) as PublishedGraph
  assert.equal(graph.version, 'UE_P4_FROZEN_PUBLISHED_SOURCE_GRAPH/1')
  assert.equal(graph.publication, PUBLICATION); assert.equal(graph.sourceGraphClosed, true); assert.equal(graph.manifestEntries, 874)
  assert.equal(graph.files.length, 37); assert.equal(new Set(graph.files.map(file => file.path)).size, 37)
  for (const file of graph.files) {
    assert(!path.isAbsolute(file.path) && !file.path.split('/').some(part => !part || part === '.' || part === '..'))
    assert.match(file.gitBlob, /^[a-f0-9]{40}$/); assert.match(file.sha256, /^[a-f0-9]{64}$/); assert.equal(file.mode, '100644')
  }
  return graph
}
/** The name nzila_os_prod below is an old attestation sentinel on this newly owned native server, never production. */
export function assertP4OwnedNativeServer(databaseUrl: string, operatorUrl: string | undefined) {
  assert(operatorUrl, 'P4 needs the actual owned native operator binding')
  const target = new URL(databaseUrl), operator = new URL(operatorUrl)
  assert(['postgres:', 'postgresql:'].includes(target.protocol) && ['postgres:', 'postgresql:'].includes(operator.protocol))
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname), 'P4 refuses nonlocal targets')
  assert(['127.0.0.1', 'localhost', '[::1]'].includes(operator.hostname), 'P4 operator must be local')
  assert.equal(target.port || '5432', operator.port || '5432'); assert.equal(target.username, operator.username)
  assert.ok(target.password && target.password === operator.password, 'P4 operator credentials differ')
  assert.match(decodeURIComponent(operator.pathname.slice(1)), /^ue_native_[A-Za-z0-9_]+$/)
  assert(!target.search && !target.hash)
}
/** Loopback host aliases alone do not prove server ownership. Compare actual server identities before any database write. */
export async function assertP4OwnedNativeDatabaseIdentity(databaseUrl: string, operatorUrl: string | undefined): Promise<void> {
  assertP4OwnedNativeServer(databaseUrl, operatorUrl)
  const clients = [databaseUrl, operatorUrl!].map(connectionString => new pg.Client({ connectionString, ssl: false }))
  const connected = new Set<pg.Client>(), transactions = new Set<pg.Client>()
  let primaryFailure: unknown
  try {
    for (const client of clients) { await client.connect(); connected.add(client); await client.query('BEGIN READ ONLY'); transactions.add(client) }
    const identities: string[] = []
    for (const client of clients) {
      const rows = (await client.query<{ identity: string }>('SELECT system_identifier::text AS identity FROM pg_control_system()')).rows
      assert.equal(rows.length, 1); assert.match(rows[0].identity, /^[0-9]+$/); identities.push(rows[0].identity)
    }
    assert.equal(identities[0], identities[1], 'P4 scratch and owned native operator are different actual servers')
  } catch (error) { primaryFailure = error; throw error } finally {
    // Never enqueue a query on a client whose connection failed: that could wait indefinitely.
    const results = await Promise.allSettled([...connected].map(async client => { try { if (transactions.has(client)) await client.query('ROLLBACK') } finally { await client.end() } }))
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected').map(result => result.reason)
    if (failures.length) throw new AggregateError(primaryFailure ? [primaryFailure, ...failures] : failures, 'P4 identity probe cleanup failed', { cause: primaryFailure })
  }
}
export function materializeP4PublishedSource(repoRoot: string): P4PublishedSource {
  const input = readFileSync(path.join(__dirname, 'p4-round58-published-source-v1.json'))
  const graph = readP4PublishedGraph(input), capacity = statfsSync(repoRoot)
  assert(capacity.bavail * capacity.bsize >= 4 * 1024 ** 3, 'Published source materialization needs4GiB; full native8GiB guard unchanged')
  const git = (args: string[]) => execFileSync('git', args, { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } })
  assert.equal(git(['rev-parse', PUBLICATION + '^{commit}']).toString().trim(), PUBLICATION)
  const taskRequire = createRequire(path.join(repoRoot, 'package.json')), tsxCli = taskRequire.resolve('tsx/cli')
  const nonce = randomBytes(16).toString('hex'), directory = realpathSync(mkdtempSync(path.join(tmpdir(), 'ue-p4-published-')))
  const marker = path.join(directory, 'OWNER.json'), owner = JSON.stringify({ nonce, directory, publication: PUBLICATION })
  writeFileSync(marker, owner, { flag: 'wx', mode: 0o600 })
  const applicationRoot = path.join(directory, 'apps/union-eyes')
  const cleanup = () => {
    assert.equal(realpathSync(directory), directory); assert.equal(readFileSync(marker, 'utf8'), owner)
    assert(path.basename(directory).startsWith('ue-p4-published-'))
    rmSync(directory, { recursive: true })
  }
  try {
    for (const file of graph.files) {
      const tree = git(['ls-tree', PUBLICATION, '--', file.path]).toString().trim()
      assert.equal(tree, `${file.mode} blob ${file.gitBlob}\t${file.path}`)
      const bytes = git(['cat-file', 'blob', file.gitBlob])
      assert.equal(bytes.length, file.bytes); assert.equal(hash(bytes), file.sha256)
      const destination = path.join(directory, file.path); mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 })
      writeFileSync(destination, bytes, { flag: 'wx', mode: 0o600 })
    }
    const toolchainConfig = compilePublishedToolchainConfig({ entries: new Map(graph.files.map(file => [file.path, { mode: file.mode }])), read: (name: string) => readFileSync(path.join(directory, name)) })
    assert.deepEqual(toolchainConfig, graph.toolchainConfig, 'Published P4 config closure changed')
    symlinkSync(path.join(repoRoot, 'node_modules'), path.join(directory, 'node_modules'), 'dir')
    installPublishedToolchainLinks(directory, toolchainConfig); assertPublishedToolchainConfig(directory, toolchainConfig)
    return Object.freeze({ applicationRoot, graphDirectory: directory, tsxCli, publication: PUBLICATION, dispose: cleanup,
      assertUnchanged() {
        assertPublishedToolchainConfig(directory, toolchainConfig)
        for (const file of graph.files) {
          const copied = path.join(directory, file.path)
          assert(lstatSync(copied).isFile()); assert.equal(hash(readFileSync(copied)), file.sha256, 'Published P4 source changed during execution: ' + file.path)
        }
      },
      buildFixture(databaseUrl: string) {
        assertP4OwnedNativeServer(databaseUrl, process.env.UE_NATIVE_OPERATOR_URL)
        const entry = path.join(directory, 'BUILD_FIXTURE.cts')
        const body = `const postgres=require('postgres');const source=require('./apps/union-eyes/scripts/rls-enforcement/p4-disposable-fixture.ts');async function main(){const sql=postgres(process.env.UE_P4_PUBLISHED_FIXTURE_URL,{ssl:false,max:1,prepare:false});try{await source.buildP4DisposableFixture(sql)}finally{await sql.end({timeout:2})}}main().catch(error=>{console.error(error);process.exitCode=1});\n`
        writeFileSync(entry, body, { flag: 'wx', mode: 0o600 })
        execFileSync(process.execPath, [tsxCli, entry], { cwd: directory, env: { ...process.env, UE_P4_PUBLISHED_FIXTURE_URL: databaseUrl, TSX_TSCONFIG_PATH: path.join(applicationRoot, 'tsconfig.json') }, stdio: 'pipe', maxBuffer: 8 * 1024 * 1024 })
      },
    })
  } catch (error) { cleanup(); throw error }
}
