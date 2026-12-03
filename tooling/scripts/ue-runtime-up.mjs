#!/usr/bin/env node
/**
 * Reproducible local runtime for Union Eyes acceptance: the real Next.js app, native PostgreSQL, deterministic QA fixtures.
 *
 *   node --import tsx tooling/scripts/ue-runtime-up.mjs up --canonical-current --fresh # database, migrations, seed, platform sandbox DB, app, wait healthy
 *   node --import tsx tooling/scripts/ue-runtime-up.mjs db --canonical-current --fresh # only the native combined DB fixture; no Next server
 *   node tooling/scripts/ue-runtime-up.mjs test    # run the Playwright runtime acceptance (desktop, tablet, mobile)
 *   node tooling/scripts/ue-runtime-up.mjs restart-check  # file a case, restart the app, prove it persisted
 *   node --import tsx tooling/scripts/ue-runtime-up.mjs all --canonical-current --fresh # up, then test, then restart-check
 *   node tooling/scripts/ue-runtime-up.mjs down    # stop the app and the database container
 *   node tooling/scripts/ue-runtime-up.mjs env     # print the environment the app and the tests use
 *
 * Needs Docker, Python (Django backend migrations), Node and pnpm. Options: --port-db 55430 --port-app 3002 --runtime-id worktree --fresh --prod --rebuild --redis --azurite
 * (--prod builds and serves the production bundle, the reliable mode for repeated acceptance runs).
 *
 * Set TSX_TSCONFIG_PATH=apps/union-eyes/tsconfig.json for canonical commands.
 * Current canonical QA is fresh-only and PG16-only. Existing targets are refused;
 * --legacy-bootstrap selects the historical migration caller explicitly.
 * LOCAL ONLY. It uses an owned disposable container, separate bounded login credentials, and real password/MFA sessions.
 * The NAR audit store is a local sandbox (never immutable) and the
 * sandbox platform database refuses the relaxation unless its name ends in _sandbox.
 */
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync, statfsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { hasOwnedContainerLabels, UE_DISPOSABLE_MISSION } from './lib/ue-disposable-container-ownership.mjs'
import { resetRestartCaseHandoff, requireRestartCaseHandoff } from './lib/ue-runtime-restart-handoff.mjs'
import { fileURLToPath } from 'node:url'
import pg from 'pg'
import { createRequire } from 'node:module'
import {deriveRuntimeCredentials,runtimeDatabaseUrl,planRuntimeLoginProvisioning,RUNTIME_OPERATOR,RUNTIME_LOGIN_BINDINGS,RUNTIME_NAR_LOGIN,LEGACY_RUNTIME_DATABASE,CANONICAL_RUNTIME_DATABASE} from './lib/ue-runtime-canonical-auth.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const APP = join(ROOT, 'apps', 'union-eyes')
const STATE_ROOT = join(ROOT, '.ue-runtime')
const args = process.argv.slice(2)
const command = args.find((a) => !a.startsWith('--')) ?? 'all'
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : fallback
}
const PORT_DB = Number(opt('port-db', '55430'))
const PORT_APP = Number(opt('port-app', '3002'))
const FRESH = args.includes('--fresh')
// A production build (next build + next start) is the reliable runtime: the dev server stalls under repeated acceptance runs.
const PROD = args.includes('--prod')
const REBUILD = args.includes('--rebuild')
// --redis adds a real Redis container so rate limiting and the cache run against the real dependency (and can be stopped to test degradation).
const REDIS = args.includes('--redis')
const PORT_REDIS = Number(opt('port-redis', '56379'))
// --azurite adds the public Azurite emulator and the repository's ClamAV HTTP adapter. The key is Microsoft's published
// emulator key, never an Azure secret. A production process accepts it only for this loopback fixture.
const AZURITE = args.includes('--azurite')
const PORT_AZURITE = Number(opt('port-azurite', '10000'))
const PORT_CLAMAV = Number(opt('port-clamav', '3310'))
const PORT_CLAMAV_HTTP = Number(opt('port-clamav-http', '18080'))
export const AZURITE_FIXTURE_ACCOUNT = 'devstoreaccount1'
export const AZURITE_FIXTURE_KEY = 'Eby8vdM02xNOcqFlqUwJPLlmEtlCDXJ1OUzFT50uSRZ6IFsuFq2UVErCz4I6tq/K1SZFPTOtr/KBHBeksoGMGw==' // gitleaks:allow Microsoft's published Azurite emulator key, not a credential
const CLAMAV_IMAGE = 'clamav/clamav@sha256:cbc30de94b6e9b33ac14136ff45306cee02a1f9ae522394a3cc5b9215d1affe9'
const RUNTIME_ID = opt('runtime-id', '')
if (RUNTIME_ID && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(RUNTIME_ID)) {
  throw new Error('Runtime ID must be 1-32 lowercase letters, digits, or hyphens')
}
const STATE = RUNTIME_ID ? join(STATE_ROOT,'runs',RUNTIME_ID) : STATE_ROOT
const runtimeName = (base) => RUNTIME_ID ? `${base}-${RUNTIME_ID}` : base
const REDIS_CONTAINER = runtimeName('ue-runtime-redis')
const AZURITE_CONTAINER = runtimeName('ue-runtime-azurite')
const CLAMAV_CONTAINER = runtimeName('ue-runtime-clamav')
const CONTAINER = runtimeName('ue-runtime-pg')
const POSTGRES_VERSION = opt('postgres-version', '16')
const CANONICAL_CURRENT = args.includes('--canonical-current')
const LEGACY_BOOTSTRAP = args.includes('--legacy-bootstrap')
const HISTORICAL_QUALIFICATION = args.includes('--historical-qualification-prefix')
if (HISTORICAL_QUALIFICATION && (command !== 'db' || !LEGACY_BOOTSTRAP || CANONICAL_CURRENT || !FRESH || !/^hist-[a-z0-9-]{1,26}$/.test(RUNTIME_ID) || PROD || REDIS || POSTGRES_VERSION !== '16'))
  throw new Error('Historical qualification requires fresh named hist-* PG16 db-only legacy mode')
