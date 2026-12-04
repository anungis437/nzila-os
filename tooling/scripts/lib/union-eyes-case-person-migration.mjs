/** Exact117 ownership lease. Feature SQL and its ledger row run only on the
 * genuine restricted connection; privileged bookends only manage the lease.
 * No SQL callback, role name, or alternate privileged executor is accepted. */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { assertJournalPrefix } from './union-eyes-migration-ledger.mjs'
import {
  MIGRATION_PHASE_CONTEXT_VERSION,
  readSourceVerifiedMigrationPhase,
  assertSourceVerifiedMigrationPhase,
} from './union-eyes-migration-phase-context.mjs'

export const CASE_PERSON_MIGRATION_TAG = '0117_formal_person_identity_reconciliation'
const producerPath = 'apps/union-eyes/db/auth/case-person-identity-upgrade.ts'
const callerPath = 'tooling/scripts/lib/union-eyes-case-person-migration.mjs'
export const CASE_PERSON_REQUIRED_SOURCE_PATHS = Object.freeze([
  producerPath,
  callerPath,
  'tooling/scripts/lib/union-eyes-platform-migrations.mjs',
  'tooling/scripts/run-union-eyes-drizzle-bootstrap.mjs',
  'tooling/scripts/lib/union-eyes-migration-phase-context.mjs',
  ...[
    'preimage',
    'prior-grants',
    'prior-policies',
    'current-policies',
    'forward-programme',
    'reference-phase',
  ].map((name) => `apps/union-eyes/db/auth/case-person-identity-${name}.json`),
])
const hash = (value) => createHash('sha256').update(value).digest('hex')
let sourceLoading = false
async function loadReviewedSource(repoRoot, rawSql) {
  assert(!sourceLoading, 'CASE_PERSON_MIGRATION_SOURCE_LOADER_BUSY')
  sourceLoading = true
  const old = process.env.TSX_TSCONFIG_PATH
  try {
    process.env.TSX_TSCONFIG_PATH = path.join(repoRoot, 'apps/union-eyes/tsconfig.json')
    const require = createRequire(path.join(repoRoot, 'package.json'))
    const load = require('tsx/cjs/api').require
    const source = load(
      path.join(repoRoot, 'apps/union-eyes/scripts/bootstrap-v2/source.ts'),
      import.meta.url,
    )
    const plan = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),
        'utf8',
      ),
    )
    for (const required of CASE_PERSON_REQUIRED_SOURCE_PATHS)
      assert(
        /^[a-f0-9]{64}$/.test(plan.sourceCommitments?.[required] ?? ''),
        'CASE_PERSON_MIGRATION_SOURCE_COMMITMENT_REQUIRED',
      )
    source.assertCurrentSourceCommitments(plan)
    const producer = load(path.join(repoRoot, producerPath), import.meta.url)
    const minimum = load(
      path.join(repoRoot, 'apps/union-eyes/scripts/bootstrap-v2/minimum-installer.ts'),
      import.meta.url,
    )
    const names = [
      'compileCasePersonIdentityUpgradeSql',
      'compileCasePersonIdentityPredecessorAdmissionSql',
      'compileCasePersonIdentityCurrentAdmissionSql',
      'compileCasePersonIdentityOwnerPreparationSql',
      'compileCasePersonIdentityOwnerFinalizationSql',
    ]
    assert(
      names.every((name) => typeof producer[name] === 'function'),
      'CASE_PERSON_MIGRATION_COMPLETE_SOURCE_INTERFACE_REQUIRED',
    )
    assert.equal(
      producer.CASE_PERSON_IDENTITY_PHASE_CONTEXT_VERSION,
      MIGRATION_PHASE_CONTEXT_VERSION,
      'CASE_PERSON_MIGRATION_PHASE_INTERFACE_REQUIRED',
    )
    const [main, prepare, finalize] = await Promise.all(
      [names[0], names[3], names[4]].map((name) => producer[name]()),
    )
    assert(
      [main, prepare, finalize].every((sql) => typeof sql === 'string' && sql.trim()),
      'CASE_PERSON_MIGRATION_SOURCE_PROGRAMME_REQUIRED',
    )
    assert.equal(rawSql, main, 'CASE_PERSON_MIGRATION_RAW_SOURCE_DRIFT')
    source.assertCurrentSourceCommitments(plan)
    const directory = path.join(repoRoot, 'apps/union-eyes/db/migrations-platform')
    const journal = JSON.parse(fs.readFileSync(path.join(directory, 'meta/_journal.json'), 'utf8'))
    const entries = journal.entries.map((entry) => ({
      ...entry,
      hash: hash(fs.readFileSync(path.join(directory, entry.tag + '.sql'), 'utf8')),
    }))
    const entry = entries.find((entry) => entry.tag === CASE_PERSON_MIGRATION_TAG)
    assert(
      entry &&
        entries.filter((entry) => entry.tag === CASE_PERSON_MIGRATION_TAG).length === 1 &&
        entry.hash === hash(rawSql),
      'CASE_PERSON_MIGRATION_REGISTERED_SOURCE_REQUIRED',
    )
    return {
      main,
      admission: async (alreadyApplied, phaseContext) => {
        assertSourceVerifiedMigrationPhase(phaseContext)
        const sql = await producer[alreadyApplied ? names[2] : names[1]](phaseContext)
        assert(
          typeof sql === 'string' && sql.trim(),
          'CASE_PERSON_MIGRATION_PHASE_ADMISSION_REQUIRED',
        )
        source.assertCurrentSourceCommitments(plan)
        return sql
      },
      prepare,
      finalize,
      entry,
      journal: { name: 'platform', entries },
      assertInstaller: (client) =>
        minimum.assertMinimumInstaller(client, {
          postgresMajor: 16,
          vectorRequired: minimum.currentPlanRequiresVector(plan),
        }),
      sourceDigest: hash(JSON.stringify({ main, prepare, finalize })),
    }
  } finally {
    if (old === undefined) delete process.env.TSX_TSCONFIG_PATH
    else process.env.TSX_TSCONFIG_PATH = old
    sourceLoading = false
  }
}
const endpointQuery = `SELECT current_database() AS database,current_setting('server_version_num')::integer AS version,
 inet_server_addr()::text AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,
 session_user::text AS login,current_user::text AS actor,pg_get_userbyid(d.datdba) AS owner,
 r.rolsuper,r.rolinherit,r.rolbypassrls,r.rolcanlogin,r.rolcreaterole,r.rolcreatedb,r.rolreplication
 FROM pg_roles r CROSS JOIN pg_database d WHERE r.rolname=session_user AND d.datname=current_database()`
