/** Dedicated staging-only forward upgrade. The image carries a qualified target
 * export and source-generated catalog queries. No seed/reset/restore operation
 * exists here. `apply` requires the exact successful rehearsal's plan digest. */
import fs from 'node:fs'
const emit=(message:string)=>process.stdout.write(message+'\n')
import path from 'node:path'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import pg from 'pg'
import { assertForwardOperatorAssetInventory } from './lib/ue-v2-forward-operator-package-contract.mjs'
import { canonicalCatalogObject } from '../../apps/union-eyes/scripts/bootstrap-v2/catalog-normalization'
import { prepareCanonicalManagedForwardSource,prepareCanonicalManagedForwardInitialMetadataLease,withCanonicalManagedForwardFinalMetadataRead,bindCanonicalManagedForwardSource } from './lib/union-eyes-current-admission-source'
import type { V2Plan } from '../../apps/union-eyes/scripts/bootstrap-v2/source'
import {
  assertForwardPreimage,
  executeForwardUpgrade,
  forwardDigest,
  normalizeForwardCatalog,
  verifyForwardTarget,
  FORWARD_EVENT_CATALOG_QUERY,
  forwardUpgradeFailure,
  type ForwardUpgradeBundle,
} from './lib/ue-v2-forward-upgrade-runtime'

interface OperatorPackageSource {applicationSourceSha:string;applicationTreeSha:string;sourcePlanFileSha256:string;sourcePlanDigest:string;applicationImageRef:string|null;operatorSourceSha:string;sourceAdmissionSha256:string|null;changeRecordSha256:string|null}
declare const UE_FORWARD_APPLICATION_ADMISSION:OperatorPackageSource
declare const UE_FORWARD_OPERATOR_QUALIFICATION:OperatorPackageSource
// Build-only macros. Qualification assembly never supplies an admission object;
// no environment variable can change a package's phase or candidate.
const ADMISSION=typeof UE_FORWARD_APPLICATION_ADMISSION==='undefined'?null:Object.freeze(UE_FORWARD_APPLICATION_ADMISSION)
const QUALIFICATION=typeof UE_FORWARD_OPERATOR_QUALIFICATION==='undefined'?null:Object.freeze(UE_FORWARD_OPERATOR_QUALIFICATION)
const PACKAGE_SOURCE=ADMISSION??QUALIFICATION
const APPLICATION_SOURCE=PACKAGE_SOURCE?.applicationSourceSha??null
const PLAN_DIGEST=PACKAGE_SOURCE?.sourcePlanDigest??null
const HOST = 'nzila-ue-v2-staging-db-d562ba7f.postgres.database.azure.com'
const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex')
let commitAttempted = false,
  commitAcknowledged = false
let failureStage = 'configuration'