const APP_DB = CANONICAL_CURRENT ? CANONICAL_RUNTIME_DATABASE : LEGACY_RUNTIME_DATABASE
if (CANONICAL_CURRENT && LEGACY_BOOTSTRAP) throw new Error('UE_CANONICAL_QA_MODE_AMBIGUOUS')
if (CANONICAL_CURRENT && POSTGRES_VERSION !== '16') throw new Error('UE_CANONICAL_QA_POSTGRES16_REQUIRED')
if (CANONICAL_CURRENT && !FRESH) throw new Error('UE_CANONICAL_QA_FRESH_FLAG_REQUIRED')
if ((CANONICAL_CURRENT || HISTORICAL_QUALIFICATION) && resolve(process.env.TSX_TSCONFIG_PATH ?? '') !== join(APP, 'tsconfig.json')) throw new Error('UE_CANONICAL_QA_APP_TSCONFIG_REQUIRED')
// Child commands may change cwd (including pnpm --filter); retain the validated app config.
if (CANONICAL_CURRENT) process.env.TSX_TSCONFIG_PATH = join(APP, 'tsconfig.json')
if (!['15', '16'].includes(POSTGRES_VERSION)) throw new Error('Only PostgreSQL 15 and 16 are supported for disposable QA fixtures')
const PLATFORM_DB = 'ue_platform_sandbox'
const isWin = process.platform === 'win32'
// Only the Windows .cmd shims (pnpm, npx) need a shell; with a shell, arguments that contain spaces are split apart.
const useShell = (cmd) => isWin && /^(pnpm|npx)$/.test(cmd)

/** Disposable credentials, generated on first use and kept (git-ignored) with the runtime state; nothing is committed. */
function secrets() {
  mkdirSync(STATE_ROOT, { recursive: true,mode:0o700 })
  const file = join(STATE_ROOT, 'secrets.json')
  if (!existsSync(file)) {
    const token = () => randomBytes(24).toString('hex')
    writeFileSync(file, JSON.stringify({ db: token(), auth: token(), voting: token(), nar: token(), seal: token() }), { mode: 0o600 })
  }
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  // Older runtimes predate the correspondence seal key; add it once, keeping every other secret.
  if (!stored.seal) {
    stored.seal = randomBytes(24).toString('hex')
    writeFileSync(file, JSON.stringify(stored), { mode: 0o600 })
  }
  return stored
}

/** Opaque per-worktree owner key. Only containers with this exact label may be reused or removed. */
function runtimeOwnerToken() {
  mkdirSync(STATE_ROOT, { recursive: true,mode:0o700 })
  const file = join(STATE_ROOT, 'runtime-owner.txt')
  if (!existsSync(file)) writeFileSync(file, randomBytes(16).toString('hex'), { mode: 0o600, flag: 'wx' })
  const token = readFileSync(file, 'utf8').trim()
  if (!/^[a-f0-9]{32}$/.test(token)) throw new Error('Malformed disposable runtime owner token')
  return token
}

function isOwnedContainer(name) {
  const result = spawnSync('docker', ['inspect', '--format', '{{json .Config.Labels}}', name], {
    cwd: ROOT, encoding: 'utf8',
  })
  if (result.status !== 0) {
    if (/No such object|No such container/i.test(result.stderr ?? '')) return false
    throw new Error(`Unable to inspect Docker ownership for ${name}`)
  }
  let labels
  try { labels = JSON.parse(result.stdout) } catch {
    throw new Error(`Unparseable Docker labels for ${name}`)
  }
  if (!hasOwnedContainerLabels(labels, runtimeOwnerToken())) {
    throw new Error(`Refusing to reuse/remove unowned Docker container ${name}`)
  }
  return true
}

function checkLoopbackPort(name, port, containerPort) {
  const actual = out('docker', ['port', name, `${containerPort}/tcp`])
  if (actual !== `127.0.0.1:${port}`) {
    throw new Error(`Refusing non-loopback or mismatched Docker binding for ${name}`)
  }
}

const credentials=()=>deriveRuntimeCredentials(secrets().db)
const dbUrl=(database,purpose='operator')=>runtimeDatabaseUrl({database,port:PORT_DB,credential:credentials()[purpose]})
export const operatorDatabaseUrl=()=>dbUrl(APP_DB)
export const canonicalOperatorDatabaseUrl=()=>dbUrl(CANONICAL_RUNTIME_DATABASE)
export function operatorEnv(){return {...runtimeEnv(),DATABASE_URL:operatorDatabaseUrl(),SYSTEM_DATABASE_URL:operatorDatabaseUrl(),UE_CANONICAL_BOOTSTRAP_V2:'0',AUTH_DATABASE_URL:'',AUTH_SYSTEM_DATABASE_URL:'',NODE_ENV:'development',...(HISTORICAL_QUALIFICATION?{UE_HISTORICAL_QUALIFICATION_PREFIX:'platform0103-scoped0077'}:{})}}
function seedEnv(){return {...runtimeEnv(),DATABASE_URL:operatorDatabaseUrl(),UE_RUNTIME_OPERATOR_DATABASE_URL:operatorDatabaseUrl(),UE_RUNTIME_DATABASE_URL:dbUrl(APP_DB,'runtime'),NODE_ENV:'development'}}
function testEnv(){return {...runtimeEnv(),UE_RUNTIME_OPERATOR_DATABASE_URL:operatorDatabaseUrl(),UE_RUNTIME_PLATFORM_OPERATOR_DATABASE_URL:dbUrl(PLATFORM_DB)}}