const leaseQuery = `SELECT pg_get_userbyid(m.roleid) AS role,pg_get_userbyid(m.member) AS member,
 pg_get_userbyid(m.grantor) AS grantor,m.admin_option AS admin,m.inherit_option AS inherit,m.set_option AS set
 FROM pg_auth_members m WHERE m.roleid=(SELECT oid FROM pg_roles WHERE rolname='ue_external_read_reader')
 OR m.member=(SELECT oid FROM pg_roles WHERE rolname='ue_external_read_reader') ORDER BY role,member,grantor`
const namespaceQuery = `SELECT n.nspname AS schema,pg_get_userbyid(n.nspowner) AS owner,
 ARRAY(SELECT coalesce(r.rolname,'PUBLIC')||':'||pg_get_userbyid(a.grantor)||':'||a.privilege_type||':'||a.is_grantable::text
 FROM aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a LEFT JOIN pg_roles r ON r.oid=a.grantee ORDER BY 1) AS acl
 FROM pg_namespace n WHERE n.nspname IN('public','user_management') ORDER BY n.nspname`
const bridgeLock =
  "SELECT pg_advisory_lock(hashtextextended('ue.case-person.migration-owner-lease',0))"
const bridgeUnlock =
  "SELECT pg_advisory_unlock(hashtextextended('ue.case-person.migration-owner-lease',0))"
function ownLease(rows, operator) {
  return (
    rows.length === 1 &&
    rows[0].role === 'ue_external_read_reader' &&
    rows[0].member === 'ue_v2_owner' &&
    rows[0].grantor === operator &&
    rows[0].admin === false &&
    rows[0].inherit === false &&
    rows[0].set === true
  )
}
function safeFailure(mainCommitted, leaseCleanup, phase, mainOutcome) {
  return Object.assign(new Error(`CASE_PERSON_MIGRATION_${phase.toUpperCase()}_FAILED`), {
    mainCommitted,
    mainOutcome,
    leaseCleanup,
    phase,
  })
}
/** Only the registered raw source is executable. No caller-supplied SQL or
 * callback can run on either privileged connection. */
