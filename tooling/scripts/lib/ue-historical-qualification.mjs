/** One fixed disposable migration-history context; never serving authority. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { hasOwnedContainerLabels } from './ue-disposable-container-ownership.mjs'

export const HISTORICAL_PREFIX_ID = 'platform0103-scoped0077'
export const HISTORICAL_PLATFORM_THROUGH = '0103_member_history_integrity'
export const HISTORICAL_SCOPED_THROUGH = '0077_member_history_integrity_rls_closure'
export const HISTORICAL_CONTRACT_SHA256 = '04799e960c0feeaf12afb7462cf856eff4bd2d64762fbe46dc31b6d0e5fcb638'
export const HISTORICAL_SOURCE_SCHEMA_CONTRACT_VERSION = 'UE_HISTORICAL_SOURCE_SCHEMA_CONTRACT/1'
export const HISTORICAL_SOURCE_COMPATIBILITY_VERSION = 'UE_HISTORICAL_SOURCE_SCHEMA_COMPATIBILITY/1'
/** The migration surfaces whose journal prefix builds the historical database, in ledger order. */
export const HISTORICAL_PREFIX_SURFACES = Object.freeze([
  Object.freeze({ name: 'platform', directory: 'apps/union-eyes/db/migrations-platform', through: HISTORICAL_PLATFORM_THROUGH }),
  Object.freeze({ name: 'scoped', directory: 'apps/union-eyes/db/migrations-cache', through: HISTORICAL_SCOPED_THROUGH }),
])
/** Reads exact bytes from a commit or, for WORKTREE, the checkout that actually built the historical database. */
export const HISTORICAL_WORKTREE = 'WORKTREE'
export function historicalSourceReader(repoRoot) {
  const git = (args) =>
    spawnSync('git', ['-c', 'core.fsmonitor=false', ...args], {
      cwd: repoRoot,
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    })
  return Object.freeze({
    candidate() {
      const result = git(['rev-parse', 'HEAD'])
      assert.equal(result.status, 0, 'Candidate source commit is unreadable')
      return result.stdout.toString().trim()
    },
    commit(ref) {
      const result = git(['rev-parse', '--verify', '--quiet', ref + '^{commit}'])
      return result.status === 0 ? result.stdout.toString().trim() : null
    },
    isAncestor(ancestor, descendant) {
      const result = git(['merge-base', '--is-ancestor', ancestor, descendant])
      assert.ok(result.status === 0 || result.status === 1, 'Ancestry of ' + ancestor + ' is undeterminable')
      return result.status === 0
    },
    list(ref, directory) {
      const result = git(['ls-tree', '--name-only', ref, directory + '/'])
      assert.equal(result.status, 0, 'Publication directory is unreadable: ' + directory)
      return result.stdout.toString().split('\n').filter(Boolean).map((name) => path.posix.basename(name))
    },
    read(ref, file) {
      if (ref === HISTORICAL_WORKTREE) {
        const absolute = path.join(repoRoot, file)
        return fs.existsSync(absolute) ? fs.readFileSync(absolute) : null
      }
      const result = git(['cat-file', 'blob', ref + ':' + file])
      return result.status === 0 ? result.stdout : null
    },
  })
}
const refuse = (reason) => {
  throw new Error('HISTORICAL_SOURCE_SCHEMA_INCOMPATIBLE: ' + reason)
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
function journalPrefix(reader, ref, surface, label) {
  const bytes = reader.read(ref, surface.directory + '/meta/_journal.json')
  if (!bytes) refuse(label + ' has no ' + surface.name + ' journal')
  const tags = (JSON.parse(bytes).entries ?? []).map((entry) => entry.tag)
  const end = tags.indexOf(surface.through)
  if (end < 0) refuse(label + ' ' + surface.name + ' journal does not contain the declared boundary ' + surface.through)
  return tags.slice(0, end + 1)
}
/** Deterministic refusal of any source/declaration pairing whose declaration publication is not the source that
 * the candidate's historical prefix database represents. Runs before any database is cloned or measured. */
export function assertHistoricalSourceSchemaCompatibility(contract, reader) {
  assert.equal(contract?.version, HISTORICAL_SOURCE_SCHEMA_CONTRACT_VERSION, 'Explicit source-to-schema contract required')
  assert.equal(contract.prefix?.id, HISTORICAL_PREFIX_ID, 'Contract prefix differs from the fixed historical prefix')
  assert.equal(contract.prefix.platformThrough, HISTORICAL_PLATFORM_THROUGH)
  assert.equal(contract.prefix.scopedThrough, HISTORICAL_SCOPED_THROUGH)
  const publication = contract.sourcePublication
  assert.match(publication ?? '', /^[a-f0-9]{40}$/, 'Contract source publication must be an exact commit')
  if (contract.declarationPublication !== null)
    assert.equal(contract.declarationPublication, publication, 'Declarations must come from the source publication itself')
  if (reader.commit(publication) !== publication) refuse('publication ' + publication + ' is not an available commit')
  const candidate = reader.candidate()
  if (!reader.isAncestor(publication, candidate))
    refuse('publication ' + publication + ' is not an ancestor of candidate ' + candidate)
  const surfaces = HISTORICAL_PREFIX_SURFACES.map((surface) => {
    const published = journalPrefix(reader, publication, surface, 'publication ' + publication),
      current = journalPrefix(reader, HISTORICAL_WORKTREE, surface, 'candidate ' + candidate)
    if (published.join('\n') !== current.join('\n'))
      refuse(surface.name + ' journal prefix through ' + surface.through + ' differs between publication and candidate')
    if (published.length !== contract.prefix[surface.name + 'Entries'])
      refuse(surface.name + ' prefix has ' + published.length + ' entries; the contract declares ' + contract.prefix[surface.name + 'Entries'])
    const entries = published.map((tag) => {
      const file = surface.directory + '/' + tag + '.sql',
        a = reader.read(publication, file),
        b = reader.read(HISTORICAL_WORKTREE, file)
      if (!a || !b) refuse('prefix migration ' + file + ' is absent from ' + (a ? 'the candidate' : 'the publication'))
      if (sha256(a) !== sha256(b)) refuse('prefix migration ' + file + ' bytes differ between publication and candidate')
      return { tag, sha256: sha256(a) }
    })
    return { name: surface.name, through: surface.through, entries: entries.length, digest: sha256(JSON.stringify(entries)) }
  })
  const bootstrapInputs = (contract.prefix.bootstrapInputs ?? []).map((file) => {
    const a = reader.read(publication, file),
      b = reader.read(HISTORICAL_WORKTREE, file)
    if (!a || !b || sha256(a) !== sha256(b)) refuse('legacy bootstrap input ' + file + ' differs between publication and candidate')
    return { path: file, sha256: sha256(a) }
  })
  return Object.freeze({
    version: HISTORICAL_SOURCE_COMPATIBILITY_VERSION,
    sourcePublication: publication,
    declarationPublication: contract.declarationPublication,
    candidate,
    publicationIsAncestor: true,
    prefixId: HISTORICAL_PREFIX_ID,
    surfaces,
    bootstrapInputs,
    compatible: true,
  })
}

export const CANONICAL_RECEIPT_PRESENCE_SQL = "SELECT EXISTS(SELECT FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid WHERE n.nspname='public' AND c.relname='ue_v2_bootstrap_receipt' AND c.relkind='r') AS present"

export function historicalQualificationOptions(env, databaseUrl) {
  if (!env.UE_HISTORICAL_QUALIFICATION_PREFIX) return null
  assert.equal(env.UE_HISTORICAL_QUALIFICATION_PREFIX, HISTORICAL_PREFIX_ID, 'Unknown historical qualification prefix')
  assert.equal(env.QA_TEST_ENV, 'true', 'Historical qualification requires owned QA')
  assert.equal(env.UE_ENVIRONMENT, 'local', 'Historical qualification is local only')
  assert.equal(env.NODE_ENV, 'development', 'Historical qualification cannot serve a production build')
  assert.equal(env.UE_CANONICAL_BOOTSTRAP_V2, '0', 'Historical qualification cannot be canonical mode')
  assert.ok(!env.UE_DB_RESTORE_SNAPSHOT_URL && env.UE_LINEAGE_REPLAY_OVERRIDE !== '1', 'Historical qualification cannot restore or replay frozen lineage')
  const url = new URL(databaseUrl)
  assert.ok(['postgres:', 'postgresql:'].includes(url.protocol))
  assert.equal(url.hostname, '127.0.0.1', 'Historical qualification requires IPv4 loopback')
  assert.equal(url.pathname, '/ue_runtime', 'Historical qualification uses only the owned legacy QA database')
  assert.equal(url.username, 'uev2admin', 'Historical qualification uses the owned QA operator')
  assert.ok(url.password && !url.search && !url.hash)
  const state = path.resolve(env.UE_RUNTIME_STATE_DIR ?? '')
  const id = path.basename(state)
  assert.match(id, /^hist-[a-z0-9-]{1,26}$/, 'Historical qualification needs a named historical runtime')
  return { id, state, port: url.port || '5432', container: 'ue-runtime-pg-' + id }
}

export function validateHistoricalOwnedContainer(actual, context, owner, expectedImage) {
  assert.equal(actual.Name, '/' + context.container, 'Historical container name differs')
  assert.equal(actual.State?.Running, true, 'Historical container is not running')
  assert.ok(hasOwnedContainerLabels(actual.Config?.Labels, owner), 'Historical Docker owner differs')
  assert.equal(actual.Config?.Image, expectedImage, 'Historical PostgreSQL image differs')
  assert.match(expectedImage, /@sha256:[a-f0-9]{64}$/, 'Historical image must be pinned')
  assert.deepEqual(actual.NetworkSettings?.Ports?.['5432/tcp'], [{ HostIp: '127.0.0.1', HostPort: context.port }], 'Historical Docker binding differs')
}

/** Must run before any canonical replay, extension, schema, grant or ledger write. */
export async function assertHistoricalQualificationTarget(client, { repoRoot, env, databaseUrl }) {
  const context = historicalQualificationOptions(env, databaseUrl)
  if (!context) return null
  const expectedState = path.join(repoRoot, '.ue-runtime', 'runs', context.id)
  assert.equal(context.state, expectedState, 'Historical state is not owned by this checkout')
  assert.equal(fs.realpathSync(context.state), context.state, 'Historical state cannot be a symlink')
  const owner = fs.readFileSync(path.join(repoRoot, '.ue-runtime/runtime-owner.txt'), 'utf8').trim()
  const inspected = spawnSync('docker', ['inspect', context.container], { encoding: 'utf8' })
  assert.equal(inspected.status, 0, 'Historical container inspection failed')
  const values = JSON.parse(inspected.stdout)
  assert.equal(values.length, 1)
  const { nativePostgres16Image } = await import('../../../apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts')
  validateHistoricalOwnedContainer(values[0], context, owner, nativePostgres16Image())
  const presence = (await client.query(CANONICAL_RECEIPT_PRESENCE_SQL)).rows
  assert.deepEqual(presence, [{ present: false }], 'Historical prefix refuses canonical target before replay')
  const contractPath = path.join(repoRoot, 'apps/union-eyes/lib/operations/catalog-authority-contract.json')
  const bytes = fs.readFileSync(contractPath)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), HISTORICAL_CONTRACT_SHA256, 'Published historical grant contract changed')
  return { id: HISTORICAL_PREFIX_ID, platformThrough: HISTORICAL_PLATFORM_THROUGH, scopedThrough: HISTORICAL_SCOPED_THROUGH, historicalContractSha256: HISTORICAL_CONTRACT_SHA256, canonicalTarget: false }
}