async function readQualifiedManagedPackage(root:string,operatorSource:string){
  assert(PACKAGE_SOURCE&&!(ADMISSION&&QUALIFICATION),'UE_UPGRADE_PACKAGE_SOURCE_BINDING_REQUIRED')
  assert.equal(operatorSource,PACKAGE_SOURCE.operatorSourceSha,'UE_UPGRADE_OPERATOR_BUILD_BINDING_REQUIRED')
  failureStage = 'qualified-assets'
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'))
  assert.equal(manifest.version, 2)
  assert.equal(manifest.applicationSourceSha, APPLICATION_SOURCE)
  assert.equal(manifest.operatorSourceSha, operatorSource)
  assert.equal(manifest.sourcePlanDigest, PLAN_DIGEST)
  assert.equal(manifest.sourceAdmissionSha256,PACKAGE_SOURCE.sourceAdmissionSha256)
  assert.equal(manifest.changeRecordSha256,PACKAGE_SOURCE.changeRecordSha256)
  assert.equal(manifest.currentPlan.sha256,PACKAGE_SOURCE.sourcePlanFileSha256)
  assertForwardOperatorAssetInventory(manifest,{qualificationOnly:QUALIFICATION!==null})
  for (const [file, digest] of Object.entries(manifest.files) as [string, string][]) {
    assert(/^(?:(?:baseline\/)?[a-z][a-z-]*\.(?:json|sql)|schema\.sql)$/.test(file), 'UE_UPGRADE_ASSET_NAME_REFUSED')
    assert(fs.lstatSync(path.join(root,file)).isFile(), 'UE_UPGRADE_REGULAR_ASSET_REQUIRED')
    assert.equal(
      sha(fs.readFileSync(path.join(root, file))),
      digest,
      `UE_UPGRADE_ASSET_HASH:${file}`,
    )
  }
  const buildBinding=JSON.parse(fs.readFileSync(path.join(root,'operator-build-binding.json'),'utf8'))
  assert.equal(buildBinding.schema,ADMISSION?'UE_STAGING_FORWARD_OPERATOR_BUILD_BINDING/1':'UE_STAGING_FORWARD_OPERATOR_QUALIFICATION_BINDING/1')
  for(const [key,value] of Object.entries(PACKAGE_SOURCE))assert.deepEqual(buildBinding[key],value,'UE_UPGRADE_EMBEDDED_BUILD_BINDING_CHANGED:'+key)
  assert(manifest.managedSourceInputs && manifest.currentPlan && manifest.normalSourceBound===true,'UE_UPGRADE_MANAGED_SOURCE_PACKAGE_REQUIRED')
  assert.equal(manifest.currentPlan.path,path.join(root,'source-plan.json'))
  for(const [key,name] of Object.entries({baselineManifest:'baseline/manifest.json',baselineLayout:'baseline/layout.json',currentDump:'schema.sql',forwardBundle:'source-forward-bundle.json'}))assert.equal(manifest.managedSourceInputs[key]?.path,path.join(root,name),'UE_UPGRADE_MANAGED_INPUT_PATH_REFUSED')
  const plan=JSON.parse(fs.readFileSync(manifest.currentPlan.path,'utf8')) as V2Plan
  assert.equal(sha(fs.readFileSync(manifest.currentPlan.path)),manifest.currentPlan.sha256)
  assert.equal(sha(JSON.stringify(plan)),PLAN_DIGEST)
  const bundle=JSON.parse(fs.readFileSync(manifest.managedSourceInputs.forwardBundle.path,'utf8')) as ForwardUpgradeBundle
  assert.equal(sha(fs.readFileSync(manifest.managedSourceInputs.forwardBundle.path)),manifest.managedSourceInputs.forwardBundle.sha256)
  assert.equal(bundle.applicationSourceSha,APPLICATION_SOURCE);assert.equal(bundle.catalogSourceSha,operatorSource);assert.equal(bundle.sourcePlanDigest,PLAN_DIGEST)
  const managedSource=await prepareCanonicalManagedForwardSource(plan,manifest.managedSourceInputs)
  const qualified = JSON.parse(
    fs.readFileSync(path.join(root, 'export-qualification.json'), 'utf8'),
  )
  assert.equal(qualified.applicationSourceSha, operatorSource)
  assert.equal(qualified.sourcePlanDigest, PLAN_DIGEST)
  assert.equal(qualified.localOnly, true)
  assert.equal(qualified.restoredDump, 'PASS')
  assert.equal(qualified.repeat, 'NOOP')
  assert.equal(qualified.restoredRepeat, 'NOOP')
  assert.equal(qualified.privilegeStatus, 'PASS_PUBLIC_AND_AUTH_NATIVE_PRIVILEGES')
  assert.deepEqual(qualified.privilegeMismatches, [])
  const target = JSON.parse(fs.readFileSync(path.join(root, 'expected-catalog.json'), 'utf8'))
  assert.equal(
    sha(JSON.stringify(target.map(canonicalCatalogObject))),
    qualified.catalogDigest,
    'UE_UPGRADE_QUALIFIED_CATALOG_HASH',
  )
  const dump = fs.readFileSync(path.join(root, 'schema.sql'), 'utf8')
  assert.equal(sha(dump), qualified.files['schema.sql'].sha256)
  const queries: string[] = JSON.parse(
    fs.readFileSync(path.join(root, 'catalog-queries.json'), 'utf8'),
  )
  assert(
    queries.length >= 20 && queries.every((sql) => /^\s*SELECT\s/i.test(sql)),
    'UE_UPGRADE_READONLY_QUERY_PROGRAM_REQUIRED',
  )
  if (!queries.includes(FORWARD_EVENT_CATALOG_QUERY)) queries.push(FORWARD_EVENT_CATALOG_QUERY)
  return{managedSource,bundle,plan,queries,operatorBindingSha256:manifest.files['operator-build-binding.json']}
}

