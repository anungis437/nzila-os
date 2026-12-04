/** Local-only PostgreSQL 16 proof. It accepts qualified schema exports, never an
 * Azure URL, and keeps all connection secrets in its private output directory. */
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import pg from 'pg'
import { RETAINED_AUDIT_CATALOG_QUERY } from './lib/ue-v2-retained-audit-acl'
import { inspectCatalog, catalogDigest } from '../../apps/union-eyes/scripts/bootstrap-v2/installer'
import { proveManagedForwardOnRestoredSource } from './lib/union-eyes-managed-forward-caller'
import { nativePostgres16Image } from '../../apps/union-eyes/scripts/bootstrap-v2/native-postgres-image'
import { evaluateCatalogAdmission } from '../../apps/union-eyes/lib/operations/catalog-admission'
import { parseSql } from '../../apps/union-eyes/scripts/lib/sql-census/parse'
import { currentDeadlineGuardBody } from '../../apps/union-eyes/db/auth/business-session-event-guard'
import { BUSINESS_SESSION_POLICY } from '../../apps/union-eyes/db/auth/business-session-policy'
import { sqlFromGuardedDump } from './lib/ue-guarded-postgres-dump.mjs'
import { MANAGED_PG16_LOGIN_TARGETS, qualifyManagedPg16Catalog } from './lib/ue-managed-pg16-catalog.mjs'
import { canonicalCatalogObject } from '../../apps/union-eyes/scripts/bootstrap-v2/catalog-normalization'
import {
  loadObservedForwardBaseline, restoreObservedBootstrap, restoreObservedLedger,
  assertObservedMetadataPreserved,
} from './lib/ue-observed-forward-baseline'
import { planCanonicalForwardUpgrade, retainedForwardProfile, type UpgradeObject } from './lib/ue-v2-forward-upgrade'
import {
  executeForwardUpgrade,
  verifyForwardTarget,
  forwardDigest,
  normalizeForwardCatalog,
  FORWARD_EVENT_CATALOG_QUERY,
  type ForwardUpgradeBundle,
} from './lib/ue-v2-forward-upgrade-runtime'

const arg = (name: string) => {
  const i = process.argv.indexOf(name)
  assert(i > 0 && process.argv[i + 1], `${name} required`)
  return path.resolve(process.argv[i + 1])
}
const hash = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
function load(dir: string, currentCatalog: boolean) {
  const report = JSON.parse(fs.readFileSync(path.join(dir, 'export-qualification.json'), 'utf8'))
  assert.equal(report.localOnly, true)
  assert.equal(report.restoredDump, 'PASS')
  assert.equal(report.privilegeStatus, 'PASS_PUBLIC_AND_AUTH_NATIVE_PRIVILEGES')
  assert.deepEqual(report.privilegeMismatches, [])
  for (const [file, entry] of Object.entries(report.files) as [string, { sha256: string }][]) {
    assert(/^[a-z-]+\.sql$/.test(file))
    assert.equal(hash(fs.readFileSync(path.join(dir, file))), entry.sha256)
  }
  // The old source used its own historical normalizer. Its hash-verified SQL,
  // not a reinterpreted historical JSON digest, supplies the actual preimage.
  const catalog = currentCatalog
    ? JSON.parse(fs.readFileSync(path.join(dir, 'expected-catalog.json'), 'utf8'))
    : []
  if (currentCatalog)
    assert.equal(catalogDigest(catalog), report.catalogDigest, 'PROOF_EXPORT_CATALOG_HASH')
  return { report, catalog, dir }
}