export async function executeCasePersonIdentityMigration({
  repoRoot,
  operatorClient,
  installerClient,
  sql,
}) {
  const programme = await loadReviewedSource(repoRoot, sql)
  assert(operatorClient !== installerClient, 'CASE_PERSON_MIGRATION_DISTINCT_CONNECTIONS_REQUIRED')
  for (const key of ['host', 'port', 'database']) {
    assert(
      operatorClient.connectionParameters?.[key] !== undefined,
      'CASE_PERSON_MIGRATION_PARSED_ENDPOINT_REQUIRED',
    )
    assert.equal(
      String(installerClient.connectionParameters?.[key]),
      String(operatorClient.connectionParameters[key]),
      'CASE_PERSON_MIGRATION_SAME_PARSED_ENDPOINT_REQUIRED',
    )
  }
  const operator = (await operatorClient.query(endpointQuery)).rows[0],
    installer = (await installerClient.query(endpointQuery)).rows[0]
  assert(operator && installer, 'CASE_PERSON_MIGRATION_CONNECTION_PROFILE_REQUIRED')
  assert(
    operator.actor === operator.login &&
      ![
        'ue_v2_owner',
        'union_eyes_runtime',
        'union_eyes_system',
        'ue_external_read_reader',
        'nzila_auth_org_authority_reader',
      ].includes(operator.login),
    'CASE_PERSON_MIGRATION_TRUSTED_OPERATOR_REQUIRED',
  )
  assert(
    installer.actor === installer.login &&
      installer.login !== operator.login &&
      installer.rolcanlogin === true &&
      [
        'rolsuper',
        'rolinherit',
        'rolbypassrls',
        'rolcreaterole',
        'rolcreatedb',
        'rolreplication',
      ].every((key) => installer[key] === false),
    'CASE_PERSON_MIGRATION_RESTRICTED_LOGIN_REQUIRED',
  )
  assert(
    installer.owner === 'ue_v2_owner' && installer.version >= 160000 && installer.version < 170000,
    'CASE_PERSON_MIGRATION_CANONICAL_DATABASE_REQUIRED',
  )
  for (const key of ['database', 'version', 'address', 'port', 'database_oid'])
    assert.deepEqual(installer[key], operator[key], 'CASE_PERSON_MIGRATION_SAME_DATABASE_REQUIRED')
  const edges = (
    await installerClient.query(
      `SELECT pg_get_userbyid(roleid) AS role,admin_option AS admin,inherit_option AS inherit,set_option AS set FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=session_user)`,
    )
  ).rows
  assert.deepEqual(
    edges,
    [{ role: 'ue_v2_owner', admin: false, inherit: false, set: true }],
    'CASE_PERSON_MIGRATION_INSTALLER_ROLE_GRAPH_REQUIRED',
  )
  let locked = false,
    prepared = false,
    preparationAttempted = false,
    transaction = false,
    mainCommitted = false,
    mainOutcome = 'not_started',
    leaseCleanup = 'not_acquired',
    phase = 'preflight'
  let failure
  let initialNamespaces
  let phaseContext, admissionSql
  try {
    await operatorClient.query(bridgeLock)
    locked = true
    initialNamespaces = (await operatorClient.query(namespaceQuery)).rows
    await assertJournalPrefix(operatorClient, programme.journal)
    phaseContext = await readSourceVerifiedMigrationPhase(operatorClient, { repoRoot })
    const applied = (
      await operatorClient.query('SELECT hash FROM drizzle.__drizzle_migrations WHERE hash=$1', [
        programme.entry.hash,
      ])
    ).rows
    assert(applied.length <= 1, 'CASE_PERSON_MIGRATION_DUPLICATE_LEDGER_REFUSED')
    const alreadyApplied = applied.length === 1
    admissionSql = await programme.admission(alreadyApplied, phaseContext)
    const initialEdges = (await operatorClient.query(leaseQuery)).rows
    assert(
      initialEdges.length === 0 || (alreadyApplied && ownLease(initialEdges, operator.login)),
      'CASE_PERSON_MIGRATION_STALE_OR_FOREIGN_LEASE_REFUSED',
    )
    // A recorded hash uses current-source admission and cleanup only, never the preserving constructor.
    await installerClient.query('BEGIN')
    transaction = true
    await installerClient.query('SET LOCAL ROLE ue_v2_owner')
    if (initialEdges.length === 0) await programme.assertInstaller(installerClient)
    await installerClient.query(admissionSql)
    await installerClient.query('ROLLBACK')
    transaction = false
    if (alreadyApplied) {
      if (initialEdges.length) {
        prepared = true
        leaseCleanup = 'pending'
      }
    } else {
      phase = 'preparation'
      preparationAttempted = true
      leaseCleanup = 'unknown'
      await operatorClient.query(programme.prepare)
      prepared = true
      leaseCleanup = 'pending'
      assert(
        ownLease((await operatorClient.query(leaseQuery)).rows, operator.login),
        'CASE_PERSON_MIGRATION_PREPARED_LEASE_DRIFT',
      )
      phase = 'main'
      await installerClient.query('BEGIN')
      transaction = true
      await installerClient.query('SET LOCAL ROLE ue_v2_owner')
      mainOutcome = 'in_transaction'
      await installerClient.query(programme.main)
      await assertJournalPrefix(installerClient, programme.journal)
      await installerClient.query(
        'INSERT INTO drizzle.__drizzle_migrations(hash,created_at) VALUES($1,$2)',
        [programme.entry.hash, programme.entry.when],
      )
      phase = 'commit'
      mainOutcome = 'unknown'
      await installerClient.query('COMMIT')
      transaction = false
      mainCommitted = true
      mainOutcome = 'committed'
    }
  } catch (error) {
    failure = error
    if (transaction) {
      try {
        await installerClient.query('ROLLBACK')
        transaction = false
        if (mainOutcome === 'in_transaction') mainOutcome = 'rolled_back'
      } catch {
        failure = safeFailure(mainCommitted, 'unknown', 'rollback', mainOutcome)
      }
    }
  } finally {
    if (preparationAttempted && !prepared) {
      try {
        const observed = (await operatorClient.query(leaseQuery)).rows
        if (observed.length === 0) leaseCleanup = 'not_acquired'
        else if (ownLease(observed, operator.login)) {
          prepared = true
          leaseCleanup = 'pending'
        } else {
          leaseCleanup = 'failed'
          failure = safeFailure(mainCommitted, leaseCleanup, 'preparation', mainOutcome)
        }
      } catch {
        leaseCleanup = 'unknown'
        failure = safeFailure(mainCommitted, leaseCleanup, 'preparation', mainOutcome)
      }
    }
    if (prepared) {
      try {
        assert(
          ownLease((await operatorClient.query(leaseQuery)).rows, operator.login),
          'CASE_PERSON_MIGRATION_CLEANUP_OWN_LEASE_REQUIRED',
        )
        await operatorClient.query(programme.finalize)
        assert.deepEqual(
          (await operatorClient.query(leaseQuery)).rows,
          [],
          'CASE_PERSON_MIGRATION_LEASE_LEFT_BEHIND',
        )
        assert.deepEqual(
          (await operatorClient.query(namespaceQuery)).rows,
          initialNamespaces,
          'CASE_PERSON_MIGRATION_NAMESPACE_ACL_DRIFT',
        )
        leaseCleanup = 'restored'
      } catch {
        leaseCleanup = 'failed'
        failure = safeFailure(mainCommitted, leaseCleanup, 'cleanup', mainOutcome)
      }
    }
    if (!transaction) {
      try {
        assert.deepEqual(
          (await operatorClient.query(endpointQuery)).rows[0],
          operator,
          'CASE_PERSON_MIGRATION_OPERATOR_PROFILE_DRIFT',
        )
        assert.deepEqual(
          (await installerClient.query(endpointQuery)).rows[0],
          installer,
          'CASE_PERSON_MIGRATION_INSTALLER_PROFILE_DRIFT',
        )
      } catch {
        failure = safeFailure(mainCommitted, leaseCleanup, 'connection_profile', mainOutcome)
      }
    }
    if (locked) {
      try {
        await operatorClient.query(bridgeUnlock)
      } catch {
        failure = safeFailure(mainCommitted, leaseCleanup, 'unlock', mainOutcome)
      }
    }
  }
  if (failure)
    throw Object.assign(safeFailure(mainCommitted, leaseCleanup, phase, mainOutcome), {
      cause: failure,
    })
  return {
    mainCommitted,
    mainOutcome,
    alreadyApplied: !mainCommitted,
    leaseCleanup,
    sourceDigest: programme.sourceDigest,
    phaseContextSha256: phaseContext.contextSha256,
    admissionSqlSha256: hash(admissionSql),
  }
}