async function main() {
  if(process.argv.includes('--verify-package-assets')){
    assert.deepEqual(process.argv.slice(2),['--verify-package-assets'],'UE_UPGRADE_OFFLINE_ARGUMENTS_REFUSED')
    assert(PACKAGE_SOURCE,'UE_UPGRADE_PACKAGE_SOURCE_BINDING_REQUIRED')
    const checked=await readQualifiedManagedPackage(process.env.UE_UPGRADE_ASSETS??'/app/ue-forward-upgrade/assets',PACKAGE_SOURCE.operatorSourceSha)
    emit('UE_UPGRADE_PACKAGE_ASSETS '+JSON.stringify({status:QUALIFICATION?'PASS_UNADMITTED_PACKAGE_ASSEMBLY_ONLY':'PASS_OFFLINE_PACKAGE_SOURCE_RESOLUTION_ONLY',qualificationOnly:QUALIFICATION!==null,admitted:ADMISSION!==null,applicationSourceSha:APPLICATION_SOURCE,operatorSourceSha:PACKAGE_SOURCE.operatorSourceSha,sourcePlanDigest:PLAN_DIGEST,sourceCommitments:Object.keys(checked.plan.sourceCommitments).length,databaseQueried:false,ddlExecuted:false,stagingAcceptance:false,productionDeployment:false}))
    return
  }
  const operation = process.env.UE_UPGRADE_OPERATION
  assert(
    ['preflight', 'rehearse', 'apply'].includes(operation ?? ''),
    'UE_UPGRADE_OPERATION_REQUIRED',
  )
  assert.equal(process.env.UE_ENVIRONMENT, 'staging', 'UE_UPGRADE_STAGING_ONLY')
  assert(ADMISSION&&!QUALIFICATION,'UE_UPGRADE_SOURCE_NOT_ADMITTED')
  assert.equal(process.env.PGHOST, HOST, 'UE_UPGRADE_STAGING_HOST_ONLY')
  assert.equal(process.env.PGDATABASE, 'ue_v2_staging', 'UE_UPGRADE_STAGING_DATABASE_ONLY')
  assert.equal(process.env.PGUSER, 'uev2admin', 'UE_UPGRADE_ORIGINAL_OPERATOR_ONLY')
  assert(process.env.PGPASSWORD, 'UE_UPGRADE_OPERATOR_PASSWORD_REQUIRED')
  assert(process.env.UE_UPGRADE_READ_DATABASE_URL, 'UE_UPGRADE_REAL_RUNTIME_CONNECTION_REQUIRED')
  const runtimeUrl = new URL(process.env.UE_UPGRADE_READ_DATABASE_URL)
  assert(
    ['postgres:', 'postgresql:'].includes(runtimeUrl.protocol) &&
      runtimeUrl.hostname === HOST &&
      runtimeUrl.pathname === '/ue_v2_staging' &&
      decodeURIComponent(runtimeUrl.username) === 'ue_staging_runtime',
    'UE_UPGRADE_RUNTIME_IDENTITY_REFUSED',
  )
  const operatorSource = process.env.UE_UPGRADE_OPERATOR_SOURCE_SHA
  assert(
    operatorSource && /^[a-f0-9]{40}$/.test(operatorSource),
    'UE_UPGRADE_OPERATOR_SOURCE_REQUIRED',
  )
  const {managedSource,bundle,queries,operatorBindingSha256}=await readQualifiedManagedPackage(process.env.UE_UPGRADE_ASSETS??'/app/ue-forward-upgrade/assets',operatorSource)
  const operatorConfiguration = {
    host: HOST,
    database: 'ue_v2_staging',
    user: 'uev2admin',
    password: process.env.PGPASSWORD,
    port: 5432,
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
    application_name: 'CHG-2026-0114-preserve-data-forward-upgrade',
  }
  const c = new pg.Client(operatorConfiguration)
  const reader = new pg.Client({
    host: HOST,
    database: 'ue_v2_staging',
    user: 'ue_staging_runtime',
    password: decodeURIComponent(runtimeUrl.password),
    port: 5432,
    options: '-c role=union_eyes_runtime',
    ssl: { rejectUnauthorized: true },
    connectionTimeoutMillis: 15000,
    application_name: 'CHG-2026-0114-read-only-preflight',
  })
  let transaction = false,
    readerTransaction = false
  try {
    failureStage = 'runtime-read-only-preflight'
    await reader.connect()
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    readerTransaction = true
    await reader.query('SET LOCAL search_path=pg_catalog,public')
    const actor = (
      await reader.query(`SELECT current_user::text AS actor,session_user::text AS login,
        (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=current_user) AS actor_privileged,
        (SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname=session_user) AS login_privileged`)
    ).rows[0]
    assert(
      actor.actor === 'union_eyes_runtime' && actor.login === 'ue_staging_runtime',
      'UE_UPGRADE_RUNTIME_PRINCIPAL_MISMATCH',
    )
    assert.equal(actor.actor_privileged, false, 'UE_UPGRADE_RUNTIME_ROLE_PRIVILEGED')
    assert.equal(actor.login_privileged, false, 'UE_UPGRADE_RUNTIME_LOGIN_PRIVILEGED')
    const version = Number(
      (await reader.query("SELECT current_setting('server_version_num') AS version")).rows[0]
        .version,
    )
    assert(version >= 160000 && version < 170000, 'UE_UPGRADE_POSTGRES_16_REQUIRED')
    assert.deepEqual(queries,bundle.catalogQueries,'UE_UPGRADE_FIXED_QUERY_PROGRAMME_CHANGED')
    await assertForwardPreimage(reader,bundle)
    const before=bundle.before,statements=bundle.statements
    const planDigest = forwardDigest(statements),
      beforeDigest = forwardDigest(normalizeForwardCatalog(before))
    const common = {
      operation,
      changeRecord: 'CHG-2026-0114',
      applicationSourceSha: APPLICATION_SOURCE,
      operatorSourceSha: operatorSource,
      executionRunId: process.env.UE_UPGRADE_RUN_ID,
      executionJobName: process.env.UE_UPGRADE_JOB_NAME,
      sourcePlanDigest: PLAN_DIGEST,
      sourceAdmissionSha256:ADMISSION.sourceAdmissionSha256,changeRecordSha256:ADMISSION.changeRecordSha256,applicationImageRef:ADMISSION.applicationImageRef,operatorBindingSha256,
      beforeDigest,
      planDigest,
      statements: statements.length,
      baseReleaseAcceptance: 'NOT_PROVEN_BY_DATABASE_UPGRADE',
      productionDeployment: false,
    }
    failureStage = 'original-metadata-rolled-back-lease'
    const metadata=new pg.Client({...operatorConfiguration,ssl:{rejectUnauthorized:true},application_name:'CHG-2026-0114-original-metadata-read'})
    try{await metadata.connect()}catch(error){await metadata.end().catch(()=>{});throw error}
    const initialMetadataLease=await prepareCanonicalManagedForwardInitialMetadataLease(managedSource,reader,metadata,bundle)
    await reader.query('ROLLBACK');readerTransaction=false
    if (operation === 'preflight') {
      emit(
        'UE_UPGRADE_RECEIPT ' +
          JSON.stringify({
            status: 'PASS_STAGING_SOURCE_AND_ROLLED_BACK_METADATA_PREFLIGHT',
            temporaryPrivilegesRemoved:true,metadataReadScopedAndRolledBack:true,businessDmlExecuted:false,forwardDdlExecuted:false,
            ...common,
            changesCommitted: false,
          }),
      )
      return
    }
    if (operation === 'apply') {
      assert.equal(
        process.env.UE_UPGRADE_CONFIRM,
        `UPGRADE ue_v2_staging PRESERVING ROWS FOR ${APPLICATION_SOURCE}`,
        'UE_UPGRADE_CONFIRMATION_REQUIRED',
      )
      assert.equal(
        process.env.UE_UPGRADE_EXPECTED_PLAN_DIGEST,
        planDigest,
        'UE_UPGRADE_SUCCESSFUL_REHEARSAL_PLAN_REQUIRED',
      )
      assert.equal(
        process.env.UE_UPGRADE_EXPECTED_BEFORE_DIGEST,
        beforeDigest,
        'UE_UPGRADE_REHEARSAL_PREIMAGE_CHANGED',
      )
    }
    failureStage = 'operator-transaction'
    await c.connect()
    await c.query('BEGIN')
    transaction = true
    const result = await executeForwardUpgrade(c, bundle,{managedSource,initialMetadataLease})
    failureStage = operation === 'apply' ? 'commit' : 'rehearsal-rollback'
    if (operation === 'apply') commitAttempted = true
    await c.query(operation === 'apply' ? 'COMMIT' : 'ROLLBACK')
    transaction = false
    if (operation === 'apply') commitAcknowledged = true
    failureStage = 'post-transaction-verification'
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    readerTransaction = true
    await reader.query('SET LOCAL search_path=pg_catalog,public')
    let finalQualification
    if (operation === 'rehearse') {
      await assertForwardPreimage(reader, bundle)
    } else {
      const metadata=new pg.Client({...operatorConfiguration,ssl:{rejectUnauthorized:true},application_name:'CHG-2026-0114-final-metadata-read'})
      try{await metadata.connect()}catch(error){await metadata.end().catch(()=>{});throw error}
      finalQualification=await withCanonicalManagedForwardFinalMetadataRead(managedSource,reader,metadata,bundle,async clients=>{
        const bound=await bindCanonicalManagedForwardSource(managedSource,clients,bundle)
        return verifyForwardTarget(reader,bundle,'FINAL',bound)
      })
    }
    await reader.query('ROLLBACK')
    readerTransaction = false
    emit(
      'UE_UPGRADE_RECEIPT ' +
        JSON.stringify({
          status:
            operation === 'apply'
              ? 'PASS_STAGING_FORWARD_UPGRADE'
              : 'PASS_STAGING_TRANSACTIONAL_REHEARSAL',
          ...common,
          ...result,
          finalQualification,
          changesCommitted: operation === 'apply',
          fullRollbackVerified: operation === 'rehearse',
        }),
    )
  } finally {
    if (transaction) await c.query('ROLLBACK').catch(() => {})
    if (readerTransaction) await reader.query('ROLLBACK').catch(() => {})
    await c.end().catch(() => {})
    await reader.end().catch(() => {})
  }
}
main().catch((error) => {
  console.error(
    'UE_UPGRADE_RECEIPT ' +
      JSON.stringify({
        status: 'FAIL',
        code: (error as { code?: string })?.code ?? 'UNKNOWN',
        operation: process.env.UE_UPGRADE_OPERATION,
        operatorSourceSha: process.env.UE_UPGRADE_OPERATOR_SOURCE_SHA,
        applicationSourceSha: APPLICATION_SOURCE,
        executionRunId: process.env.UE_UPGRADE_RUN_ID,
        executionJobName: process.env.UE_UPGRADE_JOB_NAME,
        failure: forwardUpgradeFailure(error),
        failureStage,
        changesQualified: false,
        changesCommitted: commitAcknowledged ? true : commitAttempted ? null : false,
        productionDeployment: false,
      }),
  )
  process.exitCode = 1
})