async function main() {
  const sourceFiles = [
    'tooling/scripts/prove-ue-v2-forward-upgrade.cts',
    'tooling/scripts/lib/ue-v2-forward-upgrade.ts',
    'tooling/scripts/lib/ue-v2-forward-upgrade-runtime.ts',
    'tooling/scripts/lib/ue-v2-retained-audit-acl.ts',
    'tooling/scripts/lib/ue-observed-forward-baseline.ts',
    'tooling/scripts/lib/union-eyes-managed-forward-caller.ts',
    'tooling/scripts/lib/ue-v2-managed-default-pool-proof.mjs',
    'apps/union-eyes/db/__tests__/catalog-admission-native-check.ts',
    'packages/db/src/client.ts',
    'tooling/scripts/lib/union-eyes-current-admission-source.ts',
    'tooling/scripts/lib/union-eyes-current-metadata-observation.ts',
    'apps/union-eyes/lib/operations/catalog-admission.ts',
    'apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts',
  ]
  const sourceHashes = () =>
    Object.fromEntries(sourceFiles.map((file) => [file, hash(fs.readFileSync(file))]))
  const toolSources = sourceHashes()
  const qualificationSourceSha = execFileSync('git', ['rev-parse', 'HEAD'], {
    encoding: 'utf8',
  }).trim()
  const observedIndex = process.argv.indexOf('--observed-baseline')
  const observedDigestIndex = process.argv.indexOf('--observed-baseline-sha256')
  const baselineOnly = process.argv.includes('--restore-observed-baseline-only')
  const layoutIndex = process.argv.indexOf('--observed-baseline-layout')
  const layoutDigestIndex = process.argv.indexOf('--observed-baseline-layout-sha256')
  assert((layoutIndex > 0) === (layoutDigestIndex > 0), 'OBSERVED_BASELINE_LAYOUT_REFERENCE_PAIR_REQUIRED')
  assert(layoutIndex < 0 || observedIndex > 0, 'OBSERVED_BASELINE_LAYOUT_REQUIRES_OBSERVED_SOURCE')
  const baselineLayout = layoutIndex > 0
    ? { path: arg('--observed-baseline-layout'), sha256: process.argv[layoutDigestIndex + 1] ?? '' }
    : undefined
  assert(!baselineOnly || observedIndex > 0, 'OBSERVED_BASELINE_ONLY_REQUIRES_REVIEWED_INPUT')
  if (observedIndex > 0) assert(observedDigestIndex > 0 && !process.argv.includes('--before'), 'OBSERVED_BASELINE_DIGEST_AND_UNAMBIGUOUS_INPUT_REQUIRED')
  const observed = observedIndex > 0
    ? loadObservedForwardBaseline(arg('--observed-baseline'), process.argv[observedDigestIndex + 1] ?? '', baselineLayout)
    : undefined
  const before = observed
    ? { report: observed.report, catalog: observed.catalog, dir: path.dirname(observed.manifest.files['schema.sql'].path) }
    : load(arg('--before'), false),
    after = baselineOnly ? undefined : load(arg('--after'), true),
    out = arg('--out')
  if (!observed) assert.equal(
    before.report.applicationSourceSha,
    'cccfc8c311a1017f80241bf089c00ef0c6828751',
    'PROOF_OLD_SOURCE_MISMATCH',
  )
  fs.mkdirSync(out, { recursive: true, mode: 0o700 })
  const container = `ue-forward-proof-${randomUUID()}`,
    image = nativePostgres16Image()
  const password = randomBytes(24).toString('hex'),
    adminPassword = randomBytes(24).toString('hex')
  const loginPasswords = Object.fromEntries(
    Object.keys(MANAGED_PG16_LOGIN_TARGETS).map((name) => [name, randomBytes(24).toString('hex')]),
  )
  const docker = (args: string[]) =>
    execFileSync('docker', args, {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, POSTGRES_PASSWORD: password },
    }).trim()
  const clients: pg.Client[] = []
  let passed = false
  const fixtureOwner=randomUUID()
  const containerId=docker([
    'run',
    '-d',
    '--rm',
    '--pull',
    'never',
    '--name',
    container,
    '--memory',
    '2g',
    '--cpus',
    '2',
    '--label',
    'nzila.owner=codex-ue-forward-upgrade',
    '--label',
    'nzila.qualification-owner='+fixtureOwner,
    '-p',
    '127.0.0.1::5432',
    '-e',
    'POSTGRES_PASSWORD',
    '-e',
    'POSTGRES_USER=azuresu',
    image,
  ])
  const port = Number(
    JSON.parse(docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', container]))[
      '5432/tcp'
    ][0].HostPort,
  )
  fs.writeFileSync(
    path.join(out, 'private-local-state.json'),
    JSON.stringify({ container, port, password, adminPassword, loginPasswords }),
    { mode: 0o600 },
  )
  const open = async (user: string, pass: string, database = 'ue_v2_staging', role?: string) => {
    for (let i = 0; i < 80; i++) {
      const c = new pg.Client({
        host: '127.0.0.1',
        port,
        user,
        password: pass,
        database,
        connectionTimeoutMillis: 1000,
        ...(role ? { options: `-c role=${role}` } : {}),
      })
      try {
        await c.connect()
        clients.push(c)
        return c
      } catch (e) {
        await c.end().catch(() => {})
        if (i === 79) throw e
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
    }
    throw new Error('PROOF_LOCAL_DATABASE_NOT_RESPONSIVE')
  }
  try {
    const su = await open('azuresu', password, 'postgres')
    await su.query('CREATE ROLE azure_pg_admin NOLOGIN NOSUPERUSER')
    await su.query(
      `CREATE ROLE uev2admin LOGIN CREATEDB CREATEROLE NOSUPERUSER NOBYPASSRLS PASSWORD '${adminPassword}'`,
    )
    await su.query('GRANT azure_pg_admin TO uev2admin')
    await su.query('CREATE DATABASE ue_v2_staging OWNER uev2admin')
    const provider = await open('azuresu', password)
    await provider.query('ALTER SCHEMA public OWNER TO azure_pg_admin')
    const c = await open('uev2admin', adminPassword)
    await c.query('BEGIN')
    await c.query('ALTER SCHEMA public OWNER TO pg_database_owner')
    await c.query(observed?.roles ?? fs.readFileSync(path.join(before.dir, 'roles.sql'), 'utf8'))
    await c.query('GRANT ue_v2_owner TO uev2admin WITH ADMIN FALSE, INHERIT FALSE, SET TRUE')
    await c.query('ALTER DATABASE ue_v2_staging OWNER TO ue_v2_owner')
    if (observed) {
      await c.query(sqlFromGuardedDump(observed.schemaRestore))
      await restoreObservedBootstrap(c, observed)
    } else {
      for (const file of ['schema-restore.sql', 'receipt-restore.sql'])
        await c.query(sqlFromGuardedDump(fs.readFileSync(path.join(before.dir, file), 'utf8')))
    }
    await c.query('RESET ROLE; RESET ALL')
    for (const [login, role] of Object.entries(MANAGED_PG16_LOGIN_TARGETS)) {
      await c.query(
        `CREATE ROLE ${login} LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD '${loginPasswords[login]}'`,
      )
      await c.query(`GRANT ${role} TO ${login} WITH ADMIN FALSE, INHERIT FALSE, SET TRUE`)
      await c.query(`GRANT CONNECT ON DATABASE ue_v2_staging TO ${login}`)
    }
    await c.query('REVOKE ue_v2_owner FROM uev2admin GRANTED BY uev2admin')
    await c.query('COMMIT')
    console.log('PROOF old canonical managed restore installed')

    let observedSourceCatalogProof: unknown
    if (observed) {
      // This archived read program and reference catalogue are independently
      // pinned to the restored release. Current inspectors belong to the NEW
      // target and must not reinterpret the old normalization contract.
      const observer = await open('ue_staging_runtime', loginPasswords.ue_staging_runtime, 'ue_v2_staging', 'union_eyes_runtime')
      const archivedActual: unknown[] = []
      await observer.query('BEGIN READ ONLY')
      try { for (const sql of observed.queries) archivedActual.push(...(await observer.query(sql)).rows) }
      finally { await observer.query('ROLLBACK') }
      const logins = Object.keys(MANAGED_PG16_LOGIN_TARGETS)
      const roles = (await provider.query(`SELECT rolname name,rolsuper superuser,rolbypassrls bypassrls,rolcreatedb createdb,rolcreaterole createrole,rolreplication replication,rolinherit inherit,rolcanlogin login FROM pg_roles WHERE rolname=ANY($1::text[])`, [[...logins, 'uev2admin', 'azuresu']])).rows
      const loginMemberships = (await provider.query(`SELECT parent.rolname role,member.rolname member,grantor.rolname grantor,m.admin_option admin,m.inherit_option inherit,m.set_option set FROM pg_auth_members m JOIN pg_roles parent ON parent.oid=m.roleid JOIN pg_roles member ON member.oid=m.member JOIN pg_roles grantor ON grantor.oid=m.grantor WHERE parent.rolname=ANY($1::text[]) OR member.rolname=ANY($1::text[])`, [logins])).rows
      observedSourceCatalogProof = qualifyManagedPg16Catalog({
        reference: observed.catalog.map(value => canonicalCatalogObject(value as UpgradeObject)),
        actual: archivedActual.map(value => canonicalCatalogObject(value as UpgradeObject)),
        operator: roles.find(row => row.name === 'uev2admin'), bootstrap: roles.find(row => row.name === 'azuresu'),
        loginRoles: roles.filter(row => logins.includes(row.name)), loginMemberships, phase: 'FINAL',
      })
      // The original anchor is deliberately not the newer source-plan digest.
      // Restoring these observed rows certifies no raw migration execution.
      await restoreObservedLedger(provider, c, observed)
      await assertObservedMetadataPreserved(provider, observed)
      if (baselineOnly) {
        loadObservedForwardBaseline(arg('--observed-baseline'), process.argv[observedDigestIndex + 1], baselineLayout)
        assert.deepEqual(sourceHashes(), toolSources, 'PROOF_TOOL_SOURCE_CHANGED_DURING_EXECUTION')
        const result = { status: 'PASS_OWNED_OBSERVED_CANONICAL_BASELINE_RESTORE', qualificationSourceSha, toolSources, image,
          applicationSource: observed.manifest.applicationSourceSha, exporterSource: observed.report.applicationSourceSha,
          sourcePlanDigest: observed.sourcePlanDigest, originalBootstrapReceipt: observed.bootstrap,
          restoredLedgerRows: observed.ledger.length, metadataObservedAt: observed.metadataObservedAt,
          baselineManifestSha256: observed.manifestSha256, observedSourceCatalogProof,
          historicalPrefixExecuted: false, currentCandidateQualified: false, forwardUpgradeExecuted: false,
          businessRecordsRestored: false, syntheticLedgerSequencePosition: true, stagingAcceptance: false }
        fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify(result, null, 2), { mode: 0o600 })
        console.log(JSON.stringify({ status: result.status, restoredLedgerRows: result.restoredLedgerRows, forwardUpgradeExecuted: false }))
        passed = true
        return
      }
    }
    assert(after, 'PROOF_QUALIFIED_TARGET_EXPORT_REQUIRED')
    if (observed) {
      const planDigestIndex=process.argv.indexOf('--source-plan-sha256')
      assert(planDigestIndex>0,'PROOF_REVIEWED_CURRENT_PLAN_SHA256_REQUIRED')
      const planFile={path:arg('--source-plan'),sha256:process.argv[planDigestIndex+1]??''}
      const runtime=await open('ue_staging_runtime',loginPasswords.ue_staging_runtime,'ue_v2_staging','union_eyes_runtime')
      const result=await proveManagedForwardOnRestoredSource({operator:c,provider,runtime,baseline:observed,
        baselineManifest:{path:arg('--observed-baseline'),sha256:observed.manifestSha256},...(baselineLayout?{baselineLayout}:{}),currentPlan:planFile,
        currentDump:{path:path.join(after.dir,'schema.sql'),sha256:after.report.files['schema.sql'].sha256},
        currentExport:{catalogue:after.catalog,applicationSourceSha:after.report.applicationSourceSha,sourcePlanDigest:after.report.sourcePlanDigest},
        qualificationSourceSha,out,fixture:{id:containerId,name:container,owner:fixtureOwner,port,image}})
      loadObservedForwardBaseline(arg('--observed-baseline'),observed.manifestSha256,baselineLayout)
      assert.deepEqual(sourceHashes(),toolSources,'PROOF_TOOL_SOURCE_CHANGED_DURING_EXECUTION')
      fs.writeFileSync(path.join(out,'receipt.json'),JSON.stringify({...result,qualificationSourceSha,toolSources,image,originalSource:observed.manifest.applicationSourceSha,baselineManifestSha256:observed.manifestSha256,...(baselineLayout?{baselineLayoutSha256:baselineLayout.sha256}:{}),observedSourceCatalogProof},null,2)+'\n',{mode:0o600,flag:'wx'})
      console.log(JSON.stringify({status:result.status,statements:result.execution.statements,syntheticRows:result.syntheticPreservation.rows,stagingAcceptance:false}))
      passed=true
      return
    }

    // Actual Azure exposed this legacy store, absent from a fresh canonical
    // export. Its rows remain history; the new contract withdraws runtime reads
    // and writes. A baseline grant must not disappear from the rehearsal model.
    await provider.query('CREATE SCHEMA audit_security AUTHORIZATION uev2admin')
    await provider.query(`CREATE TABLE audit_security.audit_logs (
      id integer PRIMARY KEY,payload json,note text)`)
    await provider.query(`INSERT INTO audit_security.audit_logs VALUES
      (1,' { "original": true, "order" : [2,1] } ','Historique — conservé')`)
    await provider.query('ALTER TABLE audit_security.audit_logs OWNER TO uev2admin')
    await provider.query('ALTER TABLE audit_security.audit_logs ENABLE ROW LEVEL SECURITY')
    await provider.query('ALTER TABLE audit_security.audit_logs FORCE ROW LEVEL SECURITY')
    await c.query('GRANT SELECT,INSERT ON audit_security.audit_logs TO union_eyes_runtime')

    // A nonempty historical schema, sequence, exact JSON spelling, Unicode and
    // array bounds make a reset, data rewrite or sequence reset observable.
    if (!observed) await provider.query('CREATE SCHEMA drizzle AUTHORIZATION uev2admin')
    await c.query(
      'CREATE TABLE drizzle.original_history (id integer PRIMARY KEY, payload json, note text, array_value text[])',
    )
    await c.query('CREATE SEQUENCE drizzle.original_sequence START 17')
    await c.query("SELECT nextval('drizzle.original_sequence')")
    const json = ' { "a": 1, "b" : [2,3] } '
    await c.query('INSERT INTO drizzle.original_history VALUES (1,$1,$2,$3)', [
      json,
      'Original — données conservées',
      '[0:1]={"a,b",NULL}',
    ])
    const org = randomUUID(),
      user = randomUUID(),
      caseId = randomUUID()
    await provider.query(
      "INSERT INTO public.organizations (id,name,slug,organization_type,hierarchy_path) VALUES ($1,'Preserved synthetic local',$2,'local',ARRAY[]::text[])",
      [org, 'forward-' + org],
    )
    await provider.query(
      'INSERT INTO user_management.users (user_id,email,email_verified) VALUES ($1,$2,true)',
      [user, user + '@example.com'],
    )
    await provider.query(
      "INSERT INTO public.claims (id,claim_id,organization_id,member_id,claim_number,description) VALUES ($1,$1,$2,$3,'PRESERVE-001','Original synthetic case')",
      [caseId, org, user],
    )
    await provider.query(
      'ALTER TABLE public.in_app_notifications ALTER COLUMN updated_at SET DEFAULT pg_catalog.now()',
    )
    // An opaque historical table remains data, even though the current source
    // declares no application authority over it. Deliberately stale grants must
    // close without discarding its original owner, row or stored JSON spelling.
    await provider.query(
      'CREATE TABLE public.ue_governance_job_execution_state (id text PRIMARY KEY,payload json)',
    )
    await provider.query('ALTER TABLE public.ue_governance_job_execution_state OWNER TO uev2admin')
    await provider.query(
      'ALTER TABLE public.ue_governance_job_execution_state ENABLE ROW LEVEL SECURITY',
    )
    await provider.query(
      'ALTER TABLE public.ue_governance_job_execution_state FORCE ROW LEVEL SECURITY',
    )
    await provider.query(
      "INSERT INTO public.ue_governance_job_execution_state VALUES ('original',$1)",
      [json],
    )
    await provider.query(
      'GRANT SELECT ON TABLE public.ue_governance_job_execution_state TO union_eyes_runtime,ue_v2_owner',
    )
    await provider.query(
      'GRANT SELECT(payload) ON TABLE public.ue_governance_job_execution_state TO ue_framework_worker',
    )

    const historicalFunctionOwners = observed ? [] : [
      'message_assignment_guard()', 'message_threads_assignment_requires_history()',
      'message_threads_guard_update()', 'triage_guard()',
    ]
    const historicalDefaultSequenceAcls = observed ? [] : [
      'public.rbac_audit_log_sequence_number_seq', 'public.ue_authority_events_event_seq_seq',
    ]
    if (!observed) {
    // Source-only reproduction of the retained immutable migration helpers and
    // the previous release's exact session-policy guard. No live data or private
    // catalog is needed to reproduce this managed PostgreSQL proof in CI.
    const workbook = await parseSql(
      fs.readFileSync(
        path.resolve(
          __dirname,
          '../../apps/union-eyes/db/migrations-cache/0013_workbook_credential_payment_authority.sql',
        ),
        'utf8',
      ),
    )
    assert(workbook.ok)
    const names = new Set([
      'ue_is_workbook_system_principal',
      'ue_enforce_workbook_credential_authority',
    ])
    let installed = 0
    for (const [i, node] of workbook.statements.entries()) {
      const name = node.CreateFunctionStmt?.funcname?.at(-1)?.String?.sval
      if (!names.has(name)) continue
      await provider.query(workbook.texts[i])
      await provider.query(`ALTER FUNCTION public.${name}() OWNER TO uev2admin`)
      installed++
    }
    assert.equal(installed, 2)
    const priorPredicate =
      "user_management.auth_business_org_authorized((NULLIF(current_setting('app.current_org_id'::text, true), ''::text))::uuid, NULL::text[])"
    await provider.query(
      `CREATE FUNCTION public.ue_guard_deadline_reassignment_convergence_policy() RETURNS event_trigger LANGUAGE plpgsql AS $prior$${currentDeadlineGuardBody(BUSINESS_SESSION_POLICY, priorPredicate)}$prior$`,
    )
    await provider.query(
      'ALTER FUNCTION public.ue_guard_deadline_reassignment_convergence_policy() OWNER TO uev2admin',
    )
    await provider.query(
      'CREATE POLICY ue_system_full_access ON public.deadline_reassignment_convergence TO union_eyes_system USING(true) WITH CHECK(true)',
    )
    await provider.query(
      'CREATE TRIGGER ue_workbook_credential_authority BEFORE INSERT OR UPDATE ON public.workbooks FOR EACH ROW EXECUTE FUNCTION public.ue_enforce_workbook_credential_authority()',
    )
    await provider.query(
      "CREATE EVENT TRIGGER ue_guard_deadline_reassignment_convergence_policy ON ddl_command_end WHEN TAG IN('CREATE POLICY','ALTER POLICY') EXECUTE FUNCTION public.ue_guard_deadline_reassignment_convergence_policy()",
    )

    // Reproduce the complete live historical ownership family. Their bodies
    // already match the old qualified export; original migrations retained the
    // administrator ownership and default PUBLIC execution. The upgrade must
    // hand off ownership, preserve dependent triggers, and close legacy ACLs.
    for (const identity of historicalFunctionOwners) {
      await provider.query(`ALTER FUNCTION public.${identity} OWNER TO uev2admin`)
      // Provider-only fixture construction reproduces the observed NULL ACL,
      // whose default includes PUBLIC execution. No live catalogue is edited.
      const seeded = await provider.query(
        "UPDATE pg_catalog.pg_proc SET proacl=NULL WHERE oid=$1::regprocedure AND proowner='uev2admin'::regrole RETURNING proacl",
        [`public.${identity}`],
      )
      assert.equal(seeded.rowCount, 1)
      assert.equal(seeded.rows[0].proacl, null)
    }
    const seededSequenceAcls = await provider.query(
      "UPDATE pg_catalog.pg_class SET relacl=pg_catalog.acldefault('s',relowner) WHERE oid=ANY($1::regclass[]) AND relowner='ue_v2_owner'::regrole RETURNING relacl::text AS acl",
      [historicalDefaultSequenceAcls],
    )
    assert.equal(seededSequenceAcls.rowCount, 2)
    assert(seededSequenceAcls.rows.every((row) => row.acl === '{ue_v2_owner=rwU/ue_v2_owner}'))
    }

    const oldRuntime = await open(
      'ue_staging_runtime',
      loginPasswords.ue_staging_runtime,
      'ue_v2_staging',
      'union_eyes_runtime',
    )
    const actual = [
      ...(await inspectCatalog(oldRuntime)),
      ...(await oldRuntime.query(FORWARD_EVENT_CATALOG_QUERY)).rows,
      ...(await oldRuntime.query(RETAINED_AUDIT_CATALOG_QUERY)).rows,
    ]
    const queries: string[] = []
    // Produce the source inspector's fixed PostgreSQL-16 query program. This is
    // SQL generation only; only real query results below are native evidence.
    await inspectCatalog({
      query: async (sql: string) =>
        sql.includes('server_version_num')
          ? { rows: [{ version: '160012' }] }
          : (queries.push(sql), { rows: [] }),
    } as unknown as pg.Client)
    queries.push(FORWARD_EVENT_CATALOG_QUERY, RETAINED_AUDIT_CATALOG_QUERY)
    const profile = await retainedForwardProfile(
      actual,
      after.catalog,
      fs.readFileSync(path.join(after.dir, 'schema.sql'), 'utf8'),
      { sourceCatalogue: before.catalog },
    )
    const statements = [
      ...profile.prefix,
      ...(await planCanonicalForwardUpgrade({
        before: actual,
        after: profile.target,
        dump: profile.dump,
      })),
      ...profile.suffix,
    ]
    const bundle: ForwardUpgradeBundle = {
      version: 1,
      applicationSourceSha: after.report.applicationSourceSha,
      catalogSourceSha: after.report.applicationSourceSha,
      sourcePlanDigest: after.report.sourcePlanDigest,
      catalogQueries: queries,
      before: actual,
      target: profile.target,
      statements,
    }
    fs.writeFileSync(path.join(out, 'bundle.json'), JSON.stringify(bundle))
    console.log('PROOF plan compiled', statements.length)
    const ownerHandoffs = statements.filter((s) => s.phase === 'canonical-function-owner')
    if (!observed) assert.deepEqual(
      ownerHandoffs.map((s) => s.object).sort(),
      [...historicalFunctionOwners].sort(),
    )
    const failureIndex = observed
      ? statements.findIndex(statement => ['table', 'function', 'index', 'constraint', 'canonical-function-owner'].includes(statement.phase))
      : statements.findIndex(statement => statement.phase === 'canonical-function-owner')
    assert(failureIndex >= 0, 'PROOF_REAL_DDL_FAILURE_BOUNDARY_REQUIRED')

    const injectedMarker = observed ? 'PROOF_INJECTED_AFTER_SOURCE_DDL' : 'PROOF_INJECTED_AFTER_OWNER_HANDOFF'
    const bypassInjectedMarker = observed ? 'PROOF_INJECTED_PREEXISTING_BYPASS_AFTER_SOURCE_DDL' : 'PROOF_INJECTED_PREEXISTING_BYPASS_AFTER_OWNER_HANDOFF'
    await c.query('BEGIN')
    await assert.rejects(
      executeForwardUpgrade(c, bundle, {
        afterStatement: (i) => {
          if (i === failureIndex)
            throw new Error(injectedMarker)
        },
      }),
      new RegExp(injectedMarker),
    )
    await c.query('ROLLBACK')
    assert.equal(
      forwardDigest(
        normalizeForwardCatalog([
          ...(await inspectCatalog(oldRuntime)),
          ...(await oldRuntime.query(FORWARD_EVENT_CATALOG_QUERY)).rows,
          ...(await oldRuntime.query(RETAINED_AUDIT_CATALOG_QUERY)).rows,
        ]),
      ),
      forwardDigest(normalizeForwardCatalog(actual)),
      'PROOF_FAILED_UPGRADE_LEFT_CATALOG_CHANGES',
    )
    assert.equal(
      (await c.query('SELECT payload::text FROM drizzle.original_history')).rows[0].payload,
      json,
    )
    console.log('PROOF injected DDL failure rolled back without data or role residue')

    // The managed administrator observed in staging has pre-existing BYPASSRLS.
    // Prove both profiles on this owned disposable server. Only the provider
    // fixture changes that attribute; the upgrade itself must preserve it.
    await c.query('BEGIN')
    const noBypassRehearsal = await executeForwardUpgrade(c, bundle)
    assert.equal(noBypassRehearsal.operatorProfile.rolbypassrls, false)
    await c.query('ROLLBACK')
    assert.equal(
      forwardDigest(
        normalizeForwardCatalog([
          ...(await inspectCatalog(oldRuntime)),
          ...(await oldRuntime.query(FORWARD_EVENT_CATALOG_QUERY)).rows,
          ...(await oldRuntime.query(RETAINED_AUDIT_CATALOG_QUERY)).rows,
        ]),
      ),
      forwardDigest(normalizeForwardCatalog(actual)),
      'PROOF_NOBYPASS_REHEARSAL_LEFT_CATALOG_CHANGES',
    )
    await provider.query('ALTER ROLE uev2admin BYPASSRLS INHERIT')
    await c.query('BEGIN')
    await assert.rejects(
      executeForwardUpgrade(c, bundle, {
        afterStatement: (i) => {
          if (i === failureIndex)
            throw new Error(bypassInjectedMarker)
        },
      }),
      new RegExp(bypassInjectedMarker),
    )
    await c.query('ROLLBACK')
    assert.equal(
      forwardDigest(
        normalizeForwardCatalog([
          ...(await inspectCatalog(oldRuntime)),
          ...(await oldRuntime.query(FORWARD_EVENT_CATALOG_QUERY)).rows,
          ...(await oldRuntime.query(RETAINED_AUDIT_CATALOG_QUERY)).rows,
        ]),
      ),
      forwardDigest(normalizeForwardCatalog(actual)),
      'PROOF_BYPASS_FAILED_UPGRADE_LEFT_CATALOG_CHANGES',
    )
    assert.equal(
      (await c.query("SELECT rolbypassrls FROM pg_roles WHERE rolname='uev2admin'")).rows[0]
        .rolbypassrls,
      true,
      'PROOF_EXISTING_OPERATOR_BYPASS_CHANGED',
    )
    await c.query('BEGIN')
    const receipt = await executeForwardUpgrade(c, bundle)
    assert.equal(receipt.operatorProfile.rolbypassrls, true)
    await c.query('COMMIT')
    assert.equal(
      (await c.query('SELECT payload::text FROM drizzle.original_history')).rows[0].payload,
      json,
    )
    const runtime = await open(
      'ue_staging_runtime',
      loginPasswords.ue_staging_runtime,
      'ue_v2_staging',
      'union_eyes_runtime',
    )
    const finalQualification = await verifyForwardTarget(runtime, bundle)
    process.env.UE_CANONICAL_BOOTSTRAP_V2 = '1'
    process.env.UE_ENVIRONMENT = 'staging'
    const admission = await evaluateCatalogAdmission(async (sql) => (await runtime.query(sql)).rows)
    assert.equal(
      admission.ok,
      true,
      `PROOF_PACKAGED_ADMISSION_FAILED:${admission.violations.join('|')}`,
    )
    const originalReceipt = (
      await provider.query('SELECT source_digest FROM public.ue_v2_bootstrap_receipt')
    ).rows
    assert.equal(
      originalReceipt[0].source_digest,
      before.report.sourcePlanDigest,
      'PROOF_ORIGINAL_BOOTSTRAP_RECEIPT_CHANGED',
    )
    const result = {
      status: 'PASS_DISPOSABLE_MANAGED_FORWARD_UPGRADE',
      qualificationSourceSha,
      toolSources,
      image,
      source: after.report.applicationSourceSha,
      originalSource: before.report.applicationSourceSha,
      observedBaseline: undefined,
      injectedFailureRollback: true,
      injectedFailureAfterHistoricalOwnerHandoffRollback: !observed,
      injectedFailureDdlPhase: bundle.statements[failureIndex].phase,
      operatorProfiles: {
        noBypass: {
          fullRehearsalRollback: true,
          originalAttributesPreserved: noBypassRehearsal.operatorAttributesPreserved,
        },
        preexistingBypass: {
          injectedFailureRollback: true,
          committedUpgrade: true,
          originalAttributesPreserved: receipt.operatorAttributesPreserved,
        },
        applicationPrincipalsRemainUnprivileged: admission.ok,
        liveAdministratorAttributesChanged: false,
      },
      originalBootstrapReceiptPreserved: true,
      historicalFunctionOwnerHandoffs: historicalFunctionOwners,
      historicalFunctionOwnershipAndAclFamilyQualified: !observed,
      historicalFunctionAclStorage: observed ? undefined : 'NULL_DEFAULT_PUBLIC',
      historicalDefaultSequenceAcls,
      historicalDefaultSequenceAclFamilyQualified: !observed,
      packagedAdmission: { ok: admission.ok, violations: admission.violations },
      ...receipt,
      finalQualification,
      stagingAcceptance: false,
    }
    if (observed) {
      await assertObservedMetadataPreserved(provider, observed)
      loadObservedForwardBaseline(arg('--observed-baseline'), process.argv[observedDigestIndex + 1], baselineLayout)
    }
    assert.deepEqual(sourceHashes(), toolSources, 'PROOF_TOOL_SOURCE_CHANGED_DURING_EXECUTION')
    fs.writeFileSync(path.join(out, 'receipt.json'), JSON.stringify(result, null, 2))
    console.log(JSON.stringify(result))
    passed = true
  } finally {
    for (const c of clients) await c.end().catch(() => {})
    if (passed) docker(['rm', '-f', '-v', containerId])
    else console.log('PROOF failed; owned disposable container retained for diagnosis:', container)
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'PROOF_FAILED')
  process.exitCode = 1
})
