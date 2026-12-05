import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { is } from 'drizzle-orm'
import { PgArray, PgTable, getTableConfig, isPgEnum } from 'drizzle-orm/pg-core'
import { storageAuthorityManifest } from '../../db/rls-storage-authority'
import type { StorageAuthorityEntry } from '../../db/rls-storage-authority'
import { AUTH_EXECUTION_ROLES } from './auth-sql'
import { platformIdentityBindings } from '../../../../packages/db/src/schema/platform-authorization'
import * as currentPlatformAuthSchema from '../../../../packages/db/src/schema/auth'
import { externalReadConsents, externalReadQualifications } from '../../db/schema/domains/documents/external-read'
import { representationAuthorities, externalMatterAccessGrants, externalDocumentAccessGrants } from '../../db/schema/representation-authority-schema'
import { reconcileCurrentAuthority, reconcileCurrentDeclarationAuthority } from './current-authority'
import { INSTALLER_FUNCTION_OWNER_ROLES } from './execution-roles'
import { SYSTEM_COLUMN_READ_CONTRACTS } from './service-column-contracts'
import {
  FRAMEWORK_MODEL_OWNERS,
  FRAMEWORK_ROLES,
  PLATFORM_METADATA_MODEL_OWNERS,
} from './framework-contract'
import { sourceForeignKeyColumns, type SourceForeignKey } from './foreign-key-groups'
import { assertDrizzleFamilyReachability, assertDrizzleFamilyForeignKeys } from './declared-family-projection'
import { tenantExitRequests,tenantExitArtifacts } from '../../db/schema/tenant-exit-schema'
import { MEMBER_LIFECYCLE_TABLE_DECLARATIONS } from './member-lifecycle-storage-contract'
import { GOVERNED_MATTER_TABLE_DECLARATIONS } from './governed-matter-storage-contract'
import { assertOperationalSchemaFamily } from './operational-schema-family'
import { CURRENT_WORKFLOW_STORE_FAMILIES, assertWorkflowFamilyExports, assertWorkflowFamilyForeignKeys } from './workflow-source-families'
import { protectedWorkflowSourcePaths } from './protected-workflow-source'
import { assertNoProtectedConstraintDrop } from '../lib/protected-physical-constraints'
import { sourceIndexSemantics, currentUniqueConstraintIndexes, classifySupplementalIndex, omitRedundantCurrentNonuniqueStatements } from './current-index-semantics'
import { collectCurrentUniqueCallerClosure, implicitCurrentUniqueBaseline } from './current-unique-caller-contract'
import { currentUniqueOwnerPromotions } from './current-unique-owner-promotion'

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..')
export const folder = path.join(root, 'docs', 'union-eyes', 'bootstrap-v2')
export const hash = (value: string) => createHash('sha256').update(value).digest('hex')
export const quote = (value: string) => `"${value.replaceAll('"', '""')}"`
/** Python module commitments are verified by the hash-locked collector/plan check. */
export function assertCurrentSourceCommitments(plan: Pick<V2Plan, 'sourceCommitments'>): void {
  for (const [source, digest] of Object.entries(plan.sourceCommitments)) {
    if (source.startsWith('python:')) continue
    const current = hash(readFileSync(path.join(root, ...source.split('/')), 'utf8'))
    if (current !== digest) throw new Error(`UE_V2_SOURCE_COMMITMENT_DRIFT:${source}`)
  }
}
export const V2_EXPLICIT_OPERAND_TABLES = [
  'integration_configs',
  'social_accounts',
  'votes',
  'ml_predictions',
  'cms_pages',
  'model_metadata',
  'donation_campaigns',
] as const
export const isCurrentOperationalAuthority = (
  authority: StorageAuthorityEntry | null | undefined,
) =>
  Boolean(
    authority &&
    !['LATENT_UNREACHABLE', 'SEPARATE_DATABASE_BOUNDARY', 'CONTAINED_NO_AUTHORITY'].includes(
      authority.classification,
    ),
  )
export interface CurrentColumn {
  name: string
  type: string
  notNull: boolean
  primaryKey: boolean
  unique: boolean
  index: boolean
  hasClientDefault: boolean
  clientDefault: unknown
  defaultKind?: 'UUID4' | 'AUDIT_NOW' | 'CALLABLE' | 'SCALAR' | 'NONE'
  /** The constant an omitted field is written with (current_models.py constant_server_default); absent when computed. */
  serverDefault?: { kind: 'boolean' | 'number' | 'text' | 'structured' | 'now'; value: unknown } | null
  choices: unknown[]
  enumType?: string | null
  enumValues?: string[] | null
  foreignKey: { table: string; column: string; onDelete: string; databaseSemantics: string } | null
}
export interface CurrentModel {
  table: string
  app: string
  model: string
  source: string
  sourceDigest: string
  columns: CurrentColumn[]
  uniqueTogether: unknown[]
  constraints: unknown[]
  databaseConstraints?: { name: string; kind: string; sql: string; deferredUniqueIndex?: boolean }[]
}
export interface CollectedModels {
  lineage: string
  contractVersion: string
  djangoVersion: string
  lockDigest: string
  sourceDigests: Record<string, string>
  models: CurrentModel[]
  ddl: { owner: string; sql: string }[]
  sourceModelChecks: string
  historicalMigrationReplay: boolean
  databaseConnectionsDuringCollection: number
}

export function assertCurrentModelOwnership(model: CurrentModel, columns: readonly string[]) {
  const missing = columns.filter(
    (column) => !model.columns.some((current) => current.name === column),
  )
  if (missing.length)
    throw new Error(`UE_V2_CURRENT_MODEL_OWNERSHIP_GAP:${model.table}:${missing.join(',')}`)
}

export function retainCurrentModelBaseline(
  columns: Record<string, { default?: unknown }>,
  modelColumns: readonly { name: string }[],
) {
  for (const name of Object.keys(columns)) {
    if (!modelColumns.some((column) => column.name === name)) delete columns[name]
    else delete columns[name].default
  }
}

/**
 * Database enum types that current Django fields name in their own SQL. An EnumArrayField column is declared as
 * "<enum_type>[]" and every write casts to that name ("%s::<enum_type>[]"), so the type must exist under the declared
 * name with the field's choices as its labels. Drizzle-declared enums are renamed (ue_v2_<name>_<digest>) because only
 * their values are load-bearing; a Django-declared enum is not renamed, because the application refers to it by name.
 * A Drizzle enum of the same name must carry the same labels, or the two declarations disagree about one type.
 */
export function currentModelEnumTypes(
  models: readonly CurrentModel[],
  drizzleEnums: Readonly<Record<string, readonly string[]>> = {},
): Map<string, string> {
  const types = new Map<string, string>()
  for (const model of models)
    for (const column of model.columns) {
      if (!column.enumType) continue
      const name = column.enumType
      const values = column.enumValues ?? []
      if (!/^[a-z_][a-z0-9_]*$/.test(name) || !values.length)
        throw new Error(`UE_V2_CURRENT_ENUM_DECLARATION_REQUIRED:${model.table}.${column.name}`)
      if (column.type !== `${name}[]` && column.type !== name)
        throw new Error(`UE_V2_CURRENT_ENUM_COLUMN_TYPE_MISMATCH:${model.table}.${column.name}`)
      const drizzle = drizzleEnums[name]
      if (drizzle && JSON.stringify(drizzle) !== JSON.stringify(values))
        throw new Error(`UE_V2_CURRENT_ENUM_SOURCE_CONFLICT:${name}`)
      const sql = `CREATE TYPE "public".${quote(name)} AS ENUM (${values.map((label) => `'${label.replaceAll("'", "''")}'`).join(', ')});`
      if (types.has(`public.${name}`) && types.get(`public.${name}`) !== sql)
        throw new Error(`UE_V2_CURRENT_ENUM_CONFLICT:${name}`)
      types.set(`public.${name}`, sql)
    }
  return types
}

const sqlText = (value: string) => `'${value.replaceAll("'", "''")}'`

/**
 * Columns that record a decision separate from creating the row: consent given, eligibility determined, verification
 * passed, dues-deduction authorization, employer/union access permission, communication opt-in, public disclosure. Such a
 * decision is never implied by omission, so neither the model nor the server carries a default for it and every writer
 * must state it. A model default reintroduced on one of these columns is refused here rather than silently propagated.
 */
export const DECISION_COLUMNS_WITHOUT_DEFAULTS: ReadonlySet<string> = new Set([
  'user_consents.status', 'user_consents.granted_at', 'voter_eligibility.is_eligible', 'member_certifications.verified',
  'member_employment.checkoff_authorized', 'data_classification_policy.allow_bargaining_unit_roster',
  'data_classification_policy.allow_greivance_participation', 'data_classification_registry.accessible_by_union',
  'defensibility_packs.verification_status', 'communication_preferences.email_enabled',
  'communication_preferences.newsletter_enabled', 'communication_preferences.push_enabled', 'award_history.visibility',
  'case_studies.visibility', 'testimonials.visibility', 'knowledge_base_articles.visibility', 'arbitration_precedents.sharing_level',
])

