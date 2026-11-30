/** Synthetic transport/control port. This does not qualify117 source or a real
 * database; the final genuine installer/registered-prefix rehearsal is separate. */
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import {
  CASE_PERSON_MIGRATION_TAG,
  CASE_PERSON_REQUIRED_SOURCE_PATHS,
  executeCasePersonIdentityMigration,
} from './union-eyes-case-person-migration.mjs'
import { applyPlatformMigrations } from './union-eyes-platform-migrations.mjs'
const realRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const sha = (value) => createHash('sha256').update(value).digest('hex')
const raw = 'DO $fixture$ BEGIN PERFORM 1; END $fixture$;'
const goodEdge = {
  role: 'ue_external_read_reader',
  member: 'ue_v2_owner',
  grantor: 'trusted_operator',
  admin: false,
  inherit: false,
  set: true,
}
function fixture({ unsupportedPhase = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ue-platform-caller-control-'))
  const put = (name, value) => {
    const p = path.join(root, name)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, value)
  }
  put('package.json', '{"private":true}')
  fs.symlinkSync(path.join(realRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir')
  put('apps/union-eyes/tsconfig.json', '{"compilerOptions":{"module":"commonjs"}}')
  const producer = 'apps/union-eyes/db/auth/case-person-identity-upgrade.ts'
  put(
    producer,
    `module.exports={CASE_PERSON_IDENTITY_PHASE_CONTEXT_VERSION:'UE_SOURCE_VERIFIED_MIGRATION_PHASE/1',compileCasePersonIdentityUpgradeSql:async()=>${JSON.stringify(raw)},compileCasePersonIdentityPredecessorAdmissionSql:async phase=>{if(!phase?.contextSha256)throw Error('phase missing');if(${unsupportedPhase})throw Error('FIXTURE_UNSUPPORTED_SOURCE_PHASE');return 'FIXTURE_PREDECESSOR'},compileCasePersonIdentityCurrentAdmissionSql:async phase=>{if(!phase?.contextSha256)throw Error('phase missing');if(${unsupportedPhase})throw Error('FIXTURE_UNSUPPORTED_SOURCE_PHASE');return 'FIXTURE_CURRENT'},compileCasePersonIdentityOwnerPreparationSql:()=> 'FIXTURE_PREPARE',compileCasePersonIdentityOwnerFinalizationSql:()=> 'FIXTURE_FINALIZE'};`,
  )
  put(
    'apps/union-eyes/scripts/bootstrap-v2/source.ts',
    `const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');module.exports.assertCurrentSourceCommitments=plan=>{for(const[p,h]of Object.entries(plan.sourceCommitments))if(crypto.createHash('sha256').update(fs.readFileSync(path.join(${JSON.stringify(root)},p))).digest('hex')!==h)throw Error('FIXTURE_SOURCE_DRIFT')};`,
  )
  put(
    'apps/union-eyes/scripts/bootstrap-v2/minimum-installer.ts',
    `module.exports={assertMinimumInstaller:async c=>c.query('FIXTURE_MINIMUM'),currentPlanRequiresVector:()=>false}`,
  )
  put('tooling/scripts/lib/union-eyes-case-person-migration.mjs', '// exact control fixture caller')
  put('tooling/scripts/lib/union-eyes-platform-migrations.mjs', '// exact control fixture executor')
  put('tooling/scripts/run-union-eyes-drizzle-bootstrap.mjs', '// exact control fixture bootstrap')
  put(
    'tooling/scripts/lib/union-eyes-migration-phase-context.mjs',
    '// exact control fixture phase primitive',
  )
  put('apps/union-eyes/db/migrations-cache/meta/_journal.json', JSON.stringify({ entries: [] }))
  for (const p of CASE_PERSON_REQUIRED_SOURCE_PATHS.filter((p) => p.endsWith('.json'))) put(p, '{}')
  const commitments = Object.fromEntries(
    CASE_PERSON_REQUIRED_SOURCE_PATHS.map((p) => [p, sha(fs.readFileSync(path.join(root, p)))]),
  )
  put(
    'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',
    JSON.stringify({ sourceCommitments: commitments, statements: [] }),
  )
  put(
    'apps/union-eyes/db/migrations-platform/meta/_journal.json',
    JSON.stringify({ entries: [{ tag: CASE_PERSON_MIGRATION_TAG, when: 1 }] }),
  )
  put('apps/union-eyes/db/migrations-platform/' + CASE_PERSON_MIGRATION_TAG + '.sql', raw)
  const state = {
    edges: [],
    ledger: [],
    calls: [],
    main: 0,
    finalize: 0,
    failMain: false,
    failCleanup: false,
    failCommit: false,
    transactionLedger: null,
  }
  const client = (operator) => ({
    connectionParameters: { host: '127.0.0.1', port: 5432, database: 'ue_native_control' },
    query: async (sql, args) => {
      state.calls.push({ operator, sql })
      // This fixture is genuine raw-history mode, not a canonical bootstrap.
      if (sql.includes("c.relname='ue_v2_bootstrap_receipt'")) {
        assert(operator)
        return { rows: [{present:false}] }
      }
      if (
        sql.startsWith('CREATE SCHEMA IF NOT EXISTS drizzle') ||
        sql.includes('CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations')
      )
        return { rows: [] }
      if (sql.includes('inet_server_addr()'))
        return {
          rows: [
            {
              database: 'ue_native_control',
              version: 160012,
              address: '127.0.0.1',
              port: 5432,
              database_oid: '123',
              login: operator ? 'trusted_operator' : 'ue_v2_fixture_installer',
              actor: operator ? 'trusted_operator' : 'ue_v2_fixture_installer',
              owner: 'ue_v2_owner',
              rolcanlogin: true,
              rolsuper: operator,
              rolinherit: operator,
              rolbypassrls: operator,
              rolcreaterole: operator,
              rolcreatedb: operator,
              rolreplication: false,
            },
          ],
        }
      if (sql.includes('SELECT pg_get_userbyid(roleid) AS role'))
        return { rows: [{ role: 'ue_v2_owner', admin: false, inherit: false, set: true }] }
      if (sql.includes('FROM pg_namespace n WHERE'))
        return {
          rows: [
            {
              schema: 'public',
              owner: 'pg_database_owner',
              acl: ['ue_v2_owner:ue_v2_owner:CREATE:false'],
            },
          ],
        }
      if (sql.includes('AS regclass'))
        return {
          rows: [
            {
              regclass: sql.includes('bootstrap_attestations')
                ? null
                : 'drizzle.__drizzle_migrations',
            },
          ],
        }
      if (sql === 'SELECT id, hash FROM drizzle.__drizzle_migrations ORDER BY id')
        return { rows: state.ledger.map((hash, index) => ({ id: index + 1, hash })) }
      if (sql === 'SELECT hash FROM drizzle.__drizzle_migrations ORDER BY id')
        return { rows: state.ledger.map((hash) => ({ hash })) }
      if (sql.startsWith('SELECT hash FROM drizzle.'))
        return { rows: state.ledger.filter((hash) => hash === args[0]).map((hash) => ({ hash })) }
      if (sql.includes('m.grantor) AS grantor')) return { rows: state.edges }
      if (sql === 'BEGIN') {
        assert(!operator)
        state.transactionLedger = [...state.ledger]
        return { rows: [] }
      }
      if (sql === 'ROLLBACK') {
        state.transactionLedger = null
        return { rows: [] }
      }
      if (sql === 'COMMIT') {
        state.ledger = state.transactionLedger
        state.transactionLedger = null
        if (state.failCommit) throw Error('lost commit acknowledgement')
        return { rows: [] }
      }
      if (sql === 'FIXTURE_PREPARE') {
        assert(operator)
        state.edges = [{ ...goodEdge }]
        return { rows: [] }
      }
      if (sql === 'FIXTURE_FINALIZE') {
        assert(operator)
        state.finalize++
        if (state.failCleanup) throw Error('cleanup refused')
        state.edges = []
        return { rows: [] }
      }
      if (sql === 'FIXTURE_PREDECESSOR') {
        assert(!operator)
        assert.equal(state.ledger.length, 0)
        assert.equal(state.edges.length, 0)
        return { rows: [] }
      }
      if (sql === 'FIXTURE_CURRENT') {
        assert(!operator)
        assert.equal(state.ledger.length, 1)
        return { rows: [] }
      }
      if (sql === raw) {
        assert(!operator)
        assert.deepEqual(state.edges, [goodEdge])
        state.main++
        if (state.failMain) throw Error('main refused')
        return { rows: [] }
      }
      if (sql.startsWith('INSERT INTO drizzle.')) {
        assert(!operator)
        assert(state.transactionLedger)
        state.transactionLedger.push(args[0])
        return { rows: [] }
      }
      if (
        sql.includes('pg_advisory_') ||
        sql === 'FIXTURE_MINIMUM' ||
        sql === 'SET LOCAL ROLE ue_v2_owner'
      )
        return { rows: [] }
      throw Error('Unexpected control query ' + sql)
    },
  })
  const operator = client(true),
    installer = client(false)
  return {
    root,
    state,
    run: (sql) =>
      executeCasePersonIdentityMigration({
        repoRoot: root,
        operatorClient: operator,
        installerClient: installer,
        sql: sql ?? raw,
      }),
    runShared: () =>
      applyPlatformMigrations(operator, {
        journalPath: path.join(root, 'apps/union-eyes/db/migrations-platform/meta/_journal.json'),
        migrationsDir: path.join(root, 'apps/union-eyes/db/migrations-platform'),
        casePersonIdentity: { repoRoot: root, installerClient: installer },
      }),
    dispose: () => fs.rmSync(root, { recursive: true, force: true }),
  }
}
test('the shipped shared platform executor applies and replays117 through the bounded restricted path', async () => {
  const f = fixture()
  try {
    assert.deepEqual(await f.runShared(), { applied: 1, appliedTags: [CASE_PERSON_MIGRATION_TAG] })
    assert.deepEqual(await f.runShared(), { applied: 0, appliedTags: [] })
    assert.equal(f.state.calls.filter(call => call.sql.includes("c.relname='ue_v2_bootstrap_receipt'")).length, 2)
    assert.equal(f.state.main, 1)
    assert.equal(f.state.ledger.length, 1)
    assert.deepEqual(f.state.edges, [])
  } finally {
    f.dispose()
  }
})
test('source imports, exact raw source and restricted main/ledger order precede lease removal', async () => {
  const f = fixture()
  try {
    const result = await f.run()
    assert.equal(result.mainCommitted, true)
    assert.equal(result.mainOutcome, 'committed')
    assert.equal(result.leaseCleanup, 'restored')
    assert.equal(f.state.ledger.length, 1)
    assert.equal(f.state.finalize, 1)
    assert.equal(f.state.main, 1)
    assert(
      f.state.calls
        .filter((x) => x.sql === raw || x.sql.startsWith('INSERT INTO drizzle.'))
        .every((x) => !x.operator),
    )
  } finally {
    f.dispose()
  }
})
test('wrong raw SQL refuses before any connection or lease activity', async () => {
  const f = fixture()
  try {
    await assert.rejects(f.run(raw + ' '), /RAW_SOURCE_DRIFT/)
    assert.equal(f.state.calls.length, 0)
  } finally {
    f.dispose()
  }
})
test('every immutable forward/profile asset is mandatory and tamper refuses before any lease', async () => {
  for (const p of CASE_PERSON_REQUIRED_SOURCE_PATHS.filter((p) => p.endsWith('.json'))) {
    for (const mode of ['unbound', 'tampered']) {
      const f = fixture()
      try {
        if (mode === 'unbound') {
          const planPath = path.join(
            f.root,
            'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',
          )
          const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'))
          delete plan.sourceCommitments[p]
          fs.writeFileSync(planPath, JSON.stringify(plan))
        } else fs.appendFileSync(path.join(f.root, p), ' ')
        await assert.rejects(
          f.run(),
          mode === 'unbound' ? /SOURCE_COMMITMENT_REQUIRED/ : /SOURCE_DRIFT/,
        )
        assert.equal(f.state.calls.length, 0)
      } finally {
        f.dispose()
      }
    }
  }
})
test('main failure rolls back ledger and restores the lease', async () => {
  const f = fixture()
  try {
    f.state.failMain = true
    await assert.rejects(
      f.run(),
      (error) => error.mainOutcome === 'rolled_back' && error.leaseCleanup === 'restored',
    )
    assert.equal(f.state.ledger.length, 0)
    assert.deepEqual(f.state.edges, [])
  } finally {
    f.dispose()
  }
})
test('a source emitter refusing the verified phase prevents every privileged bookend and main write', async () => {
  for (const committed of [false, true]) {
    const f = fixture({ unsupportedPhase: true })
    try {
      if (committed) f.state.ledger = [sha(raw)]
      await assert.rejects(
        f.run(),
        (error) => error.cause?.message === 'FIXTURE_UNSUPPORTED_SOURCE_PHASE',
      )
      assert.equal(f.state.main, 0)
      assert.equal(f.state.finalize, 0)
      assert.deepEqual(f.state.edges, [])
      assert(!f.state.calls.some((call) => call.operator && call.sql === 'FIXTURE_PREPARE'))
    } finally {
      f.dispose()
    }
  }
})
test('postcommit cleanup failure preserves committed outcome; retry performs current admission and cleanup without feature rerun', async () => {
  const f = fixture()
  try {
    f.state.failCleanup = true
    await assert.rejects(
      f.run(),
      (error) =>
        error.mainCommitted === true &&
        error.mainOutcome === 'committed' &&
        error.leaseCleanup === 'failed',
    )
    assert.equal(f.state.ledger.length, 1)
    f.state.failCleanup = false
    const result = await f.run()
    assert.equal(result.alreadyApplied, true)
    assert.equal(f.state.main, 1)
    assert.deepEqual(f.state.edges, [])
    assert(f.state.calls.some((x) => x.sql === 'FIXTURE_CURRENT'))
  } finally {
    f.dispose()
  }
})
test('lost commit acknowledgement is explicitly unknown; exact ledger/current-source retry never reruns main', async () => {
  const f = fixture()
  try {
    f.state.failCommit = true
    await assert.rejects(
      f.run(),
      (error) => error.mainOutcome === 'unknown' && error.leaseCleanup === 'restored',
    )
    assert.equal(f.state.ledger.length, 1)
    f.state.failCommit = false
    await f.run()
    assert.equal(f.state.main, 1)
  } finally {
    f.dispose()
  }
})
test('unrecorded stale lease and foreign-grantor lease are refused without revocation', async () => {
  for (const committed of [false, true]) {
    const f = fixture()
    try {
      f.state.edges = [{ ...goodEdge, ...(committed ? { grantor: 'another_operator' } : {}) }]
      if (committed) f.state.ledger = [sha(raw)]
      await assert.rejects(f.run())
      assert.equal(f.state.finalize, 0)
      assert.equal(f.state.main, 0)
      assert.equal(f.state.edges.length, 1)
    } finally {
      f.dispose()
    }
  }
})
