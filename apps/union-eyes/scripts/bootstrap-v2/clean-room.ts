import { nativePostgres16Image } from './native-postgres-image'
import { execFileSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import pg from 'pg'
import { format } from 'prettier'
import { assertCurrentSourceCommitments, buildPlan, folder, hash, quote, root } from './source'
import {
  applyV2,
  catalogDigest,
  connectLocalV2,
  createCurrentState,
  inspectCatalog,
  inspectNativeDependencies,
  verifyCurrentModels,
} from './installer'
import { compileSecurity } from './security'
import { proveRuntimeSecurity } from './runtime-security'
import { openRuntimeSessionFactory } from './runtime-column-fixtures'
import { openNativeRuntimeFixture } from './native-runtime-fixture'
import { systemMutationContracts } from './system-mutation-contracts'
import { beginManifestTrace } from './manifest-trace'
import { buildNativeManifest, renderManifestMarkdown, verifyDeclaredSource } from './manifest'
import { bindApplicationStartupSources, qualifyApplicationStartup } from './manifest-application'
import { AUTH_EXECUTION_ROLES } from './auth-sql'
import { proveAuthExecutionBoundary } from './auth-runtime'
import { proveFrameworkBoundary } from './framework-runtime'
import { FRAMEWORK_ROLES } from './framework-contract'
import { proveFrameworkApplication } from './framework-application'
import { qualifyNativePrivileges } from './manifest-security'
import {
  assertMinimumInstaller,
  compileMinimumRoleProvisioningSql,
  currentPlanRequiresVector,
  INSTALLER_FUNCTION_OWNER_ROLES,
  VECTOR_FUNCTION_ACL_SQL,
} from './minimum-installer'
import { compileExternalReadInstallerBridge } from './external-read-installer-bridge'
import { assertExternalPacketInstallerBridge, compileExternalPacketInstallerBridge } from './external-packet-installer-bridge'

const image = nativePostgres16Image()
const docker = (args: string[], env?: NodeJS.ProcessEnv) =>
  execFileSync('docker', args, {
    encoding: 'utf8',
    env: env ?? process.env,
    timeout: 120000,
  }).trim()
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
export const qualificationExitCode = (evidence: Record<string, unknown>): 0 | 1 =>
  evidence.engineeringReadiness === 'PASS' ? 0 : 1
async function emit(file: string, value: unknown) {
  mkdirSync(folder, { recursive: true })
  writeFileSync(path.join(folder, file), await format(JSON.stringify(value), { parser: 'json' }))
}

export async function proveIntegratedSystemMutations(plan: Awaited<ReturnType<typeof buildPlan>>) {
  for (const file of [
    'apps/union-eyes/scripts/bootstrap-v2/clean-room.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-security.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-guarded-case-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-workflow-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-member-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-operational-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-sensitive-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-procedure-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-source-family-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-document-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-deadline-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-external-packet-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-arbitration-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/native-runtime-fixture.ts',
    'apps/union-eyes/scripts/bootstrap-v2/system-mutation-contracts.ts',
    'apps/union-eyes/scripts/bootstrap-v2/fee-adjustment-native-proof.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-session-proof.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-column-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-column-security.ts',
    'apps/union-eyes/scripts/bootstrap-v2/module-admission-runtime-security.ts',
  ])
    assert.equal(
      plan.sourceCommitments[file],
      hash(readFileSync(path.join(root, ...file.split('/')), 'utf8')),
      `UE_V2_SYSTEM_PRODUCER_SOURCE_NOT_BOUND:${file}`,
    )
  const contracts = systemMutationContracts(plan)
  const fixture = await openNativeRuntimeFixture(plan, { auth: true })
  let sessions: ReturnType<typeof openRuntimeSessionFactory> | undefined
  let proofFailed = false
  let proofError: unknown
  try {
    assert(fixture.authUrl, 'UE_V2_OWNED_AUTH_URL_REQUIRED')
    sessions = openRuntimeSessionFactory(fixture.seed, fixture.authUrl, fixture.authSystemUrl)
    return await proveRuntimeSecurity(
      fixture.seed,
      fixture.runtime,
      fixture.system,
      plan,
      compileSecurity(plan).rules,
      undefined,
      contracts,
      fixture.systemWriter,
      sessions,
    )
  } catch (error) {
    proofFailed = true
    proofError = error
    throw error
  } finally {
    try {
      const cleanup = await Promise.allSettled([sessions?.dispose()])
      try {
        await fixture.dispose()
      } catch (error) {
        cleanup.push({ status: 'rejected', reason: error })
      }
      const failed = cleanup.filter(
        (entry): entry is PromiseRejectedResult => entry.status === 'rejected',
      )
      if (failed.length === 1) throw failed[0].reason
      if (failed.length)
        throw new AggregateError(
          failed.map((entry) => entry.reason),
          'SYSTEM_FIXTURE_SESSION_OR_DATABASE_CLEANUP_FAILED',
        )
    } catch (error) {
      if (proofFailed)
        throw new AggregateError(
          [proofError, error],
          'SYSTEM component qualification and fixture cleanup both failed',
          { cause: proofError },
        )
      throw error
    }
  }
}

export async function runCleanRoom(planOverride?: Awaited<ReturnType<typeof buildPlan>>) {
  const wheelhouse = process.env.UE_V2_WHEELHOUSE
  if (!wheelhouse && !planOverride) throw new Error('UE_V2_WHEELHOUSE_REQUIRED')
  const plan = bindApplicationStartupSources(planOverride ?? (await buildPlan(wheelhouse!)))
  const security = compileSecurity(plan)
  const ownership = randomUUID()
  const name = `ue-v2-clean-${ownership}`
  const password = randomBytes(24).toString('hex')
  const evidence: Record<string, unknown> = {
    architecture: 'CANONICAL_CURRENT_STATE_V2',
    contractVersion: '2.0',
    lineage: 'PROSPECTIVE_UE_BOOTSTRAP_V2',
    image,
    sourcePlanDigest: hash(JSON.stringify(plan)),
    historicalMigrationReplay: false,
    mergeAuthorized: false,
    deployAuthorized: false,
    syntheticOnly: true,
    productionOrStagingConnections: 0,
  }
  let containerId: string | null = null
  let admin: pg.Client | null = null
  const clients: pg.Client[] = []
  const connectionFailures: { message: string; code?: string }[] = []
  const observeClient = (client: pg.Client) => {
    client.on('error', (error: Error & { code?: string }) => {
      connectionFailures.push({
        message: error.message,
        ...(error.code ? { code: error.code } : {}),
      })
    })
    return client
  }
  const connect = async (config: Parameters<typeof connectLocalV2>[0]) => {
    const client = observeClient(await connectLocalV2(config))
    clients.push(client)
    return client
  }
  let failure: unknown
  try {
    try {
      const startup = qualifyApplicationStartup(plan, wheelhouse)
      evidence.currentBackendStartup = startup
      if ('sourceDigests' in startup)
        for (const [file, digest] of Object.entries(startup.sourceDigests))
          assert.equal(
            plan.sourceCommitments[file],
            digest,
            `UE_V2_CURRENT_STARTUP_SOURCE_NOT_BOUND:${file}`,
          )
    } catch (error) {
      evidence.currentBackendStartup = {
        startup: 'FAIL',
        runtimeDatabaseQualification: 'NOT_PROVEN',
        error: error instanceof Error ? error.message : String(error),
      }
      throw error
    }
    evidence.sourcePlanDigest = hash(JSON.stringify(plan))
    await emit('UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json', plan)
    containerId = docker(
      [
        'run',
        '-d',
        '--pull',
        'never',
        '--name',
        name,
        '--label',
        'nzila.mission=UE_BOOTSTRAP_V2_CLEANROOM',
        '--label',
        `nzila.qualification-owner=${ownership}`,
        '--memory',
        '2g',
        '--cpus',
        '2',
        '--tmpfs',
        '/var/lib/postgresql/data:rw,size=768m',
        '-p',
        '127.0.0.1::5432',
        '-e',
        'POSTGRES_PASSWORD',
        image,
      ],
      { ...process.env, POSTGRES_PASSWORD: password },
    )
    const binding = JSON.parse(
      docker(['inspect', '--format', '{{json .NetworkSettings.Ports}}', containerId]),
    )
    const port = Number(binding['5432/tcp'][0].HostPort)
    const config = { host: '127.0.0.1', port, user: 'postgres', password }
    let ready = false
    for (let attempt = 0; attempt < 40; attempt++) {
      const probe = new pg.Client({
        ...config,
        database: 'postgres',
        connectionTimeoutMillis: 1000,
      })
      try {
        await probe.connect()
        await probe.query('SELECT 1')
        admin = observeClient(probe)
        ready = true
        break
      } catch (error: unknown) {
        await probe.end()
        if (attempt === 39) throw error
        await delay(250)
      }
    }
    assert(ready && admin, 'UE_V2_CLEANROOM_NOT_RESPONSIVE')
    const roleSql = compileMinimumRoleProvisioningSql()
    await admin.query(roleSql)
    const database = async (suffix: string) => {
      const db = `ue_v2_clean_${suffix}`
      await admin!.query(`CREATE DATABASE ${quote(db)} OWNER ue_v2_owner`)
      const client = await connect({ ...config, database: db })
      return client
    }
    // Each proof retains its measured digest, then releases its disposable clone.
    // Keeping every 780-table clone and idle backend alive exceeded the former
    // one-gigabyte fixture limit (tmpfs pages count against container memory).
    const releaseDatabase = async (suffix: string, ...connections: pg.Client[]) => {
      assert.match(suffix, /^[a-z_]+$/)
      for (const client of connections) {
        await client.end()
        const index = clients.indexOf(client)
        assert.notEqual(index, -1, 'UE_V2_UNTRACKED_FIXTURE_CLIENT')
        clients.splice(index, 1)
      }
      await admin!.query(`DROP DATABASE ${quote(`ue_v2_clean_${suffix}`)}`)
    }
    const reference = await database('reference')
    await reference.query('BEGIN')
    const tracer = await beginManifestTrace(reference)
    await createCurrentState(reference, plan, tracer.hook)
    const trace = await tracer.finish()
    await reference.query('COMMIT')
    const expected = await inspectCatalog(reference)
    const nativeDependencies = await inspectNativeDependencies(reference)
    evidence.currentSchemaObjectCount = expected.length
    evidence.currentModelCompatibility = await verifyCurrentModels(reference, plan)
    evidence.sourceSecurityBlockers = security.blockers
    const manifest = await buildNativeManifest(reference, plan, expected, trace, { image, roleSql })
    writeFileSync(
      path.join(folder, 'UE_CANONICAL_SCHEMA_V2.json'),
      JSON.stringify({ ...manifest, nativeDependencies }, null, 2) + '\n',
    )
    writeFileSync(path.join(folder, 'UE_CANONICAL_SCHEMA_V2.md'), renderManifestMarkdown(manifest))
    evidence.nativeManifestQualification = {
      status: manifest.status,
      blockers: manifest.blockers,
      independentSource: manifest.qualification,
      measuredExecutions: trace.executions.length,
      instrumentationRemovedBeforeCatalogInspection: true,
    }
    const fresh = await database('fresh')
    evidence.freshBootstrap = await applyV2(fresh, plan, expected)
    evidence.freshDeclaredSource = await verifyDeclaredSource(fresh, plan)
    evidence.secondRunNoop = await applyV2(fresh, plan, expected)
    await fresh.query(
      'ALTER TABLE public.organization_members ADD COLUMN ue_v2_injected_drift text',
    )
    await assert.rejects(applyV2(fresh, plan, expected), /UE_V2_PRESENT_DRIFTED_OR_PARTIAL_DENIED/)
    evidence.driftDenial = 'PASS'
    await releaseDatabase('fresh', fresh)
    const partial = await database('partial')
    await partial.query('CREATE TABLE public.partial_state(id integer)')
    const partialBefore = catalogDigest(await inspectCatalog(partial))
    await assert.rejects(
      applyV2(partial, plan, expected),
      /UE_V2_PRESENT_DRIFTED_OR_PARTIAL_DENIED/,
    )
    assert.equal(catalogDigest(await inspectCatalog(partial)), partialBefore)
    evidence.partialStateDenial = 'PASS'
    await releaseDatabase('partial', partial)
    const rollbacks: Record<string, string> = {}
    for (const fault of ['verify', 'receipt', 'commit'] as const) {
      const client = await database(`rollback_${fault}`)
      const before = catalogDigest(await inspectCatalog(client))
      await assert.rejects(applyV2(client, plan, expected, fault))
      assert.equal(catalogDigest(await inspectCatalog(client)), before)
      rollbacks[fault] = 'PASS'
      await releaseDatabase(`rollback_${fault}`, client)
    }
    evidence.rollback = rollbacks
    const recreated = await database('recreated')
    await applyV2(recreated, plan, expected)
    const firstCatalog = catalogDigest(await inspectCatalog(recreated))
    await releaseDatabase('recreated', recreated)
    const recreatedAgain = await database('recreated')
    evidence.recreate = await applyV2(recreatedAgain, plan, expected)
    assert.equal(catalogDigest(await inspectCatalog(recreatedAgain)), firstCatalog)
    assert.equal(firstCatalog, catalogDigest(expected))
    evidence.destroyRecreate = {
      databaseDropped: true,
      sameSourcePlan: true,
      sameNativeCatalog: true,
    }
    evidence.determinism = 'PASS'
    await releaseDatabase('recreated', recreatedAgain)
    const delegationDriftDenials: string[] = []
    for (const [name, sql] of [
      ['missingOwner', `REVOKE ${quote(INSTALLER_FUNCTION_OWNER_ROLES[0])} FROM ue_v2_owner`],
      [
        'administrativeOwner',
        `GRANT ${quote(INSTALLER_FUNCTION_OWNER_ROLES[0])} TO ue_v2_owner WITH ADMIN TRUE`,
      ],
      ['extraExecutionPrincipal', 'GRANT union_eyes_runtime TO ue_v2_owner'],
    ]) {
      await reference.query('BEGIN')
      try {
        await reference.query(sql)
        const inspection = await qualifyNativePrivileges(reference, plan)
        assert(
          inspection.mismatches.includes('INSTALLER_FUNCTION_OWNER_DELEGATION_DRIFT'),
          `UE_V2_INSTALLER_DELEGATION_INJECTION_NOT_REJECTED:${name}`,
        )
        delegationDriftDenials.push(name)
      } finally {
        await reference.query('ROLLBACK')
      }
    }
    assert.equal(catalogDigest(await inspectCatalog(reference)), catalogDigest(expected))
    await admin.query(
      `CREATE ROLE ue_v2_fixture_installer LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}';
       GRANT ue_v2_owner TO ue_v2_fixture_installer WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;`,
    )
    const minimumExpected = await inspectCatalog(reference)
    const minimumDatabase = async (suffix: string) => {
      const operator = await database(`minimum_${suffix}`)
      if (currentPlanRequiresVector(plan)) {
        await operator.query("CREATE EXTENSION vector WITH VERSION '0.8.1'")
        await operator.query(VECTOR_FUNCTION_ACL_SQL)
      }
      const bridge = await compileExternalReadInstallerBridge(`ue_v2_clean_minimum_${suffix}`)
      await operator.query(bridge.provisionSql)
      const installer = await connect({
        ...config,
        user: 'ue_v2_fixture_installer',
        database: `ue_v2_clean_minimum_${suffix}`,
      })
      return { operator, installer }
    }
    const minimumOptions = { profile: 'PREPROVISIONED_NON_SUPERUSER' } as const
    // Port of the reviewed V11 restricted caller contract. Only actual constructing
    // applyV2 attempts receive the source-owned packet helper; receipt/denial paths
    // below never acquire a fresh callable endpoint.
    const minimumConstruct = async (
      target: { operator: pg.Client; installer: pg.Client },
      fault?: 'verify' | 'receipt' | 'commit',
    ) => {
      const { operator, installer } = target
      assert(operator instanceof pg.Client && installer instanceof pg.Client)
      assert.notEqual(operator, installer)
      const sourceDigest = hash(JSON.stringify(plan))
      const unchanged = () => {
        assert.equal(hash(JSON.stringify(plan)), sourceDigest, 'UE_V2_MINIMUM_PLAN_CHANGED')
        assertCurrentSourceCommitments(plan)
      }
      unchanged()
      const ready: string[] = []
      const onReady = (message: { status: string }) => ready.push(message.status)
      operator.connection.on('readyForQuery', onReady)
      let actual: pg.QueryResult<{ database: string; login: string; role: string; superuser: boolean; database_owner: string }>
      try {
        actual = await operator.query(`SELECT current_database() AS database,session_user::text AS login,current_user::text AS role,
          (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser,
          (SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname=current_database()) AS database_owner`)
      } finally {
        operator.connection.off('readyForQuery', onReady)
      }
      assert.equal(ready.at(-1), 'I', 'UE_V2_MINIMUM_OPERATOR_MUST_BE_IDLE')
      assert.equal(actual.rows.length, 1)
      const database = actual.rows[0].database
      assert.match(database, /^ue_v2_clean_[a-z0-9_]+$/)
      assert(database.length <= 63)
      assert.deepEqual(actual.rows[0], {
        database, login: 'postgres', role: 'postgres', superuser: true, database_owner: 'ue_v2_owner',
      })
      assert.deepEqual((await installer.query('SELECT current_database() AS database,session_user::text AS login,current_user::text AS role')).rows,
        [{ database, login: 'ue_v2_fixture_installer', role: 'ue_v2_fixture_installer' }])
      await assertMinimumInstaller(installer, { postgresMajor: 16, vectorRequired: currentPlanRequiresVector(plan) })
      const bridge = await compileExternalPacketInstallerBridge(database)
      assert.equal(bridge.constructSql, 'SELECT ue_v2_packet_installer.construct_packet();')
      assert.equal(bridge.helperFunctions.length, 1)
      assert.equal(bridge.helperFunctions[0].signature, 'ue_v2_packet_installer.construct_packet()')
      assert.equal(bridge.helperFunctions[0].owner, 'postgres')
      const execute = async (statement: string) => (await operator.query(statement)).rows
      const namespace = async () => (await operator.query("SELECT to_regnamespace('ue_v2_packet_installer')::text AS namespace")).rows[0].namespace
      assert.equal(await namespace(), null)
      let provisionAttempted = false
      let failed = false
      let failure: unknown
      let cleanupFailure: unknown
      try {
        provisionAttempted = true
        await operator.query('BEGIN')
        try {
          await operator.query(bridge.provisionSql)
          await assertExternalPacketInstallerBridge(bridge, execute)
          await operator.query('COMMIT')
        } catch (error) {
          try {
            await operator.query('ROLLBACK')
          } catch (rollbackError) {
            throw new AggregateError([error, rollbackError], 'UE_V2_MINIMUM_PACKET_PROVISION_ROLLBACK_FAILED', { cause: error })
          }
          throw error
        }
        const value = await applyV2(installer, plan, minimumExpected, fault, minimumOptions)
        assert.equal(await namespace(), null, 'UE_V2_MINIMUM_PACKET_HELPER_NOT_CONSUMED')
        assert.deepEqual((await operator.query(`SELECT has_schema_privilege('ue_external_packet_reader','public','CREATE') AS private_create,
          EXISTS(SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid IN(m.member,m.roleid) WHERE r.rolname='ue_external_packet_reader') AS private_memberships`)).rows,
          [{ private_create: false, private_memberships: false }])
        unchanged()
        return value
      } catch (error) {
        failed = true
        failure = error
        throw error
      } finally {
        if (provisionAttempted) {
          try {
            if (await namespace() !== null) {
              // A failed apply rolls back consumption. Drop only the source-attested
              // unchanged original helper; never repair or remove an unexpected one.
              await assertExternalPacketInstallerBridge(bridge, execute)
              await operator.query('BEGIN')
              try {
                await operator.query(bridge.cleanupSql)
                await operator.query('COMMIT')
              } catch (error) {
                try {
                  await operator.query('ROLLBACK')
                } catch (rollbackError) {
                  throw new AggregateError([error, rollbackError], 'UE_V2_MINIMUM_PACKET_CLEANUP_ROLLBACK_FAILED', { cause: error })
                }
                throw error
              }
            }
          } catch (error) {
            cleanupFailure = error
          }
        }
        if (cleanupFailure) {
          if (failed) throw new AggregateError([failure, cleanupFailure], 'UE_V2_MINIMUM_PACKET_AND_CLEANUP_FAILED')
          throw cleanupFailure
        }
      }
    }
    const minimum = await minimumDatabase('fresh')
    const installerIdentity = await minimum.installer.query<{
      session_user: string
      current_user: string
      superuser: boolean
      bypassrls: boolean
      createrole: boolean
      createdb: boolean
    }>(`SELECT session_user,current_user,rolsuper AS superuser,rolbypassrls AS bypassrls,
      rolcreaterole AS createrole,rolcreatedb AS createdb FROM pg_roles WHERE rolname=session_user`)
    assert.equal(installerIdentity.rows[0].session_user, 'ue_v2_fixture_installer')
    assert.equal(installerIdentity.rows[0].current_user, 'ue_v2_fixture_installer')
    for (const flag of ['superuser', 'bypassrls', 'createrole', 'createdb'] as const)
      assert.equal(installerIdentity.rows[0][flag], false)
    const privilegeDenials: string[] = []
    for (const [name, sql] of [
      ['createRole', 'CREATE ROLE ue_v2_forbidden_installer_role'],
      ['createDatabase', 'CREATE DATABASE ue_v2_clean_forbidden_installer'],
      ['setSuperuserRole', 'SET ROLE postgres'],
      ['bypassRls', 'ALTER ROLE ue_v2_fixture_installer BYPASSRLS'],
    ]) {
      await assert.rejects(minimum.installer.query(sql), { code: '42501' })
      privilegeDenials.push(name)
    }
    const minimumFresh = await minimumConstruct(minimum)
    const minimumNoop = await applyV2(
      minimum.installer,
      plan,
      minimumExpected,
      undefined,
      minimumOptions,
    )
    await minimum.operator.query(
      'ALTER TABLE public.organization_members ADD COLUMN ue_v2_injected_drift text',
    )
    await assert.rejects(
      applyV2(minimum.installer, plan, minimumExpected, undefined, minimumOptions),
      /UE_V2_PRESENT_DRIFTED_OR_PARTIAL_DENIED/,
    )
    await releaseDatabase('minimum_fresh', minimum.installer, minimum.operator)
    const minimumPartial = await minimumDatabase('partial')
    await minimumPartial.operator.query('CREATE TABLE public.partial_state(id integer)')
    const minimumPartialBefore = catalogDigest(await inspectCatalog(minimumPartial.operator))
    await assert.rejects(
      applyV2(minimumPartial.installer, plan, minimumExpected, undefined, minimumOptions),
      /UE_V2_PRESENT_DRIFTED_OR_PARTIAL_DENIED/,
    )
    assert.equal(catalogDigest(await inspectCatalog(minimumPartial.operator)), minimumPartialBefore)
    await releaseDatabase('minimum_partial', minimumPartial.installer, minimumPartial.operator)
    const minimumRollbacks: Record<string, string> = {}
    for (const fault of ['verify', 'receipt', 'commit'] as const) {
      const target = await minimumDatabase(`rollback_${fault}`)
      const before = catalogDigest(await inspectCatalog(target.operator))
      await assert.rejects(
        minimumConstruct(target, fault),
        fault === 'commit'
          ? { code: '23503' }
          : new RegExp(fault === 'verify' ? 'UE_V2_POSTCONDITION_DENIED' : 'UE_V2_RECEIPT_FAILURE'),
      )
      assert.equal(catalogDigest(await inspectCatalog(target.operator)), before)
      minimumRollbacks[fault] = 'PASS'
      await releaseDatabase(`minimum_rollback_${fault}`, target.installer, target.operator)
    }
    const minimumRecreated = await minimumDatabase('recreated')
    await minimumConstruct(minimumRecreated)
    const minimumFirstCatalog = catalogDigest(await inspectCatalog(minimumRecreated.operator))
    await releaseDatabase(
      'minimum_recreated',
      minimumRecreated.installer,
      minimumRecreated.operator,
    )
    const minimumRecreatedAgain = await minimumDatabase('recreated')
    await minimumConstruct(minimumRecreatedAgain)
    assert.equal(
      catalogDigest(await inspectCatalog(minimumRecreatedAgain.operator)),
      minimumFirstCatalog,
    )
    assert.equal(minimumFirstCatalog, catalogDigest(minimumExpected))
    await releaseDatabase(
      'minimum_recreated',
      minimumRecreatedAgain.installer,
      minimumRecreatedAgain.operator,
    )
    evidence.minimumInstaller = {
      result: 'PASS',
      profile: minimumOptions.profile,
      authenticatedLogin: installerIdentity.rows[0],
      operatorPreparedPrerequisites: {
        rolesAndExactMemberships: true,
        databaseOwner: 'ue_v2_owner',
        extension: currentPlanRequiresVector(plan) ? 'vector@0.8.1' : 'NOT_REQUIRED_BY_SOURCE_PLAN',
        extensionFunctionAcls: currentPlanRequiresVector(plan) ? true : 'NOT_APPLICABLE',
        installerFunctionOwnerDelegations: INSTALLER_FUNCTION_OWNER_ROLES,
        installerDelegationAdminOption: false,
      },
      privilegeDenials,
      independentDelegationDriftDenials: delegationDriftDenials,
      freshBootstrap: minimumFresh,
      secondRunNoop: minimumNoop,
      driftDenial: 'PASS',
      partialStateDenial: 'PASS',
      rollback: minimumRollbacks,
      destroyRecreateDeterminism: 'PASS',
      sameNativeCatalogAsOperatorReference: true,
      qualificationOnlyLoginMembershipObjects: 1,
      applicationRuntimeUsesInstallerOwner: false,
    }
    evidence.roleGrantSecurity = await roleProof(reference)
    evidence.applicationRequiredContract = await applicationProof(reference)
    await admin.query(
      `CREATE ROLE ue_v2_fixture_actor LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}'; CREATE ROLE ue_v2_fixture_system LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}'; GRANT union_eyes_runtime TO ue_v2_fixture_actor; GRANT union_eyes_system TO ue_v2_fixture_system`,
    )
    const runtimeActor = await connect({
      ...config,
      user: 'ue_v2_fixture_actor',
      database: 'ue_v2_clean_reference',
    })
    const systemActor = await connect({
      ...config,
      user: 'ue_v2_fixture_system',
      database: 'ue_v2_clean_reference',
    })
    if (plan.authExecution) {
      await admin.query(`
        CREATE ROLE ue_v2_fixture_auth_ordinary LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}';
        CREATE ROLE ue_v2_fixture_auth_legacy LOGIN INHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}';
        CREATE ROLE ue_v2_fixture_auth LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}';
        CREATE ROLE ue_v2_fixture_auth_system LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}';
        GRANT union_eyes_runtime TO ue_v2_fixture_auth_ordinary;
        GRANT union_eyes_system TO ue_v2_fixture_auth_legacy;
        GRANT ${quote(AUTH_EXECUTION_ROLES.gateway)} TO ue_v2_fixture_auth;
        GRANT ${quote(AUTH_EXECUTION_ROLES.systemGateway)} TO ue_v2_fixture_auth_system;
      `)
      const authClient = async (user: string) => {
        const client = await connect({ ...config, user, database: 'ue_v2_clean_reference' })
        return client
      }
      const ordinary = await authClient('ue_v2_fixture_auth_ordinary')
      const legacySystem = await authClient('ue_v2_fixture_auth_legacy')
      const auth = await authClient('ue_v2_fixture_auth')
      const authSystem = await authClient('ue_v2_fixture_auth_system')
      const beforeAuth = catalogDigest(await inspectCatalog(reference))
      evidence.authExecutionBoundary = await proveAuthExecutionBoundary({
        owner: reference,
        ordinary,
        legacySystem,
        auth,
        authSystem,
      })
      assert.equal(
        catalogDigest(await inspectCatalog(reference)),
        beforeAuth,
        'UE_V2_AUTH_PROOF_CATALOG_RESIDUE',
      )
    }
    const frameworkProof = plan.frameworkExecution
      ? await (async () => {
          await admin!.query(`
            CREATE ROLE ue_v2_fixture_framework_request LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}';
            CREATE ROLE ue_v2_fixture_framework_worker LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${password}';
            GRANT ${quote(FRAMEWORK_ROLES.gateway)} TO ue_v2_fixture_framework_request WITH INHERIT FALSE, SET TRUE;
            GRANT ${quote(FRAMEWORK_ROLES.workerGateway)} TO ue_v2_fixture_framework_worker WITH INHERIT FALSE, SET TRUE;
          `)
          const request = await connect({
            ...config,
            user: 'ue_v2_fixture_framework_request',
            database: 'ue_v2_clean_reference',
          })
          const worker = await connect({
            ...config,
            user: 'ue_v2_fixture_framework_worker',
            database: 'ue_v2_clean_reference',
          })
          const beforeFramework = catalogDigest(await inspectCatalog(reference))
          const proof = await proveFrameworkBoundary(
            {
              owner: reference,
              ordinary: runtimeActor,
              legacySystem: systemActor,
              request,
              worker,
            },
            plan,
            () => {
              if (!containerId || !wheelhouse)
                throw new Error('UE_V2_FRAMEWORK_APPLICATION_LOCAL_TARGET_REQUIRED')
              const proof = proveFrameworkApplication({
                containerId,
                wheelhouse,
                database: 'ue_v2_clean_reference',
                password,
                users: {
                  runtime: 'ue_v2_fixture_actor',
                  auth: 'ue_v2_fixture_auth',
                  request: 'ue_v2_fixture_framework_request',
                  worker: 'ue_v2_fixture_framework_worker',
                },
              })
              for (const [file, digest] of Object.entries(proof.sourceDigests))
                assert.equal(
                  plan.sourceCommitments[file],
                  digest,
                  `UE_V2_FRAMEWORK_APPLICATION_SOURCE_NOT_BOUND:${file}`,
                )
              return proof
            },
          )
          assert.equal(
            catalogDigest(await inspectCatalog(reference)),
            beforeFramework,
            'UE_V2_FRAMEWORK_PROOF_CATALOG_RESIDUE',
          )
          return proof
        })()
      : undefined
    evidence.frameworkExecutionBoundary = frameworkProof ?? { result: 'NOT_CONFIGURED' }
    const runtimeSessions = openRuntimeSessionFactory(
      reference,
      `postgresql://ue_v2_fixture_auth:${encodeURIComponent(password)}@127.0.0.1:${config.port}/ue_v2_clean_reference`,
      `postgresql://ue_v2_fixture_auth_system:${encodeURIComponent(password)}@127.0.0.1:${config.port}/ue_v2_clean_reference`,
    )
    let runtimeFailed = false
    let runtimeFailure: unknown
    try {
      evidence.runtimeSecurityComponentMatrix = await proveRuntimeSecurity(
        reference,
        runtimeActor,
        systemActor,
        plan,
        security.rules,
        frameworkProof,
        undefined,
        undefined,
        runtimeSessions,
      )
    } catch (error) {
      runtimeFailed = true
      runtimeFailure = error
      throw error
    } finally {
      try {
        await runtimeSessions.dispose()
      } catch (error) {
        if (runtimeFailed)
          throw new AggregateError(
            [runtimeFailure, error],
            'RUNTIME_MATRIX_AND_SESSION_CLEANUP_FAILED',
            { cause: runtimeFailure },
          )
        throw error
      }
    }
    evidence.systemMutationComponentMatrix = await proveIntegratedSystemMutations(plan)
    evidence.systemMutationFixtureRemoved = true
    assert.deepEqual(connectionFailures, [], 'UE_V2_CLEANROOM_CONNECTION_FAILURE')
    evidence.rlsRuntime = 'FAIL_FULL_CURRENT_TABLE_AND_ACTOR_QUALIFICATION_NOT_PROVEN'
    evidence.tenantIsolation = 'FAIL_FULL_CURRENT_TABLE_AND_ACTOR_QUALIFICATION_NOT_PROVEN'
    evidence.engineeringReadiness = 'FAIL'
    evidence.productionSecurityReadiness = 'FAIL'
    evidence.externalGates = []
  } catch (error: unknown) {
    failure = error
    evidence.failure = error instanceof Error ? error.message : String(error)
    if (
      error instanceof Error &&
      error.message === 'UE_V2_PARTIAL_PREINSTALL_DENIED' &&
      error.cause &&
      typeof error.cause === 'object' &&
      'unexpectedObjects' in error.cause
    )
      evidence.failureDetails = error.cause
    evidence.engineeringReadiness = 'FAIL'
    evidence.productionSecurityReadiness = 'FAIL'
  } finally {
    const cleanupFailures: string[] = []
    const ended = await Promise.allSettled(
      [...clients, ...(admin ? [admin] : [])].map((client) => client.end()),
    )
    for (const result of ended)
      if (result.status === 'rejected') cleanupFailures.push(String(result.reason))
    if (containerId) {
      try {
        const inspected = JSON.parse(docker(['inspect', containerId])) as {
          Id: string
          Name: string
          State: { OOMKilled: boolean }
          Config: { Labels: Record<string, string> }
        }[]
        assert.equal(inspected[0].Id, containerId)
        assert.equal(inspected[0].Name, `/${name}`)
        assert.equal(inspected[0].Config.Labels['nzila.mission'], 'UE_BOOTSTRAP_V2_CLEANROOM')
        assert.equal(inspected[0].Config.Labels['nzila.qualification-owner'], ownership)
        evidence.cleanRoomContainerOomKilled = inspected[0].State.OOMKilled
        assert.equal(inspected[0].State.OOMKilled, false, 'UE_V2_CLEANROOM_CONTAINER_OOM')
      } catch (error) {
        cleanupFailures.push(String(error))
      }
      // Ownership is checked again independently: a resource failure must not
      // skip cleanup, while an ownership failure must never authorize removal.
      try {
        const labels = JSON.parse(
          docker(['inspect', '--format', '{{json .Config.Labels}}', containerId]),
        ) as Record<string, string>
        assert.equal(labels['nzila.mission'], 'UE_BOOTSTRAP_V2_CLEANROOM')
        assert.equal(labels['nzila.qualification-owner'], ownership)
        docker(['rm', '-f', '-v', containerId])
        evidence.cleanRoomContainerRemoved = true
      } catch (error) {
        cleanupFailures.push(String(error))
      }
    }
    evidence.connectionFailures = connectionFailures
    evidence.cleanupFailures = cleanupFailures
    if (connectionFailures.length || cleanupFailures.length) {
      failure ??= new Error('UE_V2_CLEANROOM_RESOURCE_OR_CLEANUP_FAILURE')
      evidence.failure ??= String(failure)
      evidence.engineeringReadiness = 'FAIL'
      evidence.productionSecurityReadiness = 'FAIL'
    }
    await emit('UE_BOOTSTRAP_V2_RUNTIME_EVIDENCE.json', evidence)
  }
  if (failure) throw failure
  process.stdout.write(
    `${JSON.stringify({
      currentSchemaObjectCount: evidence.currentSchemaObjectCount,
      freshBootstrap: evidence.freshBootstrap,
      secondRunNoop: evidence.secondRunNoop,
      engineeringReadiness: evidence.engineeringReadiness,
      productionSecurityReadiness: evidence.productionSecurityReadiness,
      evidence: 'UE_BOOTSTRAP_V2_RUNTIME_EVIDENCE.json',
    })}\n`,
  )
  return evidence
}

async function roleProof(client: pg.Client) {
  const roles = await client.query<{
    rolname: string
    rolsuper: boolean
    rolbypassrls: boolean
    rolcreaterole: boolean
    rolcreatedb: boolean
  }>(
    "SELECT rolname,rolsuper,rolbypassrls,rolcreaterole,rolcreatedb FROM pg_roles WHERE rolname IN ('ue_v2_owner','union_eyes_runtime','union_eyes_system')",
  )
  assert.equal(roles.rows.length, 3)
  assert(
    roles.rows.every(
      (role) => !role.rolsuper && !role.rolbypassrls && !role.rolcreaterole && !role.rolcreatedb,
    ),
  )
  const schema = await client.query<{ allowed: boolean }>(
    "SELECT has_schema_privilege('union_eyes_runtime','public','CREATE') allowed",
  )
  assert.equal(schema.rows[0].allowed, false)
  const functions = await client.query(
    "SELECT p.oid::regprocedure::text FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prosecdef",
  )
  return {
    status: functions.rows.length
      ? 'REQUIRES_PRIVILEGED_FUNCTION_REVIEW'
      : 'PASS_FOR_CANDIDATE_ROLES',
    privilegedFunctions: functions.rows,
  }
}
async function applicationProof(client: pg.Client) {
  const contract = JSON.parse(
    readFileSync(
      path.join(
        root,
        'apps',
        'union-eyes',
        'db',
        'schema-authority',
        'runtime-required-contract.json',
      ),
      'utf8',
    ),
  ) as { entries: { schema: string; table: string; column: string }[] }
  const columns = await client.query<{ schema: string; table: string; column: string }>(
    `SELECT table_schema AS schema,table_name AS table,column_name AS column FROM information_schema.columns`,
  )
  const missing = contract.entries.filter(
    (entry) =>
      !columns.rows.some(
        (row) =>
          row.schema === entry.schema && row.table === entry.table && row.column === entry.column,
      ),
  )
  return {
    status: missing.length ? 'FAIL' : 'PASS_REQUIRED_FIELD_SUBSET',
    missing,
    fullApplicationStartup: 'NOT_PROVEN',
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  runCleanRoom()
    .then((evidence) => {
      process.exitCode = qualificationExitCode(evidence)
      if (process.exitCode !== 0)
        process.stderr.write(
          'UE_V2_ENGINEERING_QUALIFICATION_FAILED: see persisted runtime evidence\n',
        )
    })
    .catch((error: unknown) => {
      console.error(error)
      process.exitCode = 1
    })