/** A typed SQL literal equal to the model's constant default for this column, or null when no faithful literal exists. */
export function currentModelConstantDefault(column: CurrentColumn, table?: string): string | null {
  const constant = column.serverDefault
  if (table && DECISION_COLUMNS_WITHOUT_DEFAULTS.has(`${table}.${column.name}`) && (constant || column.hasClientDefault))
    throw new Error(`UE_V2_DECISION_COLUMN_DEFAULT_REFUSED:${table}.${column.name}`)
  if (!constant) return null
  const type = column.type
  const array = /\[\]$/.test(type)
  if (constant.kind === 'now') return type.startsWith('timestamp') ? 'CURRENT_TIMESTAMP' : type === 'date' ? 'CURRENT_DATE' : null
  if (constant.kind === 'boolean') return type === 'boolean' && typeof constant.value === 'boolean' ? String(constant.value) : null
  if (constant.kind === 'number') {
    const text = String(constant.value)
    if (!/^-?\d+(\.\d+)?$/.test(text)) return null
    return /^(smallint|integer|bigint|real|double precision|numeric(\(\d+, ?\d+\))?)$/.test(type) ? text : null
  }
  if (constant.kind === 'text') {
    if (typeof constant.value !== 'string' || array) return null
    if (type === 'jsonb' || type === 'json') return `${sqlText(JSON.stringify(constant.value))}::${type}`
    return `${sqlText(constant.value)}::${type}`
  }
  if (!Array.isArray(constant.value) && (typeof constant.value !== 'object' || constant.value === null)) return null
  if (type === 'jsonb' || type === 'json') return `${sqlText(JSON.stringify(constant.value))}::${type}`
  if (array && Array.isArray(constant.value)) {
    // PostgreSQL renders an integer array default as ARRAY[...]; the same spelling keeps one form across sources.
    if (/^(smallint|integer|bigint)\[\]$/.test(type) && constant.value.length && constant.value.every((item) => Number.isSafeInteger(item)))
      return `ARRAY[${constant.value.join(',')}]`
    const elements = constant.value.map((item) => {
      if (typeof item === 'number' && Number.isFinite(item)) return String(item)
      if (typeof item === 'string') return `"${item.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
      return null
    })
    if (elements.some((item) => item === null)) return null
    return `${sqlText(`{${elements.join(',')}}`)}::${type}`
  }
  return null
}

export function currentModelServerDefaults(model: CurrentModel): string[] {
  return model.columns.flatMap((column) => {
    const expression =
      column.defaultKind === 'UUID4' && column.type === 'uuid'
        ? 'gen_random_uuid()'
        : column.defaultKind === 'AUDIT_NOW' && column.type.startsWith('timestamp')
          ? 'CURRENT_TIMESTAMP'
          : currentModelConstantDefault(column, model.table)
    return expression
      ? [
          `ALTER TABLE public.${quote(model.table)} ALTER COLUMN ${quote(column.name)} SET DEFAULT ${expression};`,
        ]
      : []
  })
}

function checkExpression(sql: string, table: string): string {
  const tokens = sql.match(
    /'(?:''|[^'])*'|"(?:[^"]|"")*"|[a-zA-Z_][a-zA-Z_0-9$]*|\d+(?:\.\d+)?|[^\s]/g,
  )
  if (!tokens) throw new Error(`UE_V2_CURRENT_CHECK_EXPRESSION_REQUIRED:${table}`)
  if (tokens[0].toUpperCase() === 'CONSTRAINT') tokens.splice(0, 2)
  if (tokens[0]?.toUpperCase() === 'CHECK') tokens.shift()
  for (let index = 0; index < tokens.length; index++) {
    if ([quote(table), table].includes(tokens[index]) && tokens[index + 1] === '.')
      tokens.splice(index, 2)
  }
  while (tokens[0] === '(' && tokens.at(-1) === ')') {
    let depth = 0
    const wraps = tokens.every((token, index) => {
      if (token === '(') depth++
      if (token === ')') depth--
      return depth > 0 || index === tokens.length - 1
    })
    if (!wraps) break
    tokens.shift()
    tokens.pop()
  }
  return JSON.stringify(
    tokens.map((token) =>
      token.startsWith("'") || token.startsWith('"') ? token : token.toLowerCase(),
    ),
  )
}

export function retainCurrentModelChecks(
  checks: Record<string, { name: string; value: string }>,
  model: CurrentModel,
) {
  return Object.fromEntries(
    Object.entries(checks).filter(([name, declaration]) => {
      const canonical = model.databaseConstraints?.find((constraint) => constraint.name === name)
      if (!canonical) {
        if (
          model.constraints.some((constraint) => JSON.stringify(constraint).includes(`"${name}"`))
        )
          throw new Error(`UE_V2_CURRENT_CONSTRAINT_SQL_REQUIRED:${model.table}:${name}`)
        return false
      }
      if (
        canonical.kind !== 'CheckConstraint' ||
        checkExpression(canonical.sql, model.table) !==
          checkExpression(declaration.value, model.table)
      )
        throw new Error(`UE_V2_CURRENT_CONSTRAINT_DECLARATION_CONFLICT:${model.table}:${name}`)
      return true
    }),
  )
}


export interface CurrentUniqueConstraint { name: string; columns: string[]; nullsNotDistinct?: boolean }

/** Preserve an already source-created named UNIQUE only when its complete representable semantics match. */
export function retainCurrentModelUniqueConstraints(constraints: Record<string, CurrentUniqueConstraint>, model: CurrentModel) {
  return Object.fromEntries(Object.entries(constraints).filter(([name, declaration]) => {
    const canonical = model.databaseConstraints?.find(constraint => constraint.name === name)
    if (!canonical) {
      if (model.constraints.some(constraint => JSON.stringify(constraint).includes(`"${name}"`)))
        throw new Error(`UE_V2_CURRENT_CONSTRAINT_SQL_REQUIRED:${model.table}:${name}`)
      return false
    }
    const expected = `UNIQUE${declaration.nullsNotDistinct ? ' NULLS NOT DISTINCT' : ''} (${declaration.columns.map(quote).join(', ')})`
    // Explicit NULLS DISTINCT is PostgreSQL's default. Do not normalize order, expressions,
    // deferral, predicates or NULLS NOT DISTINCT: those change physical uniqueness semantics.
    const canonicalSql = canonical.sql.replace(/\bUNIQUE\s+NULLS\s+DISTINCT\b/i, 'UNIQUE')
    if (canonical.kind !== 'UniqueConstraint' || canonical.deferredUniqueIndex ||
      checkExpression(canonicalSql, model.table) !== checkExpression(expected, model.table))
      throw new Error(`UE_V2_CURRENT_UNIQUE_CONSTRAINT_DECLARATION_CONFLICT:${model.table}:${name}`)
    return true
  }))
}

/** Validate the full intersecting declaration family before compiling any per-table delta. */
export function assertCurrentModelConstraintDeclarations(entries: readonly {
  symbol: string; model: CurrentModel; checks: Record<string, { name: string; value: string }>; uniqueConstraints?: Record<string, CurrentUniqueConstraint>
}[]): void {
  const conflicts: { table: string; constraint: string; symbol: string; error: string }[] = []
  for (const { symbol, model, checks, uniqueConstraints } of entries) {
    for (const [name, declaration] of Object.entries(checks)) {
      try {
        retainCurrentModelChecks({ [name]: declaration }, model)
      } catch (error) {
        if (!(error instanceof Error) || !/^UE_V2_CURRENT_CONSTRAINT_(?:DECLARATION_CONFLICT|SQL_REQUIRED):/.test(error.message)) throw error
        conflicts.push({ table: model.table, constraint: name, symbol, error: error.message })
      }
    }
    for (const [name, declaration] of Object.entries(uniqueConstraints ?? {})) {
      try {
        retainCurrentModelUniqueConstraints({ [name]: declaration }, model)
      } catch (error) {
        if (!(error instanceof Error) || !/^UE_V2_CURRENT_(?:UNIQUE_CONSTRAINT_DECLARATION_CONFLICT|CONSTRAINT_SQL_REQUIRED):/.test(error.message)) throw error
        conflicts.push({ table: model.table, constraint: name, symbol, error: error.message })
      }
    }
  }
  if (conflicts.length) throw new Error('UE_V2_CURRENT_CONSTRAINT_DECLARATION_CONFLICTS:' + JSON.stringify(conflicts))
}

export function runCurrentSourcePython(
  wheelhouse: string,
  collector: 'current_models.py' | 'current_application.py',
): string {
  if (!wheelhouse || !path.isAbsolute(wheelhouse))
    throw new Error('UE_V2_OFFLINE_WHEELHOUSE_REQUIRED')
  const script = `
import os,pathlib,subprocess,sys
pathlib.Path("/workspace/tmp").mkdir(parents=True,exist_ok=True)
os.environ.update({"TMPDIR":"/workspace/tmp","TMP":"/workspace/tmp","TEMP":"/workspace/tmp"})
subprocess.run([sys.executable,"-m","pip","install","--quiet","--no-compile","--no-cache-dir","--disable-pip-version-check","--no-index","--require-hashes","--find-links","/workspace/wheels","--target","/workspace/deps","-r","/workspace/repo/apps/union-eyes/backend/requirements.lock"],check=True,stdout=sys.stderr)
sys.path.insert(0,"/workspace/deps")
sys.argv=[${JSON.stringify(collector)},"/workspace/repo"]
exec(compile(open("/workspace/repo/apps/union-eyes/scripts/bootstrap-v2/"+sys.argv[0]).read(),sys.argv[0],"exec"))
`
  const name = `ue-v2-source-${randomUUID()}`
  let result: ReturnType<typeof spawnSync>
  try {
    const started = spawnSync(
      'docker',
      [
        'run',
        // requirements.lock contains the canonical Linux x64 wheel hashes.
        '--platform',
        'linux/amd64',
        '-d',
        '--rm',
        '--name',
        name,
        '--label',
        'nzila.mission=UE_BOOTSTRAP_V2_SOURCE',
        '--network',
        'none',
        '--read-only',
        '--user',
        '65534:65534',
        '--tmpfs',
        '/workspace:rw,exec,size=768m',
        '--memory',
        '1536m',
        '--cpus',
        '2',
        '-e',
        'TMPDIR=/workspace/tmp',
        '-e',
        'TMP=/workspace/tmp',
        '-e',
        'TEMP=/workspace/tmp',
        'python:3.11-slim@sha256:e88e9763f943ec1834f992a4b51e0f24500486803e8bc534e5767af9ea65f6ce',
        'python',
        '-B',
        '-c',
        'import time;time.sleep(900)',
      ],
      { encoding: 'utf8', timeout: 30000 },
    )
    if (started.error || started.status !== 0)
      throw new Error(`UE_V2_COLLECTOR_START_FAILED:${started.error ?? started.stderr}`)
    const wheels = Object.fromEntries(
      readdirSync(wheelhouse, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith('.whl'))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((entry) => [
          entry.name,
          readFileSync(path.join(wheelhouse, entry.name)).toString('base64'),
        ]),
    )
    if (!Object.keys(wheels).length) throw new Error('UE_V2_OFFLINE_WHEELHOUSE_EMPTY')
    const sources: Record<string, string> = {}
    for (const file of currentBackendSourceFiles())
      sources[path.relative(root, file).replaceAll('\\', '/')] =
        readFileSync(file).toString('base64')
    for (const file of [
      'apps/union-eyes/backend/requirements.lock',
      `apps/union-eyes/scripts/bootstrap-v2/${collector}`,
    ])
      sources[file] = readFileSync(path.join(root, ...file.split('/'))).toString('base64')
    const copied = spawnSync(
      'docker',
      [
        'exec',
        '-i',
        name,
        'python',
        '-B',
        '-c',
        'import json,sys,base64,pathlib; payload=json.load(sys.stdin); [(pathlib.Path("/workspace").joinpath(scope,name).parent.mkdir(parents=True,exist_ok=True),pathlib.Path("/workspace").joinpath(scope,name).write_bytes(base64.b64decode(data))) for scope,files in payload.items() for name,data in files.items()]',
      ],
      { input: JSON.stringify({ wheels, repo: sources }), encoding: 'utf8', timeout: 120000 },
    )
    if (copied.error || copied.status !== 0)
      throw new Error(`UE_V2_OFFLINE_WHEEL_COPY_FAILED:${copied.error ?? copied.stderr}`)
    result = spawnSync('docker', ['exec', name, 'python', '-B', '-c', script], {
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      timeout: 600000,
    })
  } finally {
    const residual = spawnSync(
      'docker',
      [
        'ps',
        '-aq',
        '--filter',
        `name=^${name}$`,
        '--filter',
        'label=nzila.mission=UE_BOOTSTRAP_V2_SOURCE',
      ],
      { encoding: 'utf8', timeout: 30000 },
    )
    if (residual.error || residual.status !== 0)
      throw new Error(
        `UE_V2_COLLECTOR_CLEANUP_INSPECTION_FAILED:${residual.error ?? residual.stderr}`,
      )
    if (residual.stdout.trim()) {
      const cleanup = spawnSync('docker', ['rm', '-f', '-v', residual.stdout.trim()], {
        encoding: 'utf8',
        timeout: 30000,
      })
      if (cleanup.error || cleanup.status !== 0)
        throw new Error(`UE_V2_COLLECTOR_CLEANUP_FAILED:${cleanup.error ?? cleanup.stderr}`)
    }
  }
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`UE_V2_CURRENT_MODEL_COLLECTION_FAILED:${result.stderr}`)
  return String(result.stdout)
}

export function collectModels(wheelhouse: string): CollectedModels {
  const model: CollectedModels = JSON.parse(runCurrentSourcePython(wheelhouse, 'current_models.py'))
  if (
    model.contractVersion !== '2.0' ||
    model.historicalMigrationReplay ||
    model.databaseConnectionsDuringCollection !== 0
  )
    throw new Error('UE_V2_CURRENT_SOURCE_COLLECTION_BOUNDARY')
  for (const [file, digest] of Object.entries(model.sourceDigests))
    if (
      !file.startsWith('python:') &&
      hash(readFileSync(path.join(root, ...file.split('/')), 'utf8')) !== digest
    )
      throw new Error(`UE_V2_SOURCE_DIGEST_CHANGED:${file}`)
  if (model.models.some((entry) => entry.columns.some((column) => !column.defaultKind)))
    throw new Error('UE_V2_CURRENT_DEFAULT_METADATA_REQUIRED')
  return model
}

export interface SourceTable {
  name: string
  columns: { name: string; type: string; notNull: boolean }[]
  authority: StorageAuthorityEntry | null
  source: string
  sourceDigest: string
  foreignKeys: SourceForeignKey[]
}
export interface V2Plan {
  contractVersion: '2.0'
  lineage: 'PROSPECTIVE_UE_BOOTSTRAP_V2'
  scope: 'UE_OPERATIONAL'
  currentModels: CollectedModels
  statements: { canonicalId: string; sql: string; source: string; sourceDigest: string }[]
  tables: SourceTable[]
  decisions: Record<string, unknown>[]
  exclusions: { table: string; reason: string }[]
  securityBlockers: { table: string; reason: string }[]
  sourceCommitments: Record<string, string>
  authExecution?: { compilerSource: string; roles: string[] }
  installerExecution?: {
    prerequisiteSource: string
    functionOwnerRoles: string[]
  }
  frameworkExecution?: {
    compilerSource: string
    roles: string[]
    tables: string[]
    platformMetadataTables?: string[]
  }
}
function schemaSources() {
  const files: string[] = []
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const target = path.join(dir, entry.name)
      if (entry.isDirectory() && entry.name !== '__tests__') walk(target)
      else if (entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
        files.push(target)
    }
  }
  walk(path.join(root, 'apps', 'union-eyes', 'db', 'schema'))
  for (const name of readdirSync(path.join(root, 'apps', 'union-eyes', 'db')))
    if (/^schema-.*\.ts$/.test(name)) files.push(path.join(root, 'apps', 'union-eyes', 'db', name))
  return files.sort()
}

export function currentBackendSourceFiles(): string[] {
  const files: string[] = []
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (['migrations', '__pycache__', '.venv', 'venv', 'node_modules'].includes(entry.name))
        continue
      const file = path.join(directory, entry.name)
      if (entry.isDirectory()) walk(file)
      else if (entry.isFile() && entry.name.endsWith('.py')) files.push(file)
    }
  }
  walk(path.join(root, 'apps', 'union-eyes', 'backend'))
  return files.sort()
}

export function currentBackendSourceDigests(): Record<string, string> {
  return Object.fromEntries(
    currentBackendSourceFiles().map((file) => [
      path.relative(root, file).replaceAll('\\', '/'),
      hash(readFileSync(file, 'utf8')),
    ]),
  )
}

interface DrizzleSnapshotJson {
  tables: Record<
    string,
    {
      columns: Record<
        string,
        { name: string; type: string; typeSchema?: string; default?: unknown }
      >
      indexes: Record<
        string,
        { name: string; columns: Array<{ expression: string; isExpression?: boolean }> } & Record<
          string,
          unknown
        >
      >
      foreignKeys: Record<
        string,
        { columnsFrom: string[]; columnsTo: string[]; tableTo: string; schemaTo?: string } & Record<
          string,
          unknown
        >
      >
      uniqueConstraints: Record<string, CurrentUniqueConstraint>
      checkConstraints: Record<string, { name: string; value: string }>
    } & Record<string, unknown>
  >
  enums: Record<string, { name: string; schema?: string; values: string[] }>
  schemas?: Record<string, unknown>
}

/** The canonical auth declaration producer is shared with the additive
 * legacy bootstrap; neither caller derives declarations from a live catalog. */
export async function buildCurrentPlatformAuthSource() {
  const drizzleKit = await import('drizzle-kit/api')
  const generateDrizzleJson = (input: Record<string, unknown>) =>
    drizzleKit.generateDrizzleJson(input as never) as unknown as DrizzleSnapshotJson
  const generateMigration = (from: DrizzleSnapshotJson, to: DrizzleSnapshotJson) =>
    drizzleKit.generateMigration(from as never, to as never) as Promise<string[]>
  const authSource = 'packages/db/src/schema/auth.ts'
  const authSchema: Record<string, unknown> = currentPlatformAuthSchema
  const authDigest = hash(readFileSync(path.join(root, ...authSource.split('/')), 'utf8'))
  const statements: V2Plan['statements'] = []
  const tables: SourceTable[] = []
  statements.push({
    canonicalId: 'CURRENT_SCHEMA:user_management',
    sql: 'CREATE SCHEMA user_management AUTHORIZATION ue_v2_owner;',
    source: authSource,
    sourceDigest: authDigest,
  })
  for (const [symbol, table] of Object.entries(authSchema).sort(([a], [b]) => a.localeCompare(b))) {
    if (!is(table, PgTable)) continue
    const config = getTableConfig(table)
    if (config.schema !== 'user_management')
      throw new Error(`UE_V2_PLATFORM_AUTH_SCOPE_MISMATCH:${config.name}`)
    const snapshot = generateDrizzleJson({ [symbol]: table })
    snapshot.schemas = {}
    const ddl = await generateMigration(generateDrizzleJson({}), snapshot)
    for (const [index, sql] of ddl.entries()) {
      assertNoProtectedConstraintDrop(sql)
      statements.push({
        canonicalId: `PLATFORM_AUTH_CURRENT:${config.name}:${index}`,
        sql,
        source: authSource,
        sourceDigest: authDigest,
      })
    }
    tables.push({
      name: `user_management.${config.name}`,
      columns: config.columns.map((column) => ({
        name: column.name,
        type: column.getSQLType(),
        notNull: column.notNull,
      })),
      authority: null,
      source: authSource,
      sourceDigest: authDigest,
      foreignKeys: [],
    })
  }
  return { source: authSource, sourceDigest: authDigest, statements, tables }
}

/** The single current declaration producer shared by the source plan and the
 * data-preserving legacy bootstrap. It never consults a live database. */
export async function buildCurrentPlatformIdentitySource() {
  const drizzleKit = await import('drizzle-kit/api')
  const generateDrizzleJson = (input: Record<string, unknown>) =>
    drizzleKit.generateDrizzleJson(input as never) as unknown as DrizzleSnapshotJson
  const generateMigration = (from: DrizzleSnapshotJson, to: DrizzleSnapshotJson) =>
    drizzleKit.generateMigration(from as never, to as never) as Promise<string[]>
  const bindingSource = 'packages/db/src/schema/platform-authorization.ts'
  const bindingDigest = hash(readFileSync(path.join(root, ...bindingSource.split('/')), 'utf8'))
  const statements: V2Plan['statements'] = []
  const bindingConfig = getTableConfig(platformIdentityBindings)
  const bindingSnapshot = generateDrizzleJson({ platformIdentityBindings })
  for (const [index, sql] of (
    await generateMigration(generateDrizzleJson({}), bindingSnapshot)
  ).entries()) {
    assertNoProtectedConstraintDrop(sql)
    statements.push({
      canonicalId: `PLATFORM_IDENTITY_CURRENT:${index}`,
      sql,
      source: bindingSource,
      sourceDigest: bindingDigest,
    })
  }
  const table: SourceTable = {
    name: bindingConfig.name,
    source: bindingSource,
    sourceDigest: bindingDigest,
    columns: bindingConfig.columns.map((column) => ({
      name: column.name,
      type: column.getSQLType(),
      notNull: column.notNull,
    })),
    foreignKeys: [
      {
        column: 'platform_user_id',
        table: 'user_management.users',
        referencedColumn: 'user_id',
      },
    ],
    authority: {
      table: bindingConfig.name,
      classification: 'CONTAINED_NO_AUTHORITY',
      reason:
        'No ordinary or legacy system authority; canonical provider resolver receives independently qualified column-only auth grants.',
      supportingCapability: ['packages/platform-auth/src/provider-identity.ts'],
      requiredRuntimePrivileges: [],
      requiredSystemPrivileges: [],
      invocationAuthority: 'NONE',
      dbExecutionPrincipal: 'NONE',
      reviewPriority: 'NONE',
    },
  }
  const decision = {
    relation: bindingConfig.name,
    disposition: 'CANONICAL_SHARED_AUTH_IDENTITY_BINDING',
    source: bindingSource,
    sourceDigest: bindingDigest,
    rationale:
      'Authenticated current provider resolver requires immutable verified subject binding and canonical auth-user FK; ordinary and legacy system roles receive no authority.',
  }
  return { source: bindingSource, sourceDigest: bindingDigest, statements, table, decision }
}

const externalReadStorageDeclarations = [
  { source: 'apps/union-eyes/db/schema/domains/documents/external-read.ts', table: externalReadConsents },
  { source: 'apps/union-eyes/db/schema/domains/documents/external-read.ts', table: externalReadQualifications },
  { source: 'apps/union-eyes/db/schema/representation-authority-schema.ts', table: representationAuthorities },
  { source: 'apps/union-eyes/db/schema/representation-authority-schema.ts', table: externalMatterAccessGrants },
  { source: 'apps/union-eyes/db/schema/representation-authority-schema.ts', table: externalDocumentAccessGrants },
] as const

export const EXTERNAL_READ_DECLARATION_OWNERS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(externalReadStorageDeclarations.map(({ source, table }) => [getTableConfig(table).name, source])),
)

export function externalReadStorageAuthority(name: string, source: string): StorageAuthorityEntry {
  if (EXTERNAL_READ_DECLARATION_OWNERS[name] !== source)
    throw new Error(`UE_V2_EXTERNAL_READ_STORAGE_SOURCE_REQUIRED:${name}`)
  return { table: name, classification: 'CONTAINED_NO_AUTHORITY',
    reason: 'Current external read storage is accessible only through the independently inspected private consent/qualification functions. Retain the existing representation records without conferring membership or raw ordinary/system grant, mutation or discovery authority.',
    supportingCapability: [source, 'apps/union-eyes/lib/external-resource-read/source.ts'],
    requiredRuntimePrivileges: [], requiredSystemPrivileges: [], invocationAuthority: 'NONE',
    dbExecutionPrincipal: 'NONE', reviewPriority: 'NONE' }
}

/** The two new declarations have one source producer for fresh and legacy
 * installation. The three retained representation declarations keep their
 * existing schema producer and receive only a prospective authority decision. */
export async function buildCurrentExternalReadSource() {
  const drizzleKit = await import('drizzle-kit/api')
  const source = 'apps/union-eyes/db/schema/domains/documents/external-read.ts'
  const sourceDigest = hash(readFileSync(path.join(root, ...source.split('/')), 'utf8'))
  const declarations = { externalReadConsents, externalReadQualifications }
  const snapshot = drizzleKit.generateDrizzleJson(declarations as never) as unknown as DrizzleSnapshotJson
  const empty = drizzleKit.generateDrizzleJson({} as never) as unknown as DrizzleSnapshotJson
  const ddl = await drizzleKit.generateMigration(empty as never, snapshot as never)
  const statements: V2Plan['statements'] = ddl.map((sql, index) => {
    assertNoProtectedConstraintDrop(sql)
    return { canonicalId: `EXTERNAL_READ_CURRENT:${index}`, sql, source, sourceDigest }
  })
  const tables: SourceTable[] = Object.values(declarations).map(table => {
    const config = getTableConfig(table)
    if (config.schema && config.schema !== 'public')
      throw new Error(`UE_V2_EXTERNAL_READ_STORAGE_SCHEMA_REQUIRED:${config.name}`)
    return { name: config.name, source, sourceDigest,
      columns: config.columns.map(column => ({ name: column.name, type: column.getSQLType(), notNull: column.notNull })),
      foreignKeys: config.foreignKeys.flatMap(key => {
        const reference = key.reference(), parent = getTableConfig(reference.foreignTable)
        if (parent.schema && parent.schema !== 'public') throw new Error('UE_V2_EXTERNAL_READ_STORAGE_PARENT_REQUIRED')
        return sourceForeignKeyColumns(reference.columns.map(column => column.name), reference.foreignColumns.map(column => column.name), parent.name)
      }),
      authority: externalReadStorageAuthority(config.name, source) }
  })
  if (new Set(tables.map(table => table.name)).size !== 2 || Object.keys(snapshot.tables).length !== 2)
    throw new Error('UE_V2_EXTERNAL_READ_STORAGE_CENSUS_REQUIRED')
  return { source, sourceDigest, statements, tables }
}

export async function buildPlan(wheelhouse: string): Promise<V2Plan> {
  // drizzle-kit derives its declaration types from its own zod schema; under zod 4 they widen to unknown, so the fields
  // this planner reads are stated once here (the runtime shapes are unchanged).
  const drizzleKit = await import('drizzle-kit/api')
  const generateDrizzleJson = (input: Record<string, unknown>) =>
    drizzleKit.generateDrizzleJson(input as never) as unknown as DrizzleSnapshotJson
  const generateMigration = (from: DrizzleSnapshotJson, to: DrizzleSnapshotJson) =>
    drizzleKit.generateMigration(from as never, to as never) as Promise<string[]>
  const loadSchema = createRequire(import.meta.url)
  const applicationSchema: Record<string, unknown> = {
    ...loadSchema(path.join(root, 'apps', 'union-eyes', 'db', 'schema', 'index.ts')),
  }
  assertWorkflowFamilyExports(applicationSchema)
  // Source-declared contained stores still need their exact physical constraints;
  // reachability and declaration convergence confer no runtime authority.
  const workflowDeclarationNames = new Set<string>(CURRENT_WORKFLOW_STORE_FAMILIES.flatMap(family => family.declarations.map(table => getTableConfig(table).name)))
  assertDrizzleFamilyReachability('tenant-exit', [tenantExitRequests,tenantExitArtifacts], applicationSchema)
  assertDrizzleFamilyReachability('member-lifecycle', MEMBER_LIFECYCLE_TABLE_DECLARATIONS, applicationSchema)
  assertDrizzleFamilyReachability('governed-matter', GOVERNED_MATTER_TABLE_DECLARATIONS, applicationSchema)
  const currentModels = collectModels(wheelhouse)
  const operationalSources = [
    {
      declaration: 'apps/union-eyes/db/schema/mobile-devices-schema.ts',
      caller: 'apps/union-eyes/app/api/mobile/sync/route.ts',
    },
    {
      declaration: 'apps/union-eyes/db/schema/policy-engine-schema.ts',
      caller: 'apps/union-eyes/lib/services/policy-engine.ts',
    },
    {
      declaration: 'apps/union-eyes/db/schema/ingestion-schema.ts',
      caller: 'apps/union-eyes/app/api/admin/duplicates/route.ts',
    },
    {
      declaration: 'apps/union-eyes/db/schema/sso-scim-schema.ts',
      caller: 'apps/union-eyes/app/api/enterprise/sso/providers/route.ts',
    },
    {
      declaration: 'apps/union-eyes/db/schema/integration-schema.ts',
      caller: 'apps/union-eyes/app/api/extensions/[id]/route.ts',
    },
    {
      declaration: 'apps/union-eyes/db/schema/workbook-schema.ts',
      caller: 'apps/union-eyes/app/[locale]/workbook/[id]/page.tsx',
    },
    {
      declaration: 'apps/union-eyes/db/schema/deadline-engine-schema.ts',
      caller: 'apps/union-eyes/lib/deadline-engine/reminder-worker.ts',
    },
    {
      declaration: 'apps/union-eyes/db/schema/domains/financial/chart-of-accounts.ts',
      caller: 'apps/union-eyes/services/clc/chart-of-accounts.ts',
    },
  ]
  for (const entry of operationalSources) {
    const declarations: Record<string, unknown> = loadSchema(
      path.join(root, ...entry.declaration.split('/')),
    )
    for (const [symbol, value] of Object.entries(declarations))
      if (is(value, PgTable)) applicationSchema[symbol] = value
  }
  const enumExports = Object.fromEntries(
    Object.entries(applicationSchema).filter(([, value]) => isPgEnum(value)),
  )
  const files = schemaSources()
  const sourceText = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]))
  const commitments = Object.fromEntries(
    files.map((file) => [
      path.relative(root, file).replaceAll('\\', '/'),
      hash(sourceText.get(file)!),
    ]),
  )
  for (const file of [
    'pnpm-lock.yaml',
    'packages/db/src/auth-email-check.ts',
    'apps/union-eyes/tsconfig.json',
    'packages/config/tsconfig.nextjs.json',
    'packages/config/tsconfig.base.json',
    'apps/union-eyes/backend/requirements.lock',
    'apps/union-eyes/db/schema-authority/registry.json',
    'apps/union-eyes/db/schema-authority/runtime-required-contract.json',
    'apps/union-eyes/db/schema-authority/runtime-drift-dispositions.json',
    'apps/union-eyes/scripts/rls-enforcement/enforcement-geometry-overrides.ts',
    'apps/union-eyes/scripts/bootstrap-v2/current_models.py',
    'apps/union-eyes/scripts/bootstrap-v2/current-index-semantics.ts',
    'apps/union-eyes/scripts/bootstrap-v2/current-unique-caller-contract.ts',
    'apps/union-eyes/scripts/bootstrap-v2/current-unique-owner-promotion.ts',
    'apps/union-eyes/scripts/bootstrap-v2/current_application.py',
    'apps/union-eyes/scripts/bootstrap-v2/framework_application.py',
    'apps/union-eyes/scripts/bootstrap-v2/backend-application.ts',
    'apps/union-eyes/scripts/bootstrap-v2/manifest-application.ts',
    'apps/union-eyes/scripts/bootstrap-v2/manifest.ts',
    'apps/union-eyes/scripts/bootstrap-v2/manifest-trace.ts',
    'apps/union-eyes/scripts/bootstrap-v2/manifest-security.ts',
    'apps/union-eyes/scripts/bootstrap-v2/manifest-defaults.ts',
    'apps/union-eyes/scripts/lib/sql-census/parse.ts',
    'apps/union-eyes/scripts/bootstrap-v2/source.ts',
    'apps/union-eyes/scripts/bootstrap-v2/declared-family-projection.ts',
    'apps/union-eyes/scripts/bootstrap-v2/operational-schema-family.ts',
    'apps/union-eyes/scripts/bootstrap-v2/source-schema-shape.ts',
    'apps/union-eyes/scripts/lib/source-projection-memo.ts',
    'apps/union-eyes/db/schema/domains/infrastructure/alerting.ts',
    'apps/union-eyes/db/schema/domains/infrastructure/operational-controls.ts',
    // Read at runtime by db/auth/operational-controls-authority.ts and support-grant-current-programme.ts.
    'apps/union-eyes/db/migrations-cache/0080_operational_controls_rls_closure.sql',
    'apps/union-eyes/db/migrations-platform/0115_support_grant_authority_closure.sql',
    'apps/union-eyes/backend/auth_core/member_lifecycle_models.py',
    'apps/union-eyes/db/schema/tenant-exit-schema.ts',
    'apps/union-eyes/db/auth/tenant-exit-guards.ts',
    'apps/union-eyes/db/auth/tenant-exit-storage-contract.ts',
    'apps/union-eyes/db/rls-storage-authority/tenant-exit.ts',
    'apps/union-eyes/lib/tenant-exit/contract.ts',
    'apps/union-eyes/lib/tenant-exit/artifact-envelope.ts',
    'apps/union-eyes/lib/tenant-exit/receipt-proof.ts',
    'apps/union-eyes/lib/tenant-exit/payload-verification.ts',
    'apps/union-eyes/lib/tenant-exit/case-projection.ts',
    'apps/union-eyes/lib/tenant-exit/service.ts',
    'apps/union-eyes/lib/tenant-exit/candidates.ts',
    'apps/union-eyes/lib/tenant-exit/client.ts',
    'apps/union-eyes/lib/tenant-exit/http.ts',
    'apps/union-eyes/lib/tenant-exit/storage-policy.ts',
    'apps/union-eyes/components/tenant-exit/tenant-exit-panel.tsx',
    'apps/union-eyes/app/[locale]/dashboard/settings/tenant-exit/page.tsx',
    'apps/union-eyes/app/api/tenant-exit/candidates/route.ts',
    'apps/union-eyes/app/api/tenant-exit/requests/route.ts',
    'apps/union-eyes/app/api/tenant-exit/requests/[id]/route.ts',
    'apps/union-eyes/app/api/tenant-exit/requests/[id]/cancel/route.ts',
    'apps/union-eyes/app/api/tenant-exit/requests/[id]/prepare/route.ts',
    'apps/union-eyes/app/api/tenant-exit/requests/[id]/receipt/route.ts',
    'apps/union-eyes/app/api/tenant-exit/requests/[id]/artifact/route.ts',
    'apps/union-eyes/db/schema/member-lifecycle-schema.ts',
    'apps/union-eyes/db/auth/member-lifecycle-guards.ts',
    'apps/union-eyes/scripts/bootstrap-v2/member-lifecycle-storage-contract.ts',
    'apps/union-eyes/db/migrations-platform/0108_member_lifecycle_facts.sql',
    'apps/union-eyes/db/migrations-cache/0079_member_lifecycle_rls_closure.sql',
    'apps/union-eyes/backend/auth_core/governed_matter_models.py',
    'apps/union-eyes/db/schema/governed-matter-schema.ts',
    'apps/union-eyes/db/auth/governed-matter-guards.ts',
    'apps/union-eyes/scripts/bootstrap-v2/governed-matter-storage-contract.ts',
    'apps/union-eyes/db/migrations-platform/0121_governed_matters.sql',
    'apps/union-eyes/db/migrations-platform/0122_member_category_fact.sql',
    'apps/union-eyes/db/migrations-platform/0123_inbound_payload_retention.sql',
    'apps/union-eyes/db/migrations-cache/0086_governed_matters_rls.sql',
    'apps/union-eyes/lib/import/strict-csv.ts',
    'apps/union-eyes/lib/membership/lifecycle/api.ts',
    'apps/union-eyes/lib/membership/lifecycle/contract.ts',
    'apps/union-eyes/lib/membership/lifecycle/errors.ts',
    'apps/union-eyes/lib/membership/lifecycle/identity-reviews.ts',
    'apps/union-eyes/lib/membership/lifecycle/import-authority.ts',
    'apps/union-eyes/lib/membership/lifecycle/service.ts',
    'apps/union-eyes/lib/membership/lifecycle/transfers.ts',
    'apps/union-eyes/app/api/members/import/route.ts',
    'apps/union-eyes/app/api/grievances/import/route.ts',
    'apps/union-eyes/app/api/members/[id]/lifecycle/route.ts',
    'apps/union-eyes/app/api/membership-transfers/route.ts',
    'apps/union-eyes/app/api/membership-transfers/[id]/route.ts',
    'apps/union-eyes/app/api/member-identity-reviews/route.ts',
    'apps/union-eyes/app/api/member-identity-reviews/[id]/route.ts',
    'apps/union-eyes/scripts/bootstrap-v2/security.ts',
    'apps/union-eyes/scripts/bootstrap-v2/foreign-key-groups.ts',
    'apps/union-eyes/scripts/bootstrap-v2/declared-constraint-identities.ts',
    'apps/union-eyes/scripts/bootstrap-v2/contained-parent-policies.ts',
    'apps/union-eyes/scripts/bootstrap-v2/physical-trigger-source.ts',
    'apps/union-eyes/scripts/bootstrap-v2/external-read-installer-bridge.ts',
    'apps/union-eyes/db/auth/business-session-policy.ts',
    'apps/union-eyes/db/auth/business-session-event-guard.ts',
    'apps/union-eyes/db/auth/messaging-physical-guards.ts',
    'apps/union-eyes/db/auth/authority-physical-guards.ts',
    'apps/union-eyes/db/auth/enterprise-workflow-guards.ts',
    'apps/union-eyes/db/auth/retained-evidence-guards.ts',
    'apps/union-eyes/db/auth/document-admission-guards.ts',
    'apps/union-eyes/db/auth/notification-provider-identity.ts',
    'apps/union-eyes/db/auth/security-companions.ts',
    'apps/union-eyes/db/auth/external-packet-companion.ts',
    'apps/union-eyes/db/auth/catalog-installed-profile-source.ts',
    'apps/union-eyes/scripts/bootstrap-v2/external-packet-installer-bridge.ts',
    'apps/union-eyes/scripts/bootstrap-v2/execution-roles.ts',
    'apps/union-eyes/db/rls-storage-authority/external-packet.ts',
    'apps/union-eyes/db/auth/external-packet-authority.ts',
    'apps/union-eyes/db/auth/external-packet-party.ts',
    'apps/union-eyes/db/auth/external-packet-prepare-identity.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-owner.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-current-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-source-policies.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-institution-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-prepare-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-lifecycle-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-read-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-document-program.ts',
    'apps/union-eyes/lib/ingestion/document-admission-contract.ts',
    'apps/union-eyes/lib/representation-workflows/external-packet-choice-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-recipient-code-program.ts',
    'apps/union-eyes/lib/representation-workflows/external-recipient-link-program.ts',
    'apps/union-eyes/db/auth/member-access-projection.ts',
    'tooling/scripts/lib/union-eyes-security-companion-contract.ts',
    'apps/union-eyes/db/auth/notification-provider-legacy-guard.ts',
    'tooling/scripts/lib/union-eyes-base-integrity-upgrade.ts',
    'apps/union-eyes/db/auth/case-scope-physical-guards.ts',
    'apps/union-eyes/db/auth/case-primary-domain-guards.ts',
    'apps/union-eyes/db/auth/reward-nomination-guards.ts',
    'apps/union-eyes/db/auth/case-authority-reader-schema.ts',
    'apps/union-eyes/lib/external-resource-read/source.ts',
    'apps/union-eyes/lib/external-resource-read/institutional-source.ts',
    'apps/union-eyes/lib/external-resource-read/auth-bridge.ts',
    'apps/union-eyes/lib/external-resource-read/catalog.ts',
    'apps/union-eyes/lib/external-resource-read/audit-contract.ts',
    'apps/union-eyes/lib/external-resource-read/qualification.ts',
    'apps/union-eyes/lib/external-resource-read/reader.ts',
    'apps/union-eyes/db/auth/case-assignee-predicate.ts',
    'apps/union-eyes/lib/cases/case-permissions.ts',
    'apps/union-eyes/lib/cases/case-role-access.ts',
    'apps/union-eyes/db/auth/conversation-assignee-predicate.ts',
    'apps/union-eyes/lib/authority/capacity.ts',
    'apps/union-eyes/lib/authority/common.ts',
    'apps/union-eyes/lib/authority/counsel-boundary.ts',
    'apps/union-eyes/lib/authority/document-class.ts',
    'apps/union-eyes/lib/authority/issuance.ts',
    'apps/union-eyes/lib/authority/kernel.ts',
    'apps/union-eyes/lib/authority/ontology.ts',
    'apps/union-eyes/lib/authority/policies/case.ts',
    'apps/union-eyes/lib/authority/policies/election.ts',
    'apps/union-eyes/lib/authority/policies/finance.ts',
    'apps/union-eyes/lib/authority/policies/governance.ts',
    'apps/union-eyes/lib/authority/policies/message.ts',
    'apps/union-eyes/lib/authority/policies/workaid.ts',
    'apps/union-eyes/lib/authority/review-intake-types.ts',
    'apps/union-eyes/lib/authority/store/active-membership-source.ts',
    'apps/union-eyes/lib/authority/store/audit.ts',
    'apps/union-eyes/lib/authority/store/case-ownership-backfill.ts',
    'apps/union-eyes/lib/authority/store/case-ownership.ts',
    'apps/union-eyes/lib/authority/store/case-read-batch.ts',
    'apps/union-eyes/lib/authority/store/counsel.ts',
    'apps/union-eyes/lib/authority/store/executor.ts',
    'apps/union-eyes/lib/authority/store/facts.ts',
    'apps/union-eyes/lib/authority/store/finance-route-adapter.ts',
    'apps/union-eyes/lib/authority/store/idempotency.ts',
    'apps/union-eyes/lib/authority/store/identity.ts',
    'apps/union-eyes/lib/authority/store/lifecycle.ts',
    'apps/union-eyes/lib/authority/store/membership-reconciliation.ts',
    'apps/union-eyes/lib/authority/store/mutations.ts',
    'apps/union-eyes/lib/authority/store/platform-identity.ts',
    'apps/union-eyes/lib/authority/store/read-lock.ts',
    'apps/union-eyes/lib/authority/store/review-intake.ts',
    'apps/union-eyes/lib/authority/store/workaid-disclosure.ts',
    'apps/union-eyes/lib/authority/store/workflow.ts',
    'apps/union-eyes/lib/authority/subordinate-authority-register.ts',
    'apps/union-eyes/lib/authority/workaid-disclosure.ts',
    'apps/union-eyes/lib/db/read-batch-executor.ts',
    'apps/union-eyes/scripts/bootstrap-v2/authenticated-casework-load.ts',
    'apps/union-eyes/scripts/bootstrap-v2/current-authority.ts',
    'apps/union-eyes/db/auth/authority-issuer-guards.ts',
    'apps/union-eyes/db/auth/queued-case-mail.ts',
    'apps/union-eyes/db/auth/deadline-reminder-authority.ts',
    'apps/union-eyes/lib/deadline-engine/recipient-authority.ts',
    'apps/union-eyes/lib/procedural-rules/case-source.ts',
    'apps/union-eyes/lib/cases/formalization.ts',
    'apps/union-eyes/lib/cases/formal-continuation.ts',
    'apps/union-eyes/lib/membership/history-instant.ts',
    'apps/union-eyes/lib/membership/history-integrity.ts',
    'apps/union-eyes/lib/cases/formal-continuation-read.ts',
    'apps/union-eyes/lib/cases/case-matter-state.ts',
    'apps/union-eyes/lib/cases/case-matter-rollup.ts',
    'apps/union-eyes/app/api/analytics/operational/derived-case-metrics/route.ts',
    'apps/union-eyes/app/api/pilot/current/route.ts',
    'apps/union-eyes/lib/pilot/pilot-measurements.ts',
    'apps/union-eyes/actions/analytics-actions.ts',
    'apps/union-eyes/lib/services/lro-metrics.ts',
    'apps/union-eyes/app/api/organizations/[id]/analytics/route.ts',
    'apps/union-eyes/app/api/organizations/current/route.ts',
    'apps/union-eyes/app/api/organizations/[id]/route.ts',
    'apps/union-eyes/app/api/members/[id]/history/route.ts',
    'apps/union-eyes/lib/deadline-engine/reminder-cancellation.ts',
    'apps/union-eyes/lib/documents/case-document-read.ts',
    'apps/union-eyes/lib/documents/case-document-target.ts',
    'apps/union-eyes/lib/documents/case-document-write.ts',
    'apps/union-eyes/lib/documents/formal-case-document.ts',
    'apps/union-eyes/lib/documents/formal-case-document-contract.ts',
    'apps/union-eyes/lib/documents/download-issuance.ts',
    'apps/union-eyes/lib/documents/document-read-lock.ts',
    'apps/union-eyes/app/api/documents/intakes/route.ts',
    'apps/union-eyes/app/api/documents/repository/route.ts',
    'apps/union-eyes/app/api/documents/repository/[id]/route.ts',
    'apps/union-eyes/app/api/documents/repository/[id]/versions/route.ts',
    'apps/union-eyes/lib/documents/case-submission-contract.ts',
    'apps/union-eyes/lib/documents/case-submission-source.ts',
    'apps/union-eyes/lib/documents/case-submission.ts',
    'apps/union-eyes/lib/documents/case-submission-client.ts',
    'apps/union-eyes/lib/documents/document-repository-client.ts',
    'apps/union-eyes/lib/cba/source-client.ts',
    'apps/union-eyes/components/bargaining/agreement-source-console.tsx',
    'apps/union-eyes/components/documents/ocr-upload.tsx',
    'apps/union-eyes/lib/representation-workflows/service.ts',
    'apps/union-eyes/lib/representation-workflows/handoff-packet.ts',
    'apps/union-eyes/lib/representation-workflows/definition-schema.ts',
    'apps/union-eyes/lib/representation-workflows/packet-recipient.ts',
    'apps/union-eyes/lib/representation-workflows/packet-documents.ts',
    'apps/union-eyes/lib/representation-workflows/packet-digest.ts',
    'apps/union-eyes/lib/representation-workflows/handoff-archive-format.ts',
    'apps/union-eyes/lib/representation-workflows/handoff-archive-contract.ts',
    'apps/union-eyes/lib/representation-workflows/handoff-archive.ts',
    'apps/union-eyes/app/api/grievances/[id]/handoff-packets/received/route.ts',
    'apps/union-eyes/app/api/grievances/[id]/handoff-packets/[packetId]/download/route.ts',
    'apps/union-eyes/components/inbox/inbox-console.tsx',
    'apps/union-eyes/components/claims/claim-list-table.tsx',
    'apps/union-eyes/lib/dashboard-metrics.ts',
    'apps/union-eyes/app/api/dashboard/stats/route.ts',
    'apps/union-eyes/app/api/claims/route.ts',
    'apps/union-eyes/components/workbench/workbench-console.tsx',
    'apps/union-eyes/lib/cases/workbench-projection.ts',
    'apps/union-eyes/lib/cases/case-list.ts',
    'apps/union-eyes/components/member/member-home.tsx',
    'apps/union-eyes/components/claims/member-case-list.tsx',
    'apps/union-eyes/components/claims/claim-row.ts',
    'apps/union-eyes/lib/cases/assignment-deadline-convergence.ts',
    'apps/union-eyes/lib/cases/assignment-capacity.ts',
    'apps/union-eyes/lib/deadline-engine/delivery-intent.ts',
    'apps/union-eyes/lib/deadline-engine/email-adapter.ts',
    'apps/union-eyes/lib/email-service.ts',
    'apps/union-eyes/lib/deadline-engine/reminder-recovery.ts',
    'apps/union-eyes/lib/procedural-rules/grievance-procedure.ts',
    'apps/union-eyes/lib/procedural-rules/case-workflow.ts',
    'apps/union-eyes/lib/procedural-rules/agreement-edition.ts',
    'apps/union-eyes/lib/cases/case-deadlines.ts',
    'apps/union-eyes/lib/services/case-access-service.ts',
    'apps/union-eyes/lib/cases/automatic-assignment.ts',
    'apps/union-eyes/lib/services/deadline-confirmation-service.ts',
    'apps/union-eyes/lib/deadline-engine/recipient-resolver.ts',
    'apps/union-eyes/lib/deadline-engine/reminder-scheduler.ts',
    'apps/union-eyes/lib/deadline-engine/reminder-worker.ts',
    'apps/union-eyes/lib/deadline-engine/assignment-sync.ts',
    'apps/union-eyes/lib/authority/store/case-scope.ts',
    'apps/union-eyes/lib/authority/store/queued-case-mail.ts',
    'apps/union-eyes/db/auth/physical-guard-catalog.ts',
    'apps/union-eyes/db/migrations-platform/0013_authority_kernel_storage.sql',
    'apps/union-eyes/db/migrations-platform/0029_message_thread_authority_scope.sql',
    'apps/union-eyes/db/migrations-platform/0030_message_retention_authority_scope.sql',
    'apps/union-eyes/db/migrations-platform/0035_election_supersession_authority_scope.sql',
    'apps/union-eyes/scripts/bootstrap-v2/messaging-schema-companion.ts',
    'apps/union-eyes/db/migrations-platform/0014_message_thread_triage.sql',
    'apps/union-eyes/db/migrations-platform/0025_message_thread_lifecycle_and_retention.sql',
    'apps/union-eyes/db/migrations-cache/0019_deadline_reassignment_convergence.sql',
    'apps/union-eyes/scripts/bootstrap-v2/clean-room.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-security.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-member-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-operational-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-sensitive-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-procedure-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-source-family-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-document-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-deadline-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-external-packet-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-arbitration-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-report-order.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-guarded-case-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-workflow-fixtures.ts',
    'apps/union-eyes/lib/workflow-engine.ts',
    'apps/union-eyes/lib/audit/atomic-audit.ts',
    'apps/union-eyes/lib/cases/case-authorization.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-column-security.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-session-proof.ts',
    'apps/union-eyes/scripts/bootstrap-v2/runtime-column-fixtures.ts',
    'apps/union-eyes/scripts/bootstrap-v2/module-admission-runtime-security.ts',
    'apps/union-eyes/scripts/bootstrap-v2/native-runtime-fixture.ts',
    'apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts',
    'apps/union-eyes/scripts/bootstrap-v2/system-mutation-contracts.ts',
    'apps/union-eyes/scripts/bootstrap-v2/fee-adjustment-native-proof.ts',
    'apps/union-eyes/scripts/bootstrap-v2/service-column-contracts.ts',
    'apps/union-eyes/scripts/bootstrap-v2/rewards-storage-contract.ts',
    'apps/union-eyes/scripts/bootstrap-v2/module-admission-storage-contract.ts',
    'apps/union-eyes/scripts/bootstrap-v2/external-sync-log-storage-contract.ts',
    'apps/union-eyes/lib/dashboard-reads/data-source-contract.ts',
    'apps/union-eyes/scripts/bootstrap-v2/uuid-default-bindings.ts',
    'apps/union-eyes/lib/finance/base-release-boundary.ts',
    'apps/union-eyes/services/platform-economics/transaction-fee-engine.ts',
    'apps/union-eyes/services/platform-economics/fee-adjustment-insert.ts',
    'apps/union-eyes/scripts/bootstrap-v2/installer.ts',
    'apps/union-eyes/scripts/bootstrap-v2/catalog-normalization.ts',
    'apps/union-eyes/lib/db/with-rls-context.ts',
    'apps/union-eyes/lib/db/system-transaction-scope.ts',
    'apps/union-eyes/lib/db/canonical-transaction-scope.ts',
    'apps/union-eyes/lib/evidence.ts',
    'apps/union-eyes/lib/canonical-evidence.ts',
    'apps/union-eyes/lib/evidence-settlement.ts',
    'apps/union-eyes/lib/authority/store/resources.ts',
    'apps/union-eyes/lib/documents/case-link.ts',
    'apps/union-eyes/lib/services/grievance-read-scope.ts',
    'apps/union-eyes/lib/cases/member-grievance-view.ts',
    'apps/union-eyes/app/api/grievances/[id]/route.ts',
    'apps/union-eyes/app/api/cases/route.ts',
    'apps/union-eyes/app/api/grievances/route.ts',
    'apps/union-eyes/app/api/grievances/[id]/convert/route.ts',
    'apps/union-eyes/app/api/grievances/[id]/documents/route.ts',
    'apps/union-eyes/app/api/grievances/[id]/status/route.ts',
    'apps/union-eyes/db/db.ts',
    'apps/union-eyes/db/system-db.ts',
    'apps/union-eyes/db/tenant-context-storage.ts',
    'apps/union-eyes/db/system-context-storage.ts',
    'apps/union-eyes/lib/api-auth-guard.ts',
    'apps/union-eyes/lib/api/with-api.ts',
    'apps/union-eyes/lib/organization-middleware.ts',
    'apps/union-eyes/lib/audit-logger.ts',
    'apps/union-eyes/lib/audit/canonical-audit-chain.ts',
    'apps/union-eyes/lib/db/result-rows.ts',
    'apps/union-eyes/lib/auth/canonical-context.ts',
    'apps/union-eyes/lib/auth/canonical-request-scope.ts',
    'apps/union-eyes/lib/authority/store/enforce.ts',
    'apps/union-eyes/lib/authority/store/route-adapter.ts',
    'apps/union-eyes/lib/cases/workbench-queue.ts',
    'apps/union-eyes/app/api/cases/[caseId]/route.ts',
    'apps/union-eyes/app/api/workbench/assigned/route.ts',
    'apps/union-eyes/lib/auth/canonical-membership-role.ts',
    'apps/union-eyes/lib/auth/canonical-organization-selection.ts',
    'apps/union-eyes/lib/auth/organization-authority.ts',
    'apps/union-eyes/lib/auth/platform-org-role.ts',
    'apps/union-eyes/contexts/organization-context.tsx',
    'apps/union-eyes/app/api/admin/system/cache/route.ts',
    'apps/union-eyes/app/api/admin/database/optimize/route.ts',
    'apps/union-eyes/app/api/admin/users/[userId]/route.ts',
    'apps/union-eyes/app/api/users/me/organizations/route.ts',
    'apps/union-eyes/app/api/organizations/[id]/path/route.ts',
    'apps/union-eyes/app/api/organizations/tree/route.ts',
    'apps/union-eyes/app/api/pilot/overview/route.ts',
    'apps/union-eyes/lib/database/multi-db-client.ts',
    'apps/union-eyes/lib/logger.ts',
    'apps/union-eyes/lib/encryption.ts',
    'apps/union-eyes/app/api/notifications/preferences/route.ts',
    'apps/union-eyes/app/api/organizations/route.ts',
    'apps/union-eyes/app/api/auth/login/route.ts',
    'apps/union-eyes/app/api/health/route.ts',
    'apps/union-eyes/app/api/version/route.ts',
    'apps/union-eyes/scripts/bootstrap-v2/next-network-boundary.cjs',
    'packages/db/src/auth-client.ts',
    'packages/db/src/client.ts',
  ])
    commitments[file] = hash(readFileSync(path.join(root, ...file.split('/')), 'utf8'))
  for (const file of protectedWorkflowSourcePaths(root))
    commitments[file] = hash(readFileSync(path.join(root, file), 'utf8'))
  // Bind the admitted source bytes. A later route change must fail the source
  // commitment check rather than leaving a deliberately stale qualification.
  commitments['apps/union-eyes/app/api/organizations/switch/route.ts'] = hash(
    readFileSync(path.join(root, 'apps/union-eyes/app/api/organizations/switch/route.ts'), 'utf8'),
  )
  for (const contract of SYSTEM_COLUMN_READ_CONTRACTS)
    commitments[contract.caller] = hash(
      readFileSync(path.join(root, ...contract.caller.split('/')), 'utf8'),
    )
  for (const name of readdirSync(
    path.join(root, 'apps', 'union-eyes', 'db', 'rls-storage-authority'),
  )) {
    if (!name.endsWith('.ts')) continue
    const file = `apps/union-eyes/db/rls-storage-authority/${name}`
    commitments[file] = hash(readFileSync(path.join(root, ...file.split('/')), 'utf8'))
  }
  for (const name of readdirSync(path.join(root, 'packages', 'platform-auth', 'src'), {
    recursive: true,
    encoding: 'utf8',
  })) {
    if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue
    const file = `packages/platform-auth/src/${name.replaceAll('\\', '/')}`
    commitments[file] = hash(readFileSync(path.join(root, ...file.split('/')), 'utf8'))
  }
  for (const directory of [
    'apps/union-eyes/scripts/bootstrap-v2',
    'packages/db/src/auth-storage-authority',
  ])
    for (const name of readdirSync(path.join(root, ...directory.split('/')))) {
      if (!name.endsWith('.ts') || name.endsWith('.test.ts')) continue
      const file = `${directory}/${name}`
      commitments[file] = hash(readFileSync(path.join(root, ...file.split('/')), 'utf8'))
    }
  const statements = currentModels.ddl.map((entry, index) => {
    const model = currentModels.models.find((value) => value.table === entry.owner)
    return {
      canonicalId: `DJANGO_CURRENT:${entry.owner}:${index}`,
      sql: entry.sql,
      source: model?.source ?? 'apps/union-eyes/scripts/bootstrap-v2/current_models.py',
      sourceDigest: model?.sourceDigest ?? hash(JSON.stringify(currentModels.sourceDigests)),
    }
  })
  for (const model of currentModels.models)
    for (const [index, sql] of currentModelServerDefaults(model).entries())
      statements.push({
        canonicalId: `DJANGO_CURRENT_SERVER_DEFAULT:${model.table}:${index}`,
        sql,
        source: model.source,
        sourceDigest: model.sourceDigest,
      })
  const tables: SourceTable[] = currentModels.models.map((model) => ({
    name: model.table,
    columns: model.columns.map((column) => ({
      name: column.name,
      type: column.type,
      notNull: column.notNull,
    })),
    authority: reconcileCurrentAuthority(
      model,
      storageAuthorityManifest.find((entry) => entry.table === model.table) ?? null,
    ),
    source: model.source,
    sourceDigest: model.sourceDigest,
    foreignKeys: model.columns.flatMap((column) =>
      column.foreignKey
        ? [
            {
              column: column.name,
              table: column.foreignKey.table,
              referencedColumn: column.foreignKey.column,
            },
          ]
        : [],
    ),
  }))
  const decisions: Record<string, unknown>[] = []
  for (const [table, owner] of Object.entries(PLATFORM_METADATA_MODEL_OWNERS)) {
    const model = currentModels.models.find((entry) => entry.table === table)
    if (!model || model.source !== owner)
      throw new Error(`UE_V2_PLATFORM_METADATA_SOURCE_REQUIRED:${table}`)
    decisions.push({
      relation: table,
      disposition: 'PROSPECTIVE_PRIVATE_CANONICAL_PLATFORM_METADATA',
      source: owner,
      sourceDigest: model.sourceDigest,
      dbExecutionPrincipal: FRAMEWORK_ROLES.admin,
      rationale:
        'Reuse the existing live canonical platform-administrator context for exact global Django metadata. No ordinary, legacy-system or worker access; no separate financial database merge or financial-operation qualification.',
    })
  }
  for (const [table, owner] of Object.entries(FRAMEWORK_MODEL_OWNERS)) {
    const model = currentModels.models.find((entry) => entry.table === table)
    if (!model || model.source !== owner)
      throw new Error(`UE_V2_FRAMEWORK_CURRENT_MODEL_REQUIRED:${table}`)
    decisions.push({
      relation: table,
      disposition: 'PROSPECTIVE_DEDICATED_FRAMEWORK_EXECUTION_CONTEXT',
      source: model.source,
      sourceDigest: model.sourceDigest,
      ordinaryAndLegacySystemGrants: [],
      identityScope: 'LIVE_CANONICAL_ACTOR_OWN_FRAMEWORK_IDENTITY_AND_PERMISSION_CATALOG',
      administrationScope: 'LIVE_CANONICAL_PLATFORM_ADMIN',
      workerScope: table.startsWith('django_celery_') ? 'DEDICATED_CELERY_WORKER' : 'DENIED',
      rationale:
        'Retain real current Django admin/auth/content-type/session and Celery consumers with dedicated least-privilege contexts. Stock Django flags/groups do not confer canonical identity, membership or platform administrator authority. Application invocation requires separate runtime proof.',
    })
  }
  decisions.push({
    disposition: 'EXPLICIT_CURRENT_APPLICATION_CANONICAL_CONTEXT',
    requiredConfiguration: {
      UE_CANONICAL_BOOTSTRAP_V2: '1',
      AUTH_DATABASE_URL: 'DEDICATED_AUTH_GATEWAY_LOGIN',
      AUTH_SYSTEM_DATABASE_URL: 'DEDICATED_AUTH_SYSTEM_GATEWAY_LOGIN',
    },
    source: 'apps/union-eyes/lib/db/with-rls-context.ts',
    sourceDigest: commitments['apps/union-eyes/lib/db/with-rls-context.ts'],
    rationale:
      'Current ordinary application context requires validated canonical actor/membership and live bearer authority; legacy context cannot satisfy V2 policies. Source binding is not whole-application runtime qualification.',
  })
  for (const contract of SYSTEM_COLUMN_READ_CONTRACTS)
    decisions.push({
      disposition: 'EXPLICIT_CURRENT_SERVICE_COLUMN_READ',
      table: contract.table,
      columns: [...contract.columns],
      source: contract.caller,
      sourceDigest: commitments[contract.caller],
      rationale:
        'The authenticated current system caller requires these exact lookup, write-predicate or RETURNING columns. Preserve source-authorized mutations without granting table-wide content reads; historical storage-authority packets remain unchanged.',
    })
  for (const name of ['evidence_packs', 'evidence_artifacts']) {
    const model = currentModels.models.find((entry) => entry.table === name)
    const table = tables.find((entry) => entry.name === name)
    if (!model || !table?.authority)
      throw new Error(`UE_V2_EVIDENCE_CURRENT_AUTHORITY_REQUIRED:${name}`)
    for (const caller of ['views.py', 'builder.py']) {
      const file = `apps/union-eyes/backend/services/evidence_pack/${caller}`
      commitments[file] = hash(readFileSync(path.join(root, ...file.split('/')), 'utf8'))
    }
    decisions.push({
      relation: name,
      disposition: 'PROSPECTIVE_CURRENT_EVIDENCE_CAPABILITY_AUTHORITY',
      source: model.source,
      sourceDigest: model.sourceDigest,
      authority: table.authority,
      rationale:
        'Current source pack creation/save/seal and parent-scoped artifact listing/insertion supersede incomplete legacy invocation metadata only for V2. Historical packets and legacy registries are not rewritten.',
    })
  }
  for (const name of ['users', 'oauth_providers']) {
    const table = tables.find((entry) => entry.name === name)
    if (!table?.authority) throw new Error(`UE_V2_LEGACY_SELF_METADATA_AUTHORITY_REQUIRED:${name}`)
    decisions.push({
      relation: name,
      disposition: 'PROSPECTIVE_SELF_OWNED_LEGACY_METADATA_NOT_AUTH_AUTHORITY',
      source: table.source,
      sourceDigest: table.sourceDigest,
      authority: table.authority,
      canonicalIdentityScope: 'user_management',
      rationale:
        'Preserve real current Django CRUD as self-owned metadata behind canonical live actor authority. These public records cannot authenticate an actor, grant membership or resolve provider identity. No historical registry or auth lineage is rewritten.',
    })
  }
  decisions.push({
    disposition: 'CURRENT_CANONICAL_UUID_AUDIT_AND_CONSTANT_SERVER_DEFAULTS',
    source: 'apps/union-eyes/scripts/bootstrap-v2/current_models.py',
    sourceDigest: commitments['apps/union-eyes/scripts/bootstrap-v2/current_models.py'],
    count: currentModels.models.flatMap(currentModelServerDefaults).length,
    rationale:
      'Canonical source UUID4 and auto-managed timestamp fields need server initialization for non-Django callers, including required audit columns omitted from their projections. A constant model default (literal, dict/list factory or generated core.defaults constant) is also the column default, so every writer that omits the column stores what the Django model writes: Drizzle emits DEFAULT for a declared default, and the physical-parity contract refuses a divergence. No update trigger or computed callable default is inferred.',
  })
  for (const entry of operationalSources) {
    commitments[entry.caller] = hash(
      readFileSync(path.join(root, ...entry.caller.split('/')), 'utf8'),
    )
    decisions.push({
      disposition: 'DIRECT_CURRENT_CALLER_DECLARATION',
      ...entry,
      rationale:
        'Current operational caller imports this declaration directly; a root barrel omission cannot remove its required producer.',
    })
  }
  for (const name of [
    'mobile_devices',
    'mobile_notifications',
    'mobile_sync_queue',
    'policy_rules',
    'policy_evaluations',
    'policy_exceptions',
    'retention_policies',
    'legal_holds',
    'clc_sync_log',
    'reward_wallet_ledger',
  ]) {
    const model = currentModels.models.find((entry) => entry.table === name)
    const declaration = Object.values(applicationSchema).find(
      (value): value is PgTable => is(value, PgTable) && getTableConfig(value).name === name,
    )
    if (!model || !declaration) throw new Error(`UE_V2_RECONCILED_CURRENT_MODEL_REQUIRED:${name}`)
    assertCurrentModelOwnership(
      model,
      getTableConfig(declaration).columns.map((column) => column.name),
    )
    decisions.push({
      relation: name,
      disposition: 'CURRENT_CANONICAL_MODEL_OWNERSHIP_RECONCILED',
      source: model.source,
      sourceDigest: model.sourceDigest,
      columns: model.columns,
      rationale:
        'Canonical Django owner contains the current caller declaration fields. Current Django nullability, audit fields and physical deferred FK semantics take precedence; this is prospective source reconciliation, not live-catalog reverse generation.',
    })
  }
  for (const caller of [
    'apps/union-eyes/app/api/clc/sync/route.ts',
    'apps/union-eyes/app/api/clc/dashboard/route.ts',
    'apps/union-eyes/app/api/clc/remittances/route.ts',
  ])
    commitments[caller] = hash(readFileSync(path.join(root, ...caller.split('/')), 'utf8'))
  const exclusions: V2Plan['exclusions'] = []
  const securityBlockers: V2Plan['securityBlockers'] = []
  // Registration binds every programme producer automatically; a new entry cannot
  // silently compile from a file absent from the exact-source plan commitment set.
  const { SECURITY_COMPANIONS } = await import('../../db/auth/security-companions')
  for (const companion of SECURITY_COMPANIONS) {
    if (path.isAbsolute(companion.source) || companion.source.split('/').includes('..'))
      throw new Error(`UE_SECURITY_COMPANION_SOURCE_PATH_REQUIRED:${companion.id}`)
    commitments[companion.source] = hash(readFileSync(path.join(root, companion.source), 'utf8'))
  }
  // These existing companion UNIQUE owners must precede caller composite FKs.
  // The same named descriptors remain authoritative during physical installation.
  const { CASE_SCOPE_PHYSICAL_GUARDS } = await import('../../db/auth/case-scope-physical-guards')
  const uniqueOwnerPromotions = await currentUniqueOwnerPromotions({
    contract: CASE_SCOPE_PHYSICAL_GUARDS,
    sourceDigest: commitments[CASE_SCOPE_PHYSICAL_GUARDS.source],
    selectedTables: ['claims', 'grievances'], models: currentModels.models,
    baseProgrammes: currentModels.ddl.map(entry => entry.sql),
  })
  statements.push(...uniqueOwnerPromotions)
  for (const owner of uniqueOwnerPromotions) decisions.push({
    disposition: 'CURRENT_PHYSICAL_UNIQUE_OWNER_ORDERED_BEFORE_CALLERS',
    canonicalId: owner.canonicalId, source: owner.source, sourceDigest: owner.sourceDigest,
    rationale: 'Unchanged companion named UNIQUE descriptor, constructed after current model columns and before caller indexes/FKs. Installer source projector converges on the same owner rather than adding a duplicate.',
  })
  const seven = new Set<string>(V2_EXPLICIT_OPERAND_TABLES)
  const driftDispositions = JSON.parse(
    readFileSync(
      path.join(
        root,
        'apps',
        'union-eyes',
        'db',
        'schema-authority',
        'runtime-drift-dispositions.json',
      ),
      'utf8',
    ),
  ) as {
    dispositions: { schema: string; table: string; column: string; requiredNow: boolean }[]
  }
  const rejectedColumns = new Set(
    driftDispositions.dispositions
      .filter((entry) => !entry.requiredNow)
      .map((entry) => `${entry.schema}.${entry.table}.${entry.column}`),
  )
  const canonicalDdl = [...currentModels.ddl.map(entry => entry.sql), ...uniqueOwnerPromotions.map(entry => entry.sql)]
  const canonicalIndexes = [...await sourceIndexSemantics(canonicalDdl), ...await currentUniqueConstraintIndexes(canonicalDdl)]
  const uniqueCallerClosure = collectCurrentUniqueCallerClosure(root)
  for (const caller of uniqueCallerClosure.sources) commitments[caller.source] = caller.digest
  decisions.push({ disposition: 'CURRENT_UNIQUE_CALLER_SOURCE_CLOSURE',
    version: uniqueCallerClosure.version, roots: uniqueCallerClosure.roots,
    sources: uniqueCallerClosure.sources.map(({source,digest}) => ({source,digest})),
  })
  const exported = Object.entries(applicationSchema).filter((entry): entry is [string, PgTable] =>
    is(entry[1], PgTable),
  )
  const requiredTables = new Set(currentModels.models.map((model) => model.table))
  for (const { table, source } of externalReadStorageDeclarations)
    if (source === 'apps/union-eyes/db/schema/representation-authority-schema.ts')
      requiredTables.add(getTableConfig(table).name)
  for (const [, table] of exported) {
    const config = getTableConfig(table)
    const authority = storageAuthorityManifest.find((entry) => entry.table === config.name)
    if (
      authority &&
      !['LATENT_UNREACHABLE', 'SEPARATE_DATABASE_BOUNDARY', 'CONTAINED_NO_AUTHORITY'].includes(
        authority.classification,
      )
    )
      requiredTables.add(config.name)
  }
  let expanded = true
  while (expanded) {
    expanded = false
    for (const [, table] of exported) {
      const config = getTableConfig(table)
      if (!requiredTables.has(config.name)) continue
      for (const foreignKey of config.foreignKeys) {
        const parent = getTableConfig(foreignKey.reference().foreignTable)
        if ((parent.schema ?? 'public') === 'public' && !requiredTables.has(parent.name)) {
          requiredTables.add(parent.name)
          expanded = true
        }
      }
    }
  }
  const seen = new Map<string, string>()
  const enums = currentModelEnumTypes(
    currentModels.models,
    Object.fromEntries(
      Object.values(enumExports).map((value) => {
        const declared = value as { enumName: string; enumValues: string[] }
        return [declared.enumName, declared.enumValues]
      }),
    ),
  )
  const declarationSnapshots = new Map<string, DrizzleSnapshotJson>()
  const modelCheckDeclarations: Parameters<typeof assertCurrentModelConstraintDeclarations>[0][number][] = []
  for (const [symbol, table] of exported) {
    const config = getTableConfig(table)
    const existing = tables.find((entry) => entry.name === config.name)
    const authority = storageAuthorityManifest.find((entry) => entry.table === config.name)
    if (!existing || (!seven.has(config.name) && !isCurrentOperationalAuthority(authority) && !workflowDeclarationNames.has(config.name))) continue
    const model = currentModels.models.find((entry) => entry.table === existing.name)
    if (!model) throw new Error(`UE_V2_CURRENT_CONSTRAINT_OWNER_REQUIRED:${existing.name}`)
    const snapshot = generateDrizzleJson({ ...enumExports, [symbol]: table })
    const key = `${config.schema ?? 'public'}.${config.name}`
    if (!snapshot.tables[key]) throw new Error(`UE_V2_DECLARATION_SNAPSHOT_MISSING:${key}`)
    declarationSnapshots.set(symbol, snapshot)
    modelCheckDeclarations.push({ symbol, model, checks: snapshot.tables[key].checkConstraints, uniqueConstraints: snapshot.tables[key].uniqueConstraints })
  }
  assertCurrentModelConstraintDeclarations(modelCheckDeclarations)
  for (const [symbol, table] of exported.sort(([a], [b]) => a.localeCompare(b))) {
    const config = getTableConfig(table)
    const key = `${config.schema ?? 'public'}.${config.name}`
    const existing = tables.find((entry) => entry.name === config.name)
    const authority = storageAuthorityManifest.find((entry) => entry.table === config.name)
    const activeCurrentTable = isCurrentOperationalAuthority(authority) || workflowDeclarationNames.has(config.name)
    if (existing && !seven.has(config.name) && !activeCurrentTable) continue
    const snapshot = declarationSnapshots.get(symbol) ?? generateDrizzleJson({ ...enumExports, [symbol]: table })
    const definition = snapshot.tables[key]
    if (!definition) throw new Error(`UE_V2_DECLARATION_SNAPSHOT_MISSING:${key}`)
    snapshot.enums = {}
    for (const column of config.columns) {
      const enumColumn = is(column, PgArray) ? column.baseColumn : column
      if (
        enumColumn.columnType !== 'PgEnumColumn' ||
        !enumColumn.enumValues?.length ||
        !definition.columns[column.name]
      )
        continue
      const sourceType = enumColumn.getSQLType().replaceAll('"', '').split('.').at(-1)!
      const enumName = `ue_v2_${sourceType.slice(0, 38)}_${hash(JSON.stringify(enumColumn.enumValues)).slice(0, 12)}`
      snapshot.enums[`public.${enumName}`] = {
        name: enumName,
        schema: 'public',
        values: [...enumColumn.enumValues],
      }
      definition.columns[column.name].type = enumName + (is(column, PgArray) ? '[]' : '')
      definition.columns[column.name].typeSchema = 'public'
    }
    for (const column of Object.keys(definition.columns))
      if (
        rejectedColumns.has(`${key}.${column}`) &&
        !existing?.columns.some((entry) => entry.name === column)
      )
        delete definition.columns[column]
    for (const [name, index] of Object.entries(definition.indexes))
      if (
        index.columns.some(
          (column) => !column.isExpression && !definition.columns[column.expression],
        )
      )
        delete definition.indexes[name]
    // Render with the same producer used below: full PostgreSQL AST semantics,
    // including expressions, predicates, INCLUDE, opclass, ordering and collation.
    const callerIndexes = Object.keys(definition.indexes).length
      ? await sourceIndexSemantics(await generateMigration(generateDrizzleJson({}), snapshot))
      : []
    for (const [name, index] of Object.entries(definition.indexes)) {
      const caller = callerIndexes.find(entry => entry.name === index.name && entry.table === key)
      if (!caller) throw new Error(`UE_V2_CALLER_INDEX_SOURCE_REQUIRED:${key}:${index.name}`)
      const assessment = classifySupplementalIndex(canonicalIndexes, caller)
      delete definition.indexes[name]
      if (assessment.disposition !== 'RETAIN_SUPPLEMENTAL') {
        decisions.push({ relation: config.name,
          disposition: 'CURRENT_DJANGO_INDEX_STRUCTURAL_PRECEDENCE', index: index.name,
          retainedIndex: assessment.retained!.identity,
          retainedConstraint: assessment.retained!.constraintOwned ? assessment.retained!.identity : null,
          sourceStatement: assessment.retained!.statement,
          completeSemantics: caller.semantics,
          rationale: 'Prospective redundant supplemental index, or exact same physical identity. Earlier immediate source-owned UNIQUE arbiters and nonunique owners remain; no live index is dropped.',
        })
        continue
      }
      const canonicalName = `ue_v2_${config.name.slice(0, 20)}_${index.name.slice(0, 15)}_${hash(`${config.name}:${JSON.stringify(index)}`).slice(0, 12)}`
      definition.indexes[canonicalName] = { ...index, name: canonicalName }
    }
    for (const [name, fk] of Object.entries(definition.foreignKeys))
      if (
        fk.columnsFrom.some((column) => !definition.columns[column]) ||
        (fk.columnsFrom.length === 1 && existing?.foreignKeys.some((current) => !current.constraintColumns && fk.columnsFrom.includes(current.column)))
      )
        delete definition.foreignKeys[name]
    const types = new Set(
      Object.values(definition.columns).map((column) =>
        column.type.replaceAll('"', '').replace(/\[\]$/, '').split('.').at(-1),
      ),
    )
    snapshot.enums = Object.fromEntries(
      Object.entries(snapshot.enums).filter(([, value]) => types.has(value.name)),
    )
    if (existing) {
      const model = currentModels.models.find(entry => entry.table === existing.name)
      if (!model) throw new Error(`UE_V2_CURRENT_UNIQUE_OWNER_REQUIRED:${existing.name}`)
      for (const [name, declaration] of Object.entries(definition.uniqueConstraints)) {
        const assessment = await implicitCurrentUniqueBaseline(model, declaration, canonicalIndexes, uniqueCallerClosure)
        if (assessment.disposition !== 'OMIT_REDUNDANT_IMPLICIT_UNIQUE') continue
        delete definition.uniqueConstraints[name]
        decisions.push({ relation: config.name, disposition: assessment.disposition,
          omittedConstraint: declaration.name, retainedConstraint: assessment.owner,
          source: model.source, sourceDigest: model.sourceDigest, rationale: assessment.reason,
          nonConsumerReferences: assessment.nonConsumerReferences })
      }
    }
    const shape = JSON.stringify(definition)
    if (seen.has(key)) {
      if (seen.get(key) !== shape) throw new Error(`UE_V2_DUPLICATE_LIVE_DECLARATION:${key}`)
      continue
    }
    seen.set(key, shape)
    if ((config.schema ?? 'public') !== 'public') {
      exclusions.push({
        table: key,
        reason:
          'App-local duplicate auth declaration is superseded by packages/db/src/schema/auth.ts in its actual user_management namespace; never merged into public.',
      })
      continue
    }
    const sourceFile = files.find((file) => {
      const source = sourceText.get(file)!
      const name = config.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const declaration = new RegExp(
        `export\\s+const\\s+(\\w+)\\s*=\\s*(?:pgTable|\\w+\\.table)\\s*\\(\\s*["']${name}["']`,
        'g',
      )
      const producers = [...source.matchAll(declaration)].map((match) => match[1])
      if (!producers.length) return false
      const exports: Record<string, unknown> = loadSchema(file)
      return producers.some((producer) => exports[producer] === table)
    })
    if (!sourceFile) throw new Error(`UE_V2_DECLARATION_SOURCE_REQUIRED:${symbol}`)
    const source = path.relative(root, sourceFile).replaceAll('\\', '/')
    if (
      !existing &&
      (!requiredTables.has(config.name) ||
        !authority ||
        authority.classification === 'SEPARATE_DATABASE_BOUNDARY')
    ) {
      exclusions.push({
        table: key,
        reason:
          authority?.reason ??
          'No canonical ownership/security authority; excluded from executable candidate and reported as incomplete scope.',
      })
      if (!authority)
        securityBlockers.push({
          table: key,
          reason:
            'Current exported declaration has no storage authority; no access or canonical producer inferred.',
        })
      continue
    }
    for (const [name, value] of Object.entries(snapshot.enums)) {
      const sql = `CREATE TYPE ${quote(value.schema || 'public')}.${quote(value.name)} AS ENUM (${value.values.map((label) => `'${label.replaceAll("'", "''")}'`).join(', ')});`
      if (enums.has(name) && enums.get(name) !== sql)
        throw new Error(`UE_V2_CURRENT_ENUM_CONFLICT:${name}`)
      enums.set(name, sql)
    }
    const previous = generateDrizzleJson({})
    if (existing) {
      const canonicalModel = currentModels.models.find((model) => model.table === existing.name)
      if (!canonicalModel)
        throw new Error(`UE_V2_CURRENT_CONSTRAINT_OWNER_REQUIRED:${existing.name}`)
      const baseline = structuredClone(snapshot)
      retainCurrentModelBaseline(baseline.tables[key].columns, existing.columns)
      baseline.tables[key].indexes = {}
      baseline.tables[key].foreignKeys = {}
      baseline.tables[key].uniqueConstraints = retainCurrentModelUniqueConstraints(baseline.tables[key].uniqueConstraints, canonicalModel)
      baseline.tables[key].checkConstraints = retainCurrentModelChecks(
        baseline.tables[key].checkConstraints,
        canonicalModel,
      )
      previous.tables[key] = baseline.tables[key]
      previous.enums = snapshot.enums
      decisions.push({
        relation: config.name,
        disposition: 'PROSPECTIVE_CANONICAL',
        source,
        sourceDigest: commitments[source],
        rationale:
          'Current Django identity/FK fields retain precedence; approved current operational fields have source-bound prospective producers. Explicit rejected/stale/security-sensitive field dispositions remain excluded. This is not historical replay or physical-drift reverse generation.',
        addedColumns: Object.keys(definition.columns).filter(
          (name) => !existing.columns.some((entry) => entry.name === name),
        ),
        materializedCallerDefaults: Object.values(definition.columns)
          .filter(
            (column) =>
              column.default !== undefined &&
              existing.columns.some((current) => current.name === column.name),
          )
          .map((column) => ({ column: column.name, default: column.default })),
        preservedCanonicalChecks: Object.keys(baseline.tables[key].checkConstraints),
        defaultRationale:
          'Django client-only defaults are not PostgreSQL server defaults. Current Drizzle callers emit DEFAULT for omitted values; their authenticated declaration defaults require explicit prospective server-default producers, rather than being presumed present in model DDL.',
      })
      for (const column of config.columns)
        if (
          definition.columns[column.name] &&
          !existing.columns.some((entry) => entry.name === column.name)
        )
          existing.columns.push({
            name: column.name,
            type: definition.columns[column.name].type,
            notNull: column.notNull,
          })
      existing.foreignKeys.push(
        ...Object.values(definition.foreignKeys).flatMap((foreignKey) =>
          sourceForeignKeyColumns(foreignKey.columnsFrom, foreignKey.columnsTo,
            foreignKey.schemaTo && foreignKey.schemaTo !== 'public'
              ? `${foreignKey.schemaTo}.${foreignKey.tableTo}` : foreignKey.tableTo),
        ),
      )
    }
    const ddl = await generateMigration(previous, snapshot)
    for (const [index, sql] of ddl.entries()) {
      assertNoProtectedConstraintDrop(sql)
      if (/^CREATE TYPE/.test(sql)) continue
      statements.push({
        canonicalId: `CURRENT_DECLARATION:${key}:${index}`,
        sql,
        source,
        sourceDigest: commitments[source],
      })
    }
    if (!existing)
      tables.push({
        name: config.name,
        columns: config.columns.map((column) => ({
          name: column.name,
          type: definition.columns[column.name]?.type ?? column.getSQLType(),
          notNull: column.notNull,
        })),
        authority: authority ?? null,
        source,
        sourceDigest: commitments[source],
        foreignKeys: Object.values(definition.foreignKeys).flatMap((foreignKey) =>
          sourceForeignKeyColumns(foreignKey.columnsFrom, foreignKey.columnsTo,
            foreignKey.schemaTo && foreignKey.schemaTo !== 'public'
              ? `${foreignKey.schemaTo}.${foreignKey.tableTo}` : foreignKey.tableTo),
        ),
      })
  }
  const auth = await buildCurrentPlatformAuthSource()
  commitments[auth.source] = auth.sourceDigest
  statements.push(...auth.statements)
  tables.push(...auth.tables)
  const identity = await buildCurrentPlatformIdentitySource()
  commitments[identity.source] = identity.sourceDigest
  statements.push(...identity.statements)
  tables.push(identity.table)
  decisions.push(identity.decision)
  const externalRead = await buildCurrentExternalReadSource()
  commitments[externalRead.source] = externalRead.sourceDigest
  statements.push(...externalRead.statements)
  tables.push(...externalRead.tables)
  const enumStatements = [...enums]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, sql]) => ({
      canonicalId: `CURRENT_ENUM:${name}`,
      sql,
      source: 'current-application-schema',
      sourceDigest: hash(JSON.stringify(commitments)),
    }))
  const membership = tables.find((table) => table.name === 'organization_members')
  if (membership?.columns.find((column) => column.name === 'organization_id')?.type !== 'uuid')
    throw new Error('UE_V2_MEMBERSHIP_UUID_REQUIRED')
  const membershipModel = currentModels.models.find(
    (model) => model.table === 'organization_members',
  )
  if (
    !membershipModel?.constraints.some((constraint) =>
      JSON.stringify(constraint).includes('"unique_org_membership"'),
    )
  )
    throw new Error('UE_V2_CANONICAL_MEMBERSHIP_UNIQUENESS_REQUIRED')
  decisions.push({
    relation: 'organization_members',
    canonicalDecision: 'UNIQUE (organization_id, user_id)',
    source: membership.source,
    sourceDigest: membership.sourceDigest,
    rationale:
      'Accepted product invariant is owned and emitted by the current Django model, not a historical supplement.',
  })
  const profile = currentModels.models.find((model) => model.table === 'profiles')
  if (!profile?.columns.some((column) => column.name === 'user_id' && column.unique))
    throw new Error('UE_V2_CURRENT_PROFILE_PARENT_KEY_REQUIRED')
  decisions.push({
    relation: 'profiles',
    canonicalDecision: 'UNIQUE (user_id)',
    source: profile.source,
    sourceDigest: profile.sourceDigest,
    rationale:
      'Current profile read projection declares one profile per authenticated user; current application FKs require that natural key. The canonical Django owner now enforces it prospectively. Legacy duplicates require separate reconciliation.',
  })
  const documentsOrganization = tables
    .find((table) => table.name === 'member_documents')
    ?.columns.find((column) => column.name === 'organization_id')
  if (documentsOrganization?.type !== 'uuid' || documentsOrganization.notNull)
    throw new Error('UE_V2_MEMBER_DOCUMENT_ORGANIZATION_UUID_REQUIRED')
  for (const name of ['claims', 'grievances', 'security_events']) {
    const column = tables
      .find((table) => table.name === name)
      ?.columns.find((entry) => entry.name === 'organization_id')
    // Current Django source requires the owner (tranche 10, d42d05ba5, 2026-11-02); a nullable column here means the
    // plan was built from stale models.
    if (column?.type !== 'uuid' || !column.notNull)
      throw new Error(`UE_V2_CURRENT_NULLABILITY_REQUIRED:${name}`)
    decisions.push({
      relation: name,
      canonicalDecision: 'UUID NOT NULL',
      sourceDefinition: column,
      applicationUsage: storageAuthorityManifest.find((entry) => entry.table === name)
        ?.supportingCapability,
      rlsImplication:
        'Every row has an owning organization; there is no ownerless row for any role to read. System access only from explicit manifest grants.',
      tenantIsolationImplication:
        'A write without an organization is refused by the column itself; tenant writes must include their own org.',
      rationale:
        'Current Django source wins: tranche 10 (d42d05ba5) made organization_id required, matching the Drizzle declarations. A fresh V2 database has no legacy ownerless rows to preserve.',
    })
  }
  // Resolve current declaration authority after retaining the historical schema
  // closure. Containment removes access, never the tables or their stored data.
  for (const table of tables)
    table.authority = reconcileCurrentDeclarationAuthority(table, table.authority)
  for (const [name, source] of Object.entries(EXTERNAL_READ_DECLARATION_OWNERS)) {
    const matches = tables.filter(table => table.name === name)
    if (matches.length !== 1 || matches[0].source !== source)
      throw new Error(`UE_V2_EXTERNAL_READ_STORAGE_SOURCE_REQUIRED:${name}`)
    matches[0].authority = externalReadStorageAuthority(name, source)
    decisions.push({ relation: name, disposition: 'PROSPECTIVE_PRIVATE_EXTERNAL_READ_STORAGE', source,
      sourceDigest: matches[0].sourceDigest, rationale: matches[0].authority.reason })
  }

  assertOperationalSchemaFamily(applicationSchema,tables)
  assertWorkflowFamilyForeignKeys(tables)
  assertDrizzleFamilyForeignKeys('tenant-exit', [tenantExitRequests,tenantExitArtifacts], tables)
  assertDrizzleFamilyForeignKeys('member-lifecycle', MEMBER_LIFECYCLE_TABLE_DECLARATIONS, tables)
  assertDrizzleFamilyForeignKeys('governed-matter', GOVERNED_MATTER_TABLE_DECLARATIONS, tables)

  const coherentIndexes = await omitRedundantCurrentNonuniqueStatements(statements)
  for (const omission of coherentIndexes.omitted) decisions.push({
    disposition: 'CURRENT_NONUNIQUE_SOURCE_INDEX_ALIAS',
    omittedProducer: omission.omitted.canonicalId,
    retainedProducer: omission.retained.canonicalId,
    completeSemantics: omission.semantics,
    rationale: 'Fresh source construction only: the earlier equivalent nonunique producer remains. No named constraint, unique arbiter or live index is removed.',
  })

  return {
    contractVersion: '2.0',
    lineage: 'PROSPECTIVE_UE_BOOTSTRAP_V2',
    scope: 'UE_OPERATIONAL',
    currentModels,
    statements: [
      ...(tables.some((table) =>
        table.columns.some((column) => /^vector(?:\(|$)/.test(column.type)),
      )
        ? [
            {
              canonicalId: 'CURRENT_EXTENSION:vector',
              sql: "CREATE EXTENSION vector WITH VERSION '0.8.1';",
              source: 'current-operational-vector-column-declarations',
              sourceDigest: hash(JSON.stringify(commitments)),
            },
          ]
        : []),
      ...enumStatements,
      ...coherentIndexes.statements,
    ],
    tables,
    decisions,
    exclusions,
    securityBlockers,
    sourceCommitments: {
      ...currentModels.sourceDigests,
      ...commitments,
      ...currentBackendSourceDigests(),
    },
    authExecution: {
      compilerSource: 'packages/db/src/auth-storage-authority/bootstrap-sql.ts',
      roles: Object.values(AUTH_EXECUTION_ROLES),
    },
    installerExecution: {
      prerequisiteSource: 'apps/union-eyes/scripts/bootstrap-v2/minimum-installer.ts',
      functionOwnerRoles: [...INSTALLER_FUNCTION_OWNER_ROLES],
    },
    frameworkExecution: {
      compilerSource: 'apps/union-eyes/scripts/bootstrap-v2/framework-sql.ts',
      roles: Object.values(FRAMEWORK_ROLES),
      tables: Object.keys(FRAMEWORK_MODEL_OWNERS),
      platformMetadataTables: Object.keys(PLATFORM_METADATA_MODEL_OWNERS),
    },
  }
}