export function runtimeEnv(){return runtimeEnvironment(APP_DB)}
export function canonicalRuntimeEnv(){return runtimeEnvironment(CANONICAL_RUNTIME_DATABASE)}
function runtimeEnvironment(database) {
  return {
    DATABASE_URL: dbUrl(database,'runtime'),
    SYSTEM_DATABASE_URL: dbUrl(database,'system'),
    AUTH_DATABASE_URL: dbUrl(database,'auth'),
    AUTH_SYSTEM_DATABASE_URL: dbUrl(database,'authSystem'),
    PLATFORM_DATABASE_URL: dbUrl(PLATFORM_DB,'nar'),
    AUTH_MFA_ENCRYPTION_KEY:credentials().mfaKey,
    AUTH_SECRET: secrets().auth,
    VOTING_SECRET: secrets().voting,
    QA_TEST_ENV: 'true',
    NODE_ENV: PROD ? 'production' : 'development',
    PLAYWRIGHT_TEST_AUTH: 'false',
    UE_ENVIRONMENT: 'local',
    UE_CANONICAL_BOOTSTRAP_V2: '1',
    NODE_OPTIONS: '--max-old-space-size=6144',
    UE_RUNTIME_STATE_DIR:STATE,
    NEXT_PUBLIC_APP_URL: `http://127.0.0.1:${PORT_APP}`,
    PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${PORT_APP}`,
    ...(REDIS ? { REDIS_URL: `redis://127.0.0.1:${PORT_REDIS}` } : {}),
    ...(AZURITE ? {
      AZURE_STORAGE_ACCOUNT_NAME: AZURITE_FIXTURE_ACCOUNT,
      AZURE_STORAGE_ACCOUNT_KEY: AZURITE_FIXTURE_KEY,
      AZURE_STORAGE_BLOB_ENDPOINT: `http://127.0.0.1:${PORT_AZURITE}/${AZURITE_FIXTURE_ACCOUNT}`,
      AZURE_BLOB_CONTAINER: 'union-eyes',
      CLAMAV_URL: `http://127.0.0.1:${PORT_CLAMAV_HTTP}`,
    } : {}),
    UE_RUNTIME_REDIS_CONTAINER: REDIS ? REDIS_CONTAINER : '',
    NAR_SIGNING_SECRET: secrets().nar,
    // Seals queued correspondence (lib/correspondence/email-intent.ts); production provisions its own (bicep evidence-seal-key).
    EVIDENCE_SEAL_KEY: secrets().seal,
    NAR_SIGNING_KEY_ID: 'local-acceptance',
    NAR_STORAGE_MODE: 'local_sandbox',
    NAR_LOCAL_SANDBOX_DIR: join(STATE, 'nar-sandbox'),
  }
}

function run(cmd, cmdArgs, options = {}) {
  const result = spawnSync(cmd, cmdArgs, { stdio: 'inherit', shell: useShell(cmd), cwd: ROOT, ...options, env: { ...process.env, ...options.env } })
  // Never print command arguments on failure: Docker arguments can contain generated database credentials.
  if (result.status !== 0) throw new Error(`${cmd} exited with ${result.status ?? 'unknown'} (arguments withheld)`)
}
const out = (cmd, cmdArgs, options = {}) => spawnSync(cmd, cmdArgs, { encoding: 'utf8', shell: useShell(cmd), cwd: ROOT, ...options }).stdout?.trim() ?? ''
const psql = (db, sql) => run('docker', ['exec', CONTAINER, 'psql', '-U', RUNTIME_OPERATOR, '-d', db, '-v', 'ON_ERROR_STOP=1', '-c', sql])
const psqlFile = (db, file) => {
  const sql = readFileSync(file, 'utf8').replaceAll('--> statement-breakpoint', '')
  const result = spawnSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', RUNTIME_OPERATOR, '-d', db, '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`psql ${file}: ${result.stderr}`)
}

async function provisionRuntimeLogins(){
  const {tsImport}=await import('tsx/esm/api')
  const {canonicalPostgresMajor,membershipCatalogProjectionSql}=await tsImport('../../packages/db/src/auth-storage-authority/membership-semantics.ts',{parentURL:import.meta.url})
  const operator=new pg.Client({connectionString:operatorDatabaseUrl()})
  await operator.connect()
  try{
    await operator.query('BEGIN')
    const version=(await operator.query("SELECT pg_catalog.current_setting('server_version_num') AS version")).rows[0].version
    const major=canonicalPostgresMajor(version),projection=membershipCatalogProjectionSql(major)
    const roles=(await operator.query("SELECT rolname,rolcanlogin,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole FROM pg_catalog.pg_roles WHERE rolname LIKE 'ue_runtime_%'")).rows
    const memberships=(await operator.query(`SELECT member.rolname AS member,target.rolname AS granted,m.admin_option,${projection.inheritOption} AS inherit_option,${projection.setOption} AS set_option FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles member ON member.oid=m.member JOIN pg_catalog.pg_roles target ON target.oid=m.roleid WHERE member.rolname LIKE 'ue_runtime_%' OR target.rolname LIKE 'ue_runtime_%'`)).rows
    for(const sql of await planRuntimeLoginProvisioning({roles,memberships,postgresMajor:major,credentials:credentials()}))await operator.query(sql)
    await operator.query('COMMIT')
  }catch(error){await operator.query('ROLLBACK');throw error}finally{await operator.end()}
  // Prove that each generated credential connects and can SET only its intended
  // bounded context; no login receives INHERIT or database ownership.
  for(const binding of RUNTIME_LOGIN_BINDINGS){
    const login=new pg.Client({connectionString:dbUrl(APP_DB,binding.key)})
    await login.connect()
    try{
      await login.query('BEGIN')
      await login.query(`SET LOCAL ROLE "${binding.target}"`)
      const row=(await login.query('SELECT current_user::text AS role')).rows[0]
      if(row.role!==binding.target)throw new Error('Disposable login context verification failed')
      await login.query('ROLLBACK')
    }finally{await login.end()}
  }
}