/** The fixed prefix first constructs its source authority envelope. Complete protocol context
 * requires a separately source-produced immutable preimage; no54-test claim is made here. */
export async function activateHistoricalQualificationPrivileges(client, { repoRoot }) {
  const { compileHistoricalProtocolSource, planHistoricalProtocolPrivileges } = await import('./ue-historical-protocol-source-v1.mjs')
  const { admissionQueries, historicalProtocolQueries, assessHistoricalProtocolAdmission } = await import('./ue-historical-protocol-admission-v1.mjs')
  await assertExactHistoricalQualificationPrefix(client, { repoRoot })
  const profile = await compileHistoricalProtocolSource(repoRoot)
  const observe = async () => {
    const snapshots = {}
    for (const query of [...admissionQueries, ...historicalProtocolQueries]) snapshots[query.name] = (await client.query(query.sql)).rows
    return snapshots
  }
  const before = await observe()
  const tables = (before.relations ?? []).filter(row => row.schema_name === 'public').map(row => row.table_name)
  const { statements } = await planHistoricalProtocolPrivileges(profile, tables, repoRoot)
  const planned = structuredClone(before)
  const entries = new Map(profile.contract.payload.entries.map(entry => [entry.table, entry]))
  for (const row of planned.relations ?? []) if (row.schema_name === 'public') {
    row.runtime = entries.get(row.table_name)?.runtime ?? []
    row.system = entries.get(row.table_name)?.system ?? []
  }
  const preflight = assessHistoricalProtocolAdmission(profile, planned, 'HISTORICAL_SOURCE_PLANNED_STRUCTURAL_PREFLIGHT_NOT_ACTUAL_ACL')
  assert.equal(preflight.ok, true, 'Historical source authority prerequisites differ: ' + preflight.violations.join('; '))
  await client.query('BEGIN')
  let actual
  try {
    for (const statement of statements) await client.query(statement)
    actual = assessHistoricalProtocolAdmission(profile, await observe(), 'ACTUAL_HISTORICAL_SOURCE_AUTHORITY_ENVELOPE')
    assert.equal(actual.ok, true, 'Actual historical source authority differs: ' + actual.violations.join('; '))
    const after = await compileHistoricalProtocolSource(repoRoot)
    assert.equal(after.contract.digest, profile.contract.digest)
    await assertExactHistoricalQualificationPrefix(client, { repoRoot })
    await client.query('COMMIT')
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  }
  return { applied:true, schemaMigrationComplete:false, historicalPrefixConstructed:true,
    historicalSourceAuthorityVerified:true, historicalProtocolContextQualified:false,
    originalCohortQualification:'NOT_EXECUTED', sourcePolicyPreimagePrerequisites:actual.sourcePolicyPreimagePrerequisites,
    sourceDefinitionSha256:profile.definitionSha256, authorityOverlayDigest:profile.contract.digest,
    historicalContractSha256:HISTORICAL_CONTRACT_SHA256, historicalSourceEntries:953,
    securityPolicyVerified:false, runtimePrivilegesVerified:true, currentSourceSecurityInstalled:false, applicationReady:false }
}