async function provisionNarLogin(){
  const operator=new pg.Client({connectionString:dbUrl(PLATFORM_DB)})
  await operator.connect()
  try{
    await operator.query('BEGIN')
    const roles=(await operator.query('SELECT rolcanlogin,rolsuper,rolbypassrls,rolinherit,rolcreatedb,rolcreaterole FROM pg_catalog.pg_roles WHERE rolname=$1',[RUNTIME_NAR_LOGIN])).rows
    if(roles.length>1)throw new Error('Duplicate NAR sandbox login')
    if(roles.length){
      if(roles[0].rolcanlogin!==true||['rolsuper','rolbypassrls','rolinherit','rolcreatedb','rolcreaterole'].some(key=>roles[0][key]!==false))throw new Error('Existing NAR sandbox login differs')
    }else await operator.query(`CREATE ROLE ${RUNTIME_NAR_LOGIN} LOGIN NOINHERIT NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE PASSWORD '${credentials().nar.password}'`)
    if((await operator.query('SELECT FROM pg_catalog.pg_auth_members m JOIN pg_catalog.pg_roles r ON r.oid=m.member WHERE r.rolname=$1',[RUNTIME_NAR_LOGIN])).rowCount)throw new Error('NAR sandbox login must have no role memberships')
    await operator.query(`REVOKE ALL ON TABLE public.audit_records FROM PUBLIC; GRANT USAGE ON SCHEMA public TO ${RUNTIME_NAR_LOGIN}; GRANT SELECT,INSERT ON TABLE public.audit_records TO ${RUNTIME_NAR_LOGIN}`)
    const grants=(await operator.query(`SELECT c.relname,p.privilege,pg_catalog.has_table_privilege($1::name,c.oid,p.privilege) AS allowed FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','REFERENCES','TRIGGER','TRUNCATE']) p(privilege) WHERE n.nspname='public' AND c.relkind IN('r','p','v','m','f')`,[RUNTIME_NAR_LOGIN])).rows
    if(grants.some(row=>row.allowed!==(row.relname==='audit_records'&&['SELECT','INSERT'].includes(row.privilege))))throw new Error('NAR sandbox privileges differ from append/read source')
    await operator.query('COMMIT')
  }catch(error){await operator.query('ROLLBACK');throw error}finally{await operator.end()}
}

async function healthy(timeoutMs) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT_APP}/api/health`, { signal: AbortSignal.timeout(120_000) })
      const body = await response.json().catch(() => ({}))
      if (response.ok && body.ok === true) return body
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 3_000))
  }
  throw new Error('the application did not report healthy in time')
}

// Global TSX startup shares one module graph with the unchanged source SDK.
// The plan and installer are fixed repository inputs, never caller overrides.
function loadCanonicalCurrentSource() {
  const require = createRequire(join(ROOT, 'package.json'))
  const source = require(join(APP, 'scripts/bootstrap-v2/source.ts'))
  const installer = require(join(APP, 'scripts/bootstrap-v2/installer.ts'))
  const { installCanonicalCurrentSource } = require(join(ROOT, 'tooling/scripts/lib/union-eyes-current-admission-source.ts'))
  const { compileMinimumRoleProvisioningSql } = require(join(APP, 'scripts/bootstrap-v2/minimum-installer.ts'))
  const { nativePostgres16Image } = require(join(APP, 'scripts/bootstrap-v2/native-postgres-image.ts'))
  const plan = JSON.parse(readFileSync(join(ROOT, 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8'))
  source.assertCurrentSourceCommitments(plan)
  return { plan, image: nativePostgres16Image(), assertCurrentSourceCommitments: source.assertCurrentSourceCommitments,
    installCanonicalCurrentSource, compileMinimumRoleProvisioningSql, connectLocalV2: installer.connectLocalV2, inspectCatalog: installer.inspectCatalog, catalogDigest: installer.catalogDigest }
}

/** Only the brand-new owned QA server uses the exact native postgres creator.
 * Existing staging/current admission and preserving upgrade entrypoints remain unchanged. */
async function installOwnedCanonicalCurrent(source) {
  if (!isOwnedContainer(CONTAINER)) throw new Error('UE_CANONICAL_QA_OWNED_CONTAINER_REQUIRED')
  checkLoopbackPort(CONTAINER, PORT_DB, 5432)
  source.assertCurrentSourceCommitments(source.plan)
  const creatorUrl = database => runtimeDatabaseUrl({ database, port: PORT_DB, credential: { role: 'postgres', password: secrets().db } })
  const creator = new pg.Client({ connectionString: creatorUrl('postgres') })
  await creator.connect()
  let failure
  try {
    const target = (await creator.query(`SELECT current_database() AS database, current_user AS actor,
      session_user AS session, current_setting('server_version_num')::integer AS version`)).rows
    if (target.length !== 1 || target[0].database !== 'postgres' || target[0].actor !== 'postgres' || target[0].session !== 'postgres' || target[0].version < 160000 || target[0].version >= 170000) throw new Error('UE_CANONICAL_QA_SOURCE_CREATOR_IDENTITY_REQUIRED')
    const occupied = (await creator.query("SELECT count(*)::integer AS count FROM pg_database WHERE NOT datistemplate AND datname<>'postgres'")).rows
    if (occupied.length !== 1 || occupied[0].count !== 0) throw new Error('UE_CANONICAL_QA_NEW_EMPTY_SERVER_REQUIRED')
    await creator.query(source.compileMinimumRoleProvisioningSql())
    await creator.query(`CREATE DATABASE ${APP_DB} OWNER ue_v2_owner`)
    const seed = await source.connectLocalV2({ host: '127.0.0.1', port: PORT_DB, user: 'postgres', password: secrets().db, database: APP_DB })
    let installFailure
    try {
      const nonempty = (await seed.query(`SELECT EXISTS(SELECT FROM pg_namespace n
        WHERE n.nspname !~ '^pg_' AND n.nspname<>'information_schema' AND
          (n.nspname<>'public' OR EXISTS(SELECT FROM pg_class c WHERE c.relnamespace=n.oid)
            OR EXISTS(SELECT FROM pg_proc p WHERE p.pronamespace=n.oid)
            OR EXISTS(SELECT FROM pg_type t WHERE t.typnamespace=n.oid))) AS present`)).rows
      if (nonempty.length !== 1 || nonempty[0].present !== false) throw new Error('UE_CANONICAL_QA_EMPTY_UNRECORDED_TARGET_REQUIRED')
      // This unchanged installer authors/verifies the real receipt, complete
      // source catalogue and genuine fresh witness before any QA extension.
      await source.installCanonicalCurrentSource(source.plan, seed)
      const admitted = await source.inspectCatalog(seed)
      const password = credentials().operator.password
      if (!/^[a-f0-9]{48}$/.test(password)) throw new Error('UE_CANONICAL_QA_OPERATOR_CREDENTIAL_REQUIRED')
      // Match the original disposable initdb operator profile. This private
      // fixture operator is never an application credential or a new role edge.
      await creator.query(`CREATE ROLE ${RUNTIME_OPERATOR} LOGIN SUPERUSER INHERIT CREATEDB CREATEROLE REPLICATION BYPASSRLS PASSWORD '${password}'`)
      const edges = (await creator.query(`SELECT count(*)::integer AS count FROM pg_auth_members m
        JOIN pg_roles member ON member.oid=m.member JOIN pg_roles parent ON parent.oid=m.roleid
        WHERE member.rolname=$1 OR parent.rolname=$1`, [RUNTIME_OPERATOR])).rows
      if (edges.length !== 1 || edges[0].count !== 0 || source.catalogDigest(await source.inspectCatalog(seed)) !== source.catalogDigest(admitted)) throw new Error('UE_CANONICAL_QA_OPERATOR_CHANGED_SOURCE_CENSUS')
      source.assertCurrentSourceCommitments(source.plan)
    } catch (error) { installFailure=error;throw error }
    finally { try { await seed.end() } catch (cleanup) { if(installFailure)throw new AggregateError([installFailure,cleanup],'UE_CANONICAL_QA_INSTALL_AND_CLEANUP_FAILED');throw cleanup } }
  } catch (error) { failure=error;throw error }
  finally { try { await creator.end() } catch (cleanup) { if(failure)throw new AggregateError([failure,cleanup],'UE_CANONICAL_QA_CREATOR_AND_CLEANUP_FAILED');throw cleanup } }
}

async function up() {
  if (!CANONICAL_CURRENT && !LEGACY_BOOTSTRAP) throw new Error('Select --canonical-current --fresh for current PG16 QA, or explicit --legacy-bootstrap for a historical caller')
  if (HISTORICAL_QUALIFICATION) {
    const disk = statfsSync(ROOT); if (disk.bavail * disk.bsize < 8 * 1024 ** 3) throw new Error('Historical native qualification requires eight GiB free')
  }
  const canonicalSource = CANONICAL_CURRENT ? loadCanonicalCurrentSource() : null
  const containerOperator = canonicalSource ? 'postgres' : RUNTIME_OPERATOR
  const postgresImage = canonicalSource ? canonicalSource.image : HISTORICAL_QUALIFICATION
    ? (await import('../../apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts')).nativePostgres16Image() : `postgres:${POSTGRES_VERSION}`
  mkdirSync(STATE, { recursive: true, mode: 0o700 })
  const owner = runtimeOwnerToken()
  const labels = ['--label', `nzila.mission=${UE_DISPOSABLE_MISSION}`, '--label', `nzila.qualification-owner=${owner}`]
  const redisExists = isOwnedContainer(REDIS_CONTAINER)
  const pgExists = isOwnedContainer(CONTAINER)
  if ((canonicalSource || HISTORICAL_QUALIFICATION) && (pgExists || redisExists)) throw new Error('UE_CANONICAL_QA_EXISTING_TARGET_REFUSED_FRESH_ONLY')
  if (AZURITE) await ensureDocumentFixture(labels)
  if (REDIS) {
    const redisRunning = out('docker', ['ps', '--filter', `name=^/${REDIS_CONTAINER}$`, '--format', '{{.Names}}'])
    if(FRESH&&redisExists)run('docker',['rm','-f',REDIS_CONTAINER])
    if (!redisRunning||FRESH) {
      if(redisExists&&!FRESH)run('docker',['start',REDIS_CONTAINER])
      else run('docker', ['run', '-d', '--name', REDIS_CONTAINER, ...labels, '-p', `127.0.0.1:${PORT_REDIS}:6379`, 'redis:7-alpine'])
    }
    checkLoopbackPort(REDIS_CONTAINER, PORT_REDIS, 6379)
  }
  const running = out('docker', ['ps', '--filter', `name=^/${CONTAINER}$`, '--format', '{{.Names}}'])
  if(pgExists&&!FRESH){
    const configured=JSON.parse(out('docker',['inspect','--format','{{json .Config.Env}}',CONTAINER]))
    if(!configured.includes(`POSTGRES_USER=${RUNTIME_OPERATOR}`))throw new Error('Existing runtime uses the historical operator; use a new runtime ID or an explicit owned --fresh reset')
  }
  if (FRESH&&pgExists)run('docker',['rm','-f',CONTAINER])
  if (!running||FRESH) {
    if(pgExists&&!FRESH)run('docker',['start',CONTAINER])
    else run('docker', ['run', '-d', '--name', CONTAINER, ...labels, ...(canonicalSource?['--memory','1g','--cpus','2','--tmpfs','/var/lib/postgresql/data:rw,size=768m']:HISTORICAL_QUALIFICATION?['--memory','2g','--cpus','2','--tmpfs','/var/lib/postgresql/data:rw,size=1536m']:[]), '-e', `POSTGRES_USER=${containerOperator}`, '-e', `POSTGRES_PASSWORD=${secrets().db}`, '-p', `127.0.0.1:${PORT_DB}:5432`, postgresImage])
    for (let i = 0; i < 60; i++) {
      if (/accepting connections/.test(out('docker', ['exec', CONTAINER, 'pg_isready', '-U', containerOperator]))) break
      await new Promise((r) => setTimeout(r, 2_000))
    }
    await new Promise((r) => setTimeout(r, 4_000))
  }
  checkLoopbackPort(CONTAINER, PORT_DB, 5432)
  const actualImage = out('docker', ['inspect', '--format', '{{.Config.Image}}', CONTAINER])
  if (actualImage !== postgresImage) {
    throw new Error('Refusing PostgreSQL QA container with wrong major version')
  }
  const exists = (db) => out('docker', ['exec', CONTAINER, 'psql', '-U', RUNTIME_OPERATOR, '-d','postgres','-tAc', `SELECT 1 FROM pg_database WHERE datname='${db}'`]) === '1'
  if (canonicalSource) {
    await installOwnedCanonicalCurrent(canonicalSource)
    await provisionRuntimeLogins()
    run('pnpm', ['--filter', '@nzila/union-eyes', 'seed:test-env'], { env: seedEnv() })
  } else if (!exists(APP_DB)) {
    psql('postgres', `CREATE DATABASE ${APP_DB}`)
    // Django migrates first, as in production; then the approved Drizzle bootstrap; then the deterministic QA fixtures.
    run('python', ['manage.py', 'migrate', '--noinput'], {
      cwd: join(APP, 'backend'),
      env: { PGHOST: '127.0.0.1', PGPORT: String(PORT_DB), PGUSER: RUNTIME_OPERATOR, PGPASSWORD: secrets().db, PGDATABASE: APP_DB,UE_CANONICAL_BOOTSTRAP_V2:'0' },
    })
    run('node', ['tooling/scripts/run-union-eyes-drizzle-bootstrap.mjs'], { env: operatorEnv() })
    // A historical migration fixture never acquires current application logins, data or a server.
    if (HISTORICAL_QUALIFICATION) return
    await provisionRuntimeLogins()
    run('pnpm', ['--filter', '@nzila/union-eyes', 'seed:test-env'], { env: seedEnv() })
  }else{
    // Reusing state means verifying the mandatory current boundary; it cannot
    // revive a previously prepared flag-off database by merely starting Next.
    run('node',['tooling/scripts/run-union-eyes-drizzle-bootstrap.mjs'],{env:operatorEnv()})
    await provisionRuntimeLogins()
  }
  if (!exists(PLATFORM_DB)) {
    psql('postgres', `CREATE DATABASE ${PLATFORM_DB}`)
    psqlFile(PLATFORM_DB, join(ROOT, 'migrations/platform/20260501_nar_audit_records.sql'))
    psqlFile(PLATFORM_DB, join(ROOT, 'migrations/platform/20260502_nar_phase3_hardening.sql'))
    psqlFile(PLATFORM_DB, join(ROOT, 'tooling/sql/ue-runtime-sandbox-nar-relax.sql'))
  }

  await provisionNarLogin()

  // CI's native database gate needs migrations and seed but must never start Next.js.
  if (command === 'db') return

  const alive = await fetch(`http://127.0.0.1:${PORT_APP}/api/health`, { signal: AbortSignal.timeout(5_000) }).then(() => true, () => false)
  const startedAt = Date.now()
  if (!alive) startApp()
  // Cold start on a loaded workstation has exceeded 240 s on some runs (finding R-21); the wait is bounded and the elapsed time is reported, not hidden.
  const body = await healthy(480_000)
  console.log(`[ue-runtime] healthy after ${Math.round((Date.now() - startedAt) / 1000)} s: ${JSON.stringify(body.checks)}`)
}