/** Exact source prefix and base-role assertions are independent of the environment flag. */
export async function assertExactHistoricalQualificationPrefix(client, { repoRoot }) {
  const { platformLedgerJournal } = await import('./union-eyes-platform-migrations.mjs')
  const { scopedLedgerJournal } = await import('./union-eyes-scoped-migrations.mjs')
  const { assertMigrationLedgerIntegrity, readLedgerRows, ledgerDigest } = await import('./union-eyes-migration-ledger.mjs')
  const journals = [
    platformLedgerJournal({ journalPath: path.join(repoRoot, 'apps/union-eyes/db/migrations-platform/meta/_journal.json'), migrationsDir: path.join(repoRoot, 'apps/union-eyes/db/migrations-platform') }),
    scopedLedgerJournal({ journalPath: path.join(repoRoot, 'apps/union-eyes/db/migrations-cache/meta/_journal.json'), migrationsDir: path.join(repoRoot, 'apps/union-eyes/db/migrations-cache') }),
  ]
  await assertMigrationLedgerIntegrity(client, { journals, useAttestation: false })
  const rows = await readLedgerRows(client)
  const expected = journals.map((journal, index) => {
    const tag = index === 0 ? HISTORICAL_PLATFORM_THROUGH : HISTORICAL_SCOPED_THROUGH
    const end = journal.entries.findIndex(entry => entry.tag === tag)
    assert.ok(end >= 0, 'Historical source boundary is absent')
    return { name: journal.name, entries: journal.entries.slice(0, end + 1) }
  })
  assert.equal(rows.length, expected.reduce((count, journal) => count + journal.entries.length, 0), 'Historical ledger does not end at exact declared boundaries')
  for (const journal of expected) {
    const source = new Set(journal.entries.map(entry => entry.hash))
    assert.deepEqual(rows.filter(row => source.has(row.hash)).map(row => row.hash), journal.entries.map(entry => entry.hash), 'Historical source prefix differs: ' + journal.name)
  }
  const roles = (await client.query("SELECT rolname,rolsuper,rolcanlogin,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole,rolreplication FROM pg_catalog.pg_roles WHERE rolname=ANY(ARRAY['union_eyes_runtime','union_eyes_system']) ORDER BY rolname")).rows
  assert.deepEqual(roles, ['union_eyes_runtime', 'union_eyes_system'].map(rolname => ({ rolname, rolsuper: false, rolcanlogin: false, rolbypassrls: false, rolinherit: true, rolcreatedb: false, rolcreaterole: false, rolreplication: false })), 'Historical role attributes differ from QA baseline source')
  const edges = (await client.query("SELECT member.rolname AS member,parent.rolname AS parent FROM pg_auth_members m JOIN pg_roles member ON member.oid=m.member JOIN pg_roles parent ON parent.oid=m.roleid WHERE member.rolname=ANY(ARRAY['union_eyes_runtime','union_eyes_system']) OR parent.rolname=ANY(ARRAY['union_eyes_runtime','union_eyes_system'])")).rows
  assert.deepEqual(edges, [], 'Historical application role graph has unissued edges')
  assert.deepEqual((await client.query(CANONICAL_RECEIPT_PRESENCE_SQL)).rows, [{ present: false }])
  return { id: HISTORICAL_PREFIX_ID, historicalContractSha256: HISTORICAL_CONTRACT_SHA256, ledgerRows: rows.length, ledgerDigest: ledgerDigest(rows), platformRows: expected[0].entries.length, scopedRows: expected[1].entries.length, roleProfileVerified: true, currentCanonicalReceiptAbsent: true, applicationReady: false }
}