function startApp() {
  const filter = ['--filter', '@nzila/union-eyes']
  // Use the application's canonical build command. Calling `next build`
  // directly defaults to Turbopack in Next 16 and bypasses the webpack
  // extension aliases required by NodeNext-style workspace source imports.
  if (PROD && (REBUILD || !existsSync(join(APP, '.next', 'BUILD_ID'))))
    run('pnpm', [...filter, 'build'], { env: runtimeEnv() })
  const serve = PROD ? ['exec', 'next', 'start', '--hostname', '127.0.0.1', '--port', String(PORT_APP)] : ['exec', 'next', 'dev', '--webpack', '--port', String(PORT_APP)]
  const log = openSync(join(STATE, 'app.log'), 'a')
  const child = spawn('pnpm', [...filter, ...serve], {
    cwd: ROOT, env: { ...process.env, ...runtimeEnv() }, shell: useShell('pnpm'), detached: true, stdio: ['ignore', log, log],
  })
  child.unref()
  writeFileSync(join(STATE, 'app.pid'), String(child.pid))
}

function stopApp() {
  const pidFile = join(STATE, 'app.pid')
  if (!existsSync(pidFile)) return
  const pid = readFileSync(pidFile, 'utf8').trim()
  if (isWin) spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { stdio: 'ignore' })
  else try { process.kill(-Number(pid)) } catch { /* already gone */ }
}

function testGeneral() {
  // Separate machine-readable reports ensure later Playwright invocations never overwrite earlier proof.
  // They stay under the ignored disposable state directory and must be selectively uploaded (no secrets.json).
  run('npx', ['playwright', 'test', '--config', 'playwright.runtime.config.ts', '--grep-invert', 'persistence after a restart|authority-http|authority-review-browser|authority-session'], {
    cwd: APP, env: { ...testEnv(), ...ownedAzuriteEnv(), UE_RUNTIME_REPORT: join(STATE, 'playwright-main.json') },
  })
}

/** Storage settings recorded by `up --azurite`, so a later spec or test sees the same loopback fixture. */
function ownedAzuriteEnv() {
  const file = join(STATE, 'runtime-public.json')
  if (!existsSync(file)) return {}
  let fixture
  try { fixture = JSON.parse(readFileSync(file, 'utf8')) } catch { return {} }
  const azurite = fixture?.azurite
  if (!azurite?.endpoint || !azurite.container || !azurite.clamavUrl) return {}
  return {
    AZURE_STORAGE_ACCOUNT_NAME: AZURITE_FIXTURE_ACCOUNT,
    AZURE_STORAGE_ACCOUNT_KEY: AZURITE_FIXTURE_KEY,
    AZURE_STORAGE_BLOB_ENDPOINT: azurite.endpoint,
    AZURE_BLOB_CONTAINER: azurite.container,
    CLAMAV_URL: azurite.clamavUrl,
  }
}

/** Runs one extra Playwright config (browser or document acceptance) against the owned runtime, with its own report. */
function spec() {
  const config = opt('config', '')
  if (!/^playwright\.[a-z-]+\.config\.ts$/.test(config)) throw new Error('spec requires --config playwright.<name>.config.ts')
  const extra = ['project', 'grep'].flatMap((name) => (opt(name, '') ? [`--${name}`, opt(name, '')] : []))
  const label = opt('label', config.replace(/^playwright\.|\.config\.ts$/g, ''))
  run('npx', ['playwright', 'test', '--config', config, ...extra], {
    cwd: APP,
    env: {
      ...testEnv(),
      ...ownedAzuriteEnv(),
      PLAYWRIGHT_BASE_URL: `http://127.0.0.1:${PORT_APP}`,
      UE_RUNTIME_STATE_DIR: STATE,
      UE_RUNTIME_REPORT: join(STATE, `playwright-${label}.json`),
      UE_RUNTIME_ARTIFACTS: join(STATE, `playwright-${label}-artifacts`),
    },
  })
}

// These existing authority cohorts declare narrower project and sequencing contracts.
// Keep the original desktop HTTP ceremony, all eight desktop/mobile browser contexts,
// and the independent current-session HTTP journey on the same fresh owned runtime.
function governedAuthorityCheck() {
  run('npx', ['playwright', 'test', '--config', 'playwright.runtime.config.ts', '--project=desktop', 'e2e/runtime/14', '--grep', 'authority-http'], {
    cwd: APP, env: { ...testEnv(), UE_RUNTIME_REPORT: join(STATE, 'playwright-authority-http.json') },
  })
  run('npx', ['playwright', 'test', '--config', 'playwright.runtime.config.ts', '--project=desktop', '--project=mobile', 'e2e/runtime/14', '--grep', 'authority-review-browser'], {
    cwd: APP, env: { ...testEnv(), UE_RUNTIME_REPORT: join(STATE, 'playwright-authority-review-browser.json') },
  })
}

function authoritySessionCheck() {
  run('npx', ['playwright', 'test', '--config', 'playwright.runtime.config.ts', '--project=desktop', 'e2e/runtime/15'], {
    cwd: APP, env: { ...testEnv(), UE_RUNTIME_REPORT: join(STATE, 'playwright-authority-session.json') },
  })
}

/** Re-applies the deterministic QA fixtures (idempotent) to a running database. */
function seed() {
  run('pnpm', ['--filter', '@nzila/union-eyes', 'seed:test-env'], { env: seedEnv() })
}

/** Files a case, stops the application, starts it again, and proves the case, its audit proof and its boundaries survived. */
// The manual test command keeps every supported cohort; all() inserts its original restart proof between these phases.
function test() { governedAuthorityCheck(); testGeneral(); authoritySessionCheck() }

async function restartCheck() {
  // Prepare a fresh filing and independent triage journey without rewriting
  // the protected escalation history from an earlier complete run.
  const caseStateFile = join(STATE, 'journey-a-state.json')
  // Never accept a stale hand-off from an earlier QA run as evidence of this run's filing.
  resetRestartCaseHandoff(caseStateFile)
  const desktop = ['playwright', 'test', '--config', 'playwright.runtime.config.ts', '--project=desktop']
  run('npx', [...desktop, 'e2e/runtime/01', '-g', 'the member files an intake through the real route'], {
    cwd: APP,
    env: {
      ...testEnv(),
      // Isolated Playwright output directory, never a production setting.
      UE_RUNTIME_ARTIFACTS: join(STATE, 'playwright-restart-artifacts'),
      UE_RUNTIME_REPORT: join(STATE, 'playwright-restart-pre-case.json'),
    },
  })
  requireRestartCaseHandoff(caseStateFile)
  run('npx', [...desktop, 'e2e/runtime/03', 'e2e/runtime/05'], {
    cwd: APP, env: { ...testEnv(), UE_RUNTIME_REPORT: join(STATE, 'playwright-restart-pre-mandates.json') },
  })
  stopApp()
  await new Promise((r) => setTimeout(r, 5_000))
  startApp()
  await healthy(300_000)
  run('npx', ['playwright', 'test', '--config', 'playwright.runtime.config.ts', '--project=desktop', 'e2e/runtime/02'], {
    cwd: APP, env: { ...testEnv(), UE_RUNTIME_REPORT: join(STATE, 'playwright-restart-persistence.json') },
  })
}

function down() {
  const pgOwned = isOwnedContainer(CONTAINER)
  const redisOwned = isOwnedContainer(REDIS_CONTAINER)
  const azuriteOwned = isOwnedContainer(AZURITE_CONTAINER)
  const clamavOwned = isOwnedContainer(CLAMAV_CONTAINER)
  stopApp()
  stopClamavAdapter()
  if (pgOwned) run('docker', ['rm', '-f', CONTAINER])
  if (redisOwned) run('docker', ['rm', '-f', REDIS_CONTAINER])
  if (azuriteOwned) run('docker', ['rm', '-f', AZURITE_CONTAINER])
  if (clamavOwned) run('docker', ['rm', '-f', CLAMAV_CONTAINER])
}

function stopClamavAdapter() {
  const pidFile = join(STATE, 'clamav-adapter.pid')
  if (!existsSync(pidFile)) return
  const pid = readFileSync(pidFile, 'utf8').trim()
  try { process.kill(Number(pid)) } catch { /* already gone */ }
}

async function ensureDocumentFixture(labels) {
  stopClamavAdapter()
  const startOwned = (name, args) => {
    const exists = isOwnedContainer(name)
    if (FRESH && exists) run('docker', ['rm', '-f', name])
    const running = out('docker', ['ps', '--filter', `name=^/${name}$`, '--format', '{{.Names}}'])
    if (!running || FRESH) {
      if (exists && !FRESH) run('docker', ['start', name])
      else run('docker', ['run', '-d', '--name', name, ...labels, ...args])
    }
  }
  startOwned(AZURITE_CONTAINER, ['-p', `127.0.0.1:${PORT_AZURITE}:10000`, 'mcr.microsoft.com/azure-storage/azurite'])
  checkLoopbackPort(AZURITE_CONTAINER, PORT_AZURITE, 10000)
  await waitHttp(PORT_AZURITE, 60_000)
  startOwned(CLAMAV_CONTAINER, ['-p', `127.0.0.1:${PORT_CLAMAV}:3310`, CLAMAV_IMAGE])
  checkLoopbackPort(CLAMAV_CONTAINER, PORT_CLAMAV, 3310)
  const log = openSync(join(STATE, 'clamav-adapter.log'), 'a')
  const child = spawn(process.execPath, [join(ROOT, 'services/clamav-adapter/server.js')], {
    cwd: ROOT,
    env: { ...process.env, CLAMD_HOST: '127.0.0.1', CLAMD_PORT: String(PORT_CLAMAV), PORT: String(PORT_CLAMAV_HTTP) },
    detached: true,
    stdio: ['ignore', log, log],
  })
  child.unref()
  writeFileSync(join(STATE, 'clamav-adapter.pid'), String(child.pid))
  const until = Date.now() + 180_000
  while (Date.now() < until) {
    try {
      const response = await fetch(`http://127.0.0.1:${PORT_CLAMAV_HTTP}/health`, { signal: AbortSignal.timeout(3_000) })
      if (response.ok) break
    } catch { /* clamd is still loading its signature database */ }
    await new Promise((r) => setTimeout(r, 3_000))
  }
  const ready = await fetch(`http://127.0.0.1:${PORT_CLAMAV_HTTP}/health`, { signal: AbortSignal.timeout(3_000) }).then((response) => response.ok, () => false)
  if (!ready) throw new Error('the owned ClamAV fixture did not become healthy')
  writeFileSync(join(STATE, 'runtime-public.json'), JSON.stringify({
    azurite: {
      endpoint: `http://127.0.0.1:${PORT_AZURITE}/${AZURITE_FIXTURE_ACCOUNT}`,
      container: 'union-eyes',
      clamavUrl: `http://127.0.0.1:${PORT_CLAMAV_HTTP}`,
    },
  }), { mode: 0o600 })
}

async function waitHttp(port, timeoutMs) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    try {
      await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2_000) })
      return
    } catch (error) {
      if (!/ECONNREFUSED|fetch failed/i.test(String(error))) return
    }
    await new Promise((r) => setTimeout(r, 1_000))
  }
  throw new Error(`127.0.0.1:${port} did not accept connections`)
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (command === 'env') console.log(JSON.stringify(runtimeEnv(), null, 2))
  else if (command === 'up' || command === 'db') await up()
  else if (command === 'seed') seed()
  else if (command === 'test') test()
  else if (command === 'spec') spec()
  else if (command === 'restart-check') await restartCheck()
  else if (command === 'down') down()
  else if (command === 'all') {
    await up()
    // The governed ceremony requires a fresh authority namespace and closes its
    // own rules/grants through the real APIs. Run it before the external-counsel
    // cohort legitimately adopts its separate live institution rules.
    governedAuthorityCheck()
    testGeneral()
    await restartCheck()
    authoritySessionCheck()
  } else {
    console.error(`unknown command ${command}`)
    process.exit(2)
  }
}
