import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { insertWriteOwnedFeeAdjustment } from '../../services/platform-economics/fee-adjustment-insert'
import {
  feeAdjustmentFixture,
  qualifyFeeAdjustmentWriteOwnedResult,
} from './fee-adjustment-native-proof'
import { hash, quote, type V2Plan } from './source'
import { compileSecurity, OWNERSHIP_PROTECTED_CLASSES, type SecurityRule } from './security'
import { ENFORCEMENT_GEOMETRY_OVERRIDES } from '../rls-enforcement/enforcement-geometry-overrides'
import {
  ZERO_SYSTEM_MUTATION_TABLES,
  type SystemMutationContract,
} from './system-mutation-contracts'
import { PgDialect } from 'drizzle-orm/pg-core'
import { authenticatedOrgBindingSql } from '../../../../packages/platform-auth/src/org-binding'
import { prepareRuntimeColumnActors, type RuntimeSessionFactory } from './runtime-column-fixtures'
import {
  COLUMN_ACTOR_CLASSES,
  createRuntimeColumnQualification,
  type ColumnTableReport,
} from './runtime-column-security'
import { createModuleAdmissionRuntimeQualification } from './module-admission-runtime-security'
import { orderRuntimeReports } from './runtime-report-order'
import { RUNTIME_COLUMN_PRIVILEGE_CONTRACTS } from './service-column-contracts'
import {
  GUARDED_CASE_RUNTIME_TABLES,
  qualifyGuardedCaseRuntimeSecurity,
  guardedCaseFixtureDependency,
  guardedCaseReportComplete,
  assertGuardedCaseSeedRows,
  type GuardedCaseRuntimeResult,
  openGuardedSessionHarness,
} from './runtime-guarded-case-fixtures'
import {
  isWorkflowRuntimeTable,
  prepareWorkflowRuntimeSecurity,
  workflowReportComplete,
  type WorkflowRuntimeQualification,
  WORKFLOW_RUNTIME_TABLES,
  type WorkflowRuntimeInput,
} from './runtime-workflow-fixtures'
import { SOURCE_FAMILY_RUNTIME_TABLES, isSourceFamilyRuntimeTable, isSourceFamilySystemTable,
  sourceFamilyRuntimeReportComplete, sourceFamilySystemReportComplete, prepareSourceFamilyRuntimeFixtures,
  type SourceFamilyRuntimeQualification } from './runtime-source-family-fixtures'
import {
  assertRestrictedRuntimeTransaction,
  assertRuntimeQualificationActive,
  completeRuntimeColumnReport,
  runtimeFieldHistory,
} from './runtime-session-proof'

const organizationIds = [
  '11111111-1111-4111-8111-111111111111',
  '22222222-2222-4222-8222-222222222222',
]
const userIds = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb']
interface Column {
  table: string
  name: string
  type: string
  notnull: boolean
  identity: string
  generated: string
  default: string | null
  labels: string[] | null
}
interface ForeignKey {
  constraint: string
  table: string
  column: string
  parent: string
  referenced: string
}
type Row = Record<string, unknown>

/** Physical constraints are grouped before choosing a parent, never populated one column at a time. */
function physicalForeignKeyGroups(keys: readonly ForeignKey[]): ForeignKey[][] {
  const groups = new Map<string, ForeignKey[]>()
  for (const key of keys) {
    const identity = JSON.stringify([key.table,key.constraint,key.parent])
    groups.set(identity,[...(groups.get(identity) ?? []),key])
  }
  return [...groups.values()]
}
function optionalForeignKeyAbsent(group: readonly ForeignKey[], row: Row, columns: readonly Column[], predicate: string | null | undefined): boolean {
  return group.some(key => {
    const column = columns.find(column => column.table === key.table && column.name === key.column)
    assert(column,`UE_V2_PHYSICAL_FOREIGN_KEY_COLUMN_REQUIRED:${key.table}:${key.column}`)
    return !column.notnull && (row[key.column] === null || (!(key.column in row) && !predicate?.includes(quote(key.column))))
  })
}

const relation = (name: string) =>
  name.includes('.') ? name.split('.').map(quote).join('.') : `public.${quote(name)}`
const failureText = (error: unknown) => (error instanceof Error ? error.message : String(error))
const code = (error: unknown) => (error instanceof pg.DatabaseError ? error.code : undefined)
/** Summary qualification follows the actual source-specific proof family. */
export function runtimeActorClassReportComplete(
  rule: Pick<SecurityRule, 'table' | 'runtimePrivileges'>,
  report: ColumnTableReport | undefined,
) {
  if (!report || report.table !== rule.table || report.status !== 'PASS') return false
  if (GUARDED_CASE_RUNTIME_TABLES.some((table) => table === rule.table))
    return guardedCaseReportComplete(report)
  if (isWorkflowRuntimeTable(rule.table)) return workflowReportComplete(report)
  if (isSourceFamilyRuntimeTable(rule.table)) return sourceFamilyRuntimeReportComplete(report)
  if (RUNTIME_COLUMN_PRIVILEGE_CONTRACTS[rule.table])
    return completeRuntimeColumnReport(
      report,
      rule.table === 'recognition_awards',
      !rule.table.startsWith('recognition_'),
    )
  return COLUMN_ACTOR_CLASSES.every((actorClass) =>
    report.cases.includes(
      `${actorClass}:${rule.runtimePrivileges.some((privilege) => ['INSERT', 'UPDATE', 'DELETE'].includes(privilege)) ? 'FIXTURE_MUTATIONS_ROLLED_BACK' : 'READONLY_OR_DENIED_FIXTURE_RETAINED'}`,
    ),
  )
}

export const syntheticParameter = (type: string, value: unknown): unknown =>
  value !== null && (type === 'json' || type === 'jsonb') ? JSON.stringify(value) : value

function value(column: Column, party: number, organizationId: string, userId: string): unknown {
  const geometry = ENFORCEMENT_GEOMETRY_OVERRIDES.find((entry) => entry.table === column.table)
  if (geometry?.kind === 'EXPLICIT_DIRECT_COLUMN_OVERRIDE' && geometry.orgColumn === column.name)
    return organizationId
  if (column.table === 'voting_sessions') {
    if (column.name === 'meeting_type' || column.name === 'type') return 'convention'
  }
  if (column.table === 'organizations' && column.name === 'id') return organizationId
  if (['organization_id', 'org_id', 'source_organization_id'].includes(column.name))
    return organizationId
  if (['user_id', 'claimed_by_user_id'].includes(column.name) && !column.type.endsWith('[]'))
    return userId
  if (column.labels?.length) return column.labels[0]
  if (column.type.endsWith('[]')) return []
  if (column.type === 'uuid') {
    const digest = hash(`${column.table}:${column.name}:${party}`)
    return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-4${digest.slice(13, 16)}-8${digest.slice(17, 20)}-${digest.slice(20, 32)}`
  }
  if (column.type === 'boolean') return false
  const numeric = column.type.match(/^numeric\((\d+),\s*(\d+)\)$/)
  if (numeric) {
    const precision = Number(numeric[1])
    const scale = Number(numeric[2])
    return ((party % (10 ** Math.min(precision, 6) - 1)) + 1) / 10 ** scale
  }
  if (/^(smallint|integer|bigint|numeric|real|double precision)/.test(column.type)) return party + 1
  if (column.type === 'jsonb' || column.type === 'json') return {}
  if (column.type === 'bytea') return Buffer.from(`synthetic-${party}`)
  if (column.type.startsWith('timestamp')) {
    const day = party + (column.name === 'ends_at' ? 2 : 1)
    return new Date(Date.UTC(2026, 0, day)).toISOString()
  }
  if (column.type === 'date')
    return new Date(Date.UTC(2026, 0, party + 1)).toISOString().slice(0, 10)
  if (column.type.startsWith('time')) return '00:00:00'
  if (column.type === 'interval') return '1 second'
  if (column.type === 'inet' || column.type === 'cidr')
    return `192.0.${Math.floor(party / 254) % 256}.${(party % 254) + 1}`
  if (column.type === 'tsvector') return ''
  const vectorSize = column.type.match(/^(?:vector|halfvec)\((\d+)\)$/)?.[1]
  if (vectorSize)
    return `[${Array(Number(vectorSize))
      .fill(party + 1)
      .join(',')}]`
  if (column.name === 'timezone') return 'UTC'
  if (/email/.test(column.name)) return `ue-v2-${party}@example.invalid`
  const limit = Number(column.type.match(/\((\d+)\)/)?.[1] ?? 100)
  return `${party}-${hash(`${column.table}:${column.name}`).slice(0, 12)}`.slice(0, limit)
}

/**
 * User attribution columns that a table's physical guard makes immutable once written
 * (db/auth/case-primary-domain-guards.ts CASE_IDENTITY_IMMUTABLE, db/auth/messaging-physical-guards.ts
 * message_reads_guard). Re-pointing them to another same-organization user must be refused.
 */
const IDENTITY_IMMUTABLE_ATTRIBUTION: Readonly<Record<string, { columns: readonly string[]; refusal: RegExp; sqlState?: string }>> = {
  grievances: {
    columns: ['created_by', 'grievant_id', 'represented_member_user_id'],
    refusal: /^CASE_IDENTITY_IMMUTABLE$/,
  },
  message_thread_reads: {
    columns: ['user_id', 'thread_id', 'organization_id'],
    refusal: /^message_thread_reads: identity of a read marker is immutable$/,
  },
  claim_deadlines: {
    columns: ['claim_id', 'organization_id'],
    refusal: /^CASE_DEADLINE_PARENT_IMMUTABLE$/,
    sqlState: '23514',
  },
  procedural_rule_sets: {
    columns: ['organization_id'],
    refusal: /^procedural_rule_sets: identity and authorship cannot change$/,
    sqlState: '23514',
  },
  procedural_holiday_calendars: {
    columns: ['organization_id'],
    refusal: /^procedural_holiday_calendars: identity and authorship cannot change$/,
    sqlState: '23514',
  },
}

/** This is one existing-parent mutation oracle, never a general SQLSTATE admission rule. */
export function sourceImmutableParentRefused(table: string, column: string, error: unknown): boolean {
  const source = IDENTITY_IMMUTABLE_ATTRIBUTION[table]
  return Boolean(source?.columns.includes(column) && source.refusal.test(failureText(error)) &&
    (source.sqlState === undefined || code(error) === source.sqlState))
}

/** Exact BEFORE INSERT parent/source proofs may refuse before the tenant policy. */
export function sourceForeignParentInsertRefused(table: string, constraint: string, error: unknown): boolean {
  if (table !== 'ue_ingestion_batch_manifests' || code(error) !== '23503') return false
  return (constraint === 'ue_ingestion_batch_manifests_predecessor_fk' && failureText(error) === 'UE_INGESTION_PREDECESSOR_MISMATCH') ||
    (constraint === 'ue_ingestion_batch_manifests_source_fk' && failureText(error) === 'UE_INGESTION_SOURCE_MANIFEST_MISMATCH')
}

/**
 * A cross-tenant write is refused either by RLS (42501) or, first, by the table's own BEFORE
 * physical guard. message_reads_guard refuses with restrict_violation (23001) when a marker does not
 * belong to a conversation of its tenant; that is the same denial, raised earlier.
 */
const RESTRICT_VIOLATION_GUARDED_TABLES: ReadonlySet<string> = new Set(['message_thread_reads'])
function refusedByPolicyOrGuard(table: string, error: unknown): boolean {
  const sqlState = (error as { code?: unknown })?.code
  return sqlState === '42501' || (RESTRICT_VIOLATION_GUARDED_TABLES.has(table) && sqlState === '23001')
}

export async function* iterateRuntimeSecurityReports(
  seedClient: pg.Client,
  runtimeClient: pg.Client,
  systemClient: pg.Client,
  plan: V2Plan,
  rules: SecurityRule[],
  frameworkProof?: {
    result: 'PASS' | 'FAIL'
    tableReports: { table: string; status: 'PASS' | 'FAIL'; cases: string[] }[]
  },
  systemContracts?: SystemMutationContract[],
  systemWriter?: PostgresJsDatabase,
  runtimeSessions?: RuntimeSessionFactory,
  control?: { signal?: AbortSignal },
) {
  const disposableDatabase = seedClient.database
  assert.ok(
    typeof disposableDatabase === 'string' && disposableDatabase.length > 0,
    'UE_V2_OWNED_DATABASE_NAME_REQUIRED',
  )
  assert.match(disposableDatabase, /^ue_[a-zA-Z0-9_]+$/)
  const actorOrganizations = [...organizationIds]
  const actorUsers = [...userIds]
  if (plan.authExecution) assert(runtimeSessions, 'UE_V2_PRODUCTION_SESSION_FACTORY_REQUIRED')
  const sameOrgParent = 'ue-v2-runtime-same-org-parent'
  if (plan.authExecution) {
    for (const party of [0, 1]) {
      await seedClient.query('INSERT INTO user_management.users(user_id,email) VALUES ($1,$2)', [
        userIds[party],
        `ue-v2-runtime-${party}@example.invalid`,
      ])
      await seedClient.query(
        'INSERT INTO user_management.organization_users(user_id,organization_id,role,is_active) VALUES ($1,$2,$3,true)',
        [userIds[party], organizationIds[party], party === 0 ? 'member' : 'admin'],
      )
    }
    await seedClient.query('INSERT INTO user_management.users(user_id,email) VALUES ($1,$2)', [
      sameOrgParent,
      'ue-v2-runtime-same-org-parent@example.invalid',
    ])
    await seedClient.query(
      "INSERT INTO user_management.organization_users(user_id,organization_id,role,is_active) VALUES ($1,$2,'member',true)",
      [sameOrgParent, organizationIds[0]],
    )
  }
  const columns = (
    await seedClient.query<Column>(`
    SELECT CASE WHEN n.nspname='public' THEN c.relname ELSE n.nspname||'.'||c.relname END AS table,a.attname AS name,format_type(a.atttypid,a.atttypmod) AS type,
      a.attnotnull AS notnull,a.attidentity AS identity,a.attgenerated AS generated,
      pg_get_expr(d.adbin,d.adrelid) AS default,
      (SELECT array_agg(e.enumlabel::text ORDER BY e.enumsortorder) FROM pg_enum e WHERE e.enumtypid=a.atttypid) AS labels
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
    WHERE n.nspname IN ('public','user_management') AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY c.relname,a.attnum
  `)
  ).rows
  const foreignKeys = (
    await seedClient.query<ForeignKey>(`
    SELECT fk.conname AS "constraint",CASE WHEN cn.nspname='public' THEN child.relname ELSE cn.nspname||'.'||child.relname END AS table,ca.attname AS column,
      CASE WHEN pn.nspname='public' THEN parent.relname ELSE pn.nspname||'.'||parent.relname END AS parent,pa.attname AS referenced
    FROM pg_constraint fk JOIN pg_class child ON child.oid=fk.conrelid JOIN pg_class parent ON parent.oid=fk.confrelid
    JOIN pg_namespace cn ON cn.oid=child.relnamespace JOIN pg_namespace pn ON pn.oid=parent.relnamespace
    CROSS JOIN LATERAL unnest(fk.conkey,fk.confkey) keys(child_key,parent_key)
    JOIN pg_attribute ca ON ca.attrelid=child.oid AND ca.attnum=keys.child_key
    JOIN pg_attribute pa ON pa.attrelid=parent.oid AND pa.attnum=keys.parent_key
    WHERE fk.contype='f' AND cn.nspname IN ('public','user_management')
    ORDER BY child.relname,fk.conname,keys.child_key
  `)
  ).rows
  const cache = new Map<string, [Row, Row]>()
  let sourceFamilies: SourceFamilyRuntimeQualification | undefined
  const workflowReports = new Map<string, ColumnTableReport>()
  let guardedResult: GuardedCaseRuntimeResult | undefined
  let guardedPending: Promise<GuardedCaseRuntimeResult> | undefined
  let preparingGuarded = false
  if (plan.authExecution) {
    const actors = await seedClient.query<Row>(
      'SELECT ctid::text AS ue_v2_ctid,* FROM user_management.users WHERE user_id=ANY($1::text[])',
      [userIds],
    )
    const actorA = actors.rows.find((row) => row.user_id === userIds[0])
    const actorB = actors.rows.find((row) => row.user_id === userIds[1])
    assert(actorA && actorB, 'UE_V2_CANONICAL_RUNTIME_ACTOR_FIXTURES_REQUIRED')
    cache.set('user_management.users', [actorA, actorB])
  }
  const seedFailures = new Map<string, string>()
  const proposed = new Map<string, [Row, Row]>()
  // Physical actor guards (ue_authority_guard_actor) require each listed column to equal the
  // transaction principal. Fixtures are written the way production writes them: the party's actor
  // fills those columns and is the principal of the transaction that inserts the row.
  const actorGuards = new Map<string, { insert: string[]; update: string[] }>()
  for (const row of (
    await seedClient.query<{ table_name: string; definition: string }>(
      `SELECT c.relname AS table_name, pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t
         JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='public' AND t.tgname='ue_authority_guard_actor' AND NOT t.tgisinternal`,
    )
  ).rows) {
    const args = row.definition.match(/ue_authority_guard_actor\('([^']*)', '([^']*)'\)/)
    assert(args, `UE_V2_ACTOR_GUARD_ARGUMENTS_UNPARSED:${row.table_name}`)
    const list = (value: string) => value.split(',').map((name) => name.trim()).filter(Boolean)
    actorGuards.set(row.table_name, { insert: list(args[1]), update: list(args[2]) })
  }
  const insertActorColumns = (table: string) => actorGuards.get(table)?.insert ?? []
  /** Inserts as the row's own actor when the table guards actor columns; resets the principal after. */
  const insertAsActor = async <T extends pg.QueryResultRow>(table: string, row: Row, sql: string, parameters: unknown[]) => {
    const actorColumn = insertActorColumns(table).find((name) => row[name] !== undefined && row[name] !== null)
    if (!actorColumn) return seedClient.query<T>(sql, parameters)
    const prior = (
      await seedClient.query<{ value: string | null }>("SELECT current_setting('app.current_user_id',true) AS value")
    ).rows[0]?.value ?? ''
    await seedClient.query("SELECT set_config('app.current_user_id',$1,true)", [String(row[actorColumn])])
    try {
      return await seedClient.query<T>(sql, parameters)
    } finally {
      await seedClient.query("SELECT set_config('app.current_user_id',$1,true)", [prior])
    }
  }
  const fixtureRows = new Map<string, (party: number) => Row>()
  for (const table of plan.tables) {
    const geometry = ENFORCEMENT_GEOMETRY_OVERRIDES.find((entry) => entry.table === table.name)
    const tenantAlias =
      geometry?.kind === 'EXPLICIT_DIRECT_COLUMN_OVERRIDE' ? geometry.orgColumn : undefined
    const syntheticRow = (party: number) =>
      Object.fromEntries(
        columns
          .filter((column) => column.table === table.name && !column.generated && !column.identity)
          .filter(
            (column) =>
              (column.notnull && !column.default) ||
              (column.table === 'organizations' && column.name === 'id') ||
              ['organization_id', 'org_id', 'user_id', 'claimed_by_user_id'].includes(
                column.name,
              ) ||
              column.name === tenantAlias ||
              foreignKeys.some((fk) => fk.parent === table.name && fk.referenced === column.name),
          )
          .map((column) => {
            const modelColumn = plan.currentModels.models
              .find((model) => model.table === table.name)
              ?.columns.find((field) => field.name === column.name)
            const scalarDefault = modelColumn?.clientDefault
            const scalar =
              scalarDefault !== null &&
              scalarDefault !== undefined &&
              typeof scalarDefault !== 'object'
                ? scalarDefault
                : modelColumn?.choices?.[0]
            if (insertActorColumns(table.name).includes(column.name)) return [column.name, actorUsers[party]]
            return [
              column.name,
              ['organization_id', 'org_id', 'user_id', 'claimed_by_user_id'].includes(
                column.name,
              ) || column.name === tenantAlias
                ? value(column, party, actorOrganizations[party], actorUsers[party])
                : (scalar ?? value(column, party, actorOrganizations[party], actorUsers[party])),
            ]
          }),
      )
    fixtureRows.set(table.name, (party: number) => ({
      ...syntheticRow(party),
      ...(metadataOverrides[table.name] ?? {}),
    }))
    proposed.set(table.name, [syntheticRow(0), syntheticRow(1)])
  }
  const metadataOverrides: Record<string, Row> = {
    recognition_programs: { status: 'active' },
    recognition_award_types: { kind: 'peer', default_credit_amount: 1 },
    commercial_contracts: {
      status: 'active',
      effective_date: new Date(Date.now() - 86400000).toISOString(),
      expiration_date: new Date(Date.now() + 30 * 86400000).toISOString(),
    },
    contract_line_items: {
      line_type: 'feature_access',
      feature_key: 'ue_base_synthetic_admission',
      effective_date: new Date(Date.now() - 86400000).toISOString(),
      expiration_date: new Date(Date.now() + 30 * 86400000).toISOString(),
    },
    org_entitlements: {
      status: 'active',
      feature_key: 'ue_base_synthetic_admission',
      expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
      usage_limit: 10,
      current_usage: 0,
    },
    contract_covered_orgs: { role: 'local', deactivated_at: null },
    // Platform 0048 and 0058 integrity rules restored in the canonical schema: a provider is SAML or OIDC, and a pilot
    // ledger row names only a fixture grievance, member or (self-naming) organization.
    sso_providers: { provider_type: 'oidc' },
    pilot_fixture_rows: { resource_type: 'grievance' },
    // Valid shapes under the tables' own CHECK constraints (no constraint is relaxed).
    // Provisioning keys are the lower-cased identity, never an unrelated synthetic scalar.
    scim_provisioned_users: { user_name: 'Fixture.Scim@example.invalid', user_name_key: 'fixture.scim@example.invalid' },
    triage_designations: {
      scope: 'messages',
      granted_at: new Date(Date.now() - 86400000).toISOString(),
      expires_at: new Date(Date.now() + 30 * 86400000).toISOString(),
    },
    organizing_form_template_versions: { source_digest: 'a'.repeat(64) },
    // Import provenance (platform 0091): SHA-256 shaped digests and a consistent empty manifest.
    // expected_case_ids must reach jsonb as an array: node-pg sends a JS array as a PostgreSQL array literal ('{}'), so the
    // value carries its own JSON text for the raw seed path (toPostgres) and the stringified path (toJSON).
    ue_ingestion_source_manifests: {
      manifest_digest: 'a'.repeat(64),
      expected_case_ids: { toPostgres: () => '[]', toJSON: () => [] },
      expected_case_count: 0,
      expected_document_count: 0,
    },
    ue_ingestion_batch_manifests: { record_digest: 'a'.repeat(64), mapping_digest: 'b'.repeat(64), record_count: 0 },
    ue_ingestion_record_provenance: { record_fingerprint: 'c'.repeat(64) },
    // Imported person identity (platform 0098): governed directory resolution and a quarantined unresolved member.
    ue_ingestion_person_resolutions: { person_role: 'member', method: 'directory' },
    ue_ingestion_quarantined_records: { person_role: 'member', reason_code: 'PERSON_UNRESOLVED', record_fingerprint: 'd'.repeat(64) },
    ue_authority_resource_relationships: { origin: 'explicit' },
    // Procedural rules (platform 0090): values pinned to the tables' CHECK constraints.
    procedural_rule_sources: { source_kind: 'statute', language: 'en', effective_from: '2026-01-01' },
    procedural_rule_sets: {
      rule_key: 'synthetic/standard',
      version: 1,
      origin: 'human_authored',
      effective_from: '2026-01-01',
      content_digest: 'a'.repeat(64),
    },
    procedural_holiday_calendars: {
      calendar_key: 'synthetic/designated',
      version: 1,
      origin: 'human_authored',
      coverage_from: '2027-01-01',
      coverage_to: '2027-12-31',
      days: ['2027-01-01'],
      content_digest: 'a'.repeat(64),
    },
    procedural_rule_lifecycle_events: { subject_type: 'rule_set', to_status: 'draft' },
    grievance_procedural_facts: { fact_kind: 'trigger' },
    grievance_procedural_exceptions: { codes: ['missing_trigger'], evidence_digest: 'a'.repeat(64) },
    // Representation workflows (platform 0091).
    grievance_group_participants: { consent_form: 'written_signature', consented_at: '2027-03-01T15:00:00Z' },
    grievance_representation_records: { record_kind: 'employer_initiated_filing', parent_record_id: null, actor_office: null },
    // Handoff packets (platform 0097): the recipient differs from the assembler by CHECK.
    grievance_handoff_packets: {
      handoff_record_id: null,
      recipient_user_id: 'ue-v2-synthetic-recipient',
      packet_sha256: 'a'.repeat(64),
      included_documents: 0,
      withheld_documents: 0,
    },
    // assign: no source staff, a target staff, through a triage designation.
    message_thread_assignments: {
      action: 'assign',
      acted_via: 'triage_designation',
      from_staff_id: null,
      to_staff_id: 'ue-v2-synthetic-staff',
    },
    // close by a thread member: no hold, so no hold reference.
    message_thread_lifecycle: { action: 'close', acted_via: 'thread_member', reference: null },
    // Durable inbound integration (platform 0090): SHA-256 shaped digests. The mapping version stays synthetic (party + 1), so
    // each tenant's receipt pins a different version and re-pointing one at the other is a real, refused change.
    ue_integration_mapping_versions: { rule_digest: 'd'.repeat(64) },
    // Seeded receipts are settled as quarantined (a valid terminal shape), so a seeded quarantine resolution names a receipt
    // its guard admits; the guard itself is not relaxed.
    ue_integration_inbound_receipts: {
      payload_digest: 'e'.repeat(64),
      status: 'quarantined',
      reason_code: 'UNLINKED_ENTITY_EXISTS',
      finished_at: new Date(Date.now() - 86400000).toISOString(),
    },
    // Signed delivery (platform 0092): a managed secret reference shape, a SHA-256 digest, a recorded rejection.
    ue_integration_source_credentials: { secret_ref: 'env://UE_INTEGRATION_SYNTHETIC' },
    ue_integration_inbound_deliveries: { payload_digest: 'f'.repeat(64) },
    ue_integration_quarantine_resolutions: { decision: 'rejected', reason: 'synthetic', target_case_id: null, identity_link_id: null },
    // Governance instrument versions (platform 0093): the first, unapproved version of a synthetic policy.
    ue_governance_instrument_versions: {
      instrument_kind: 'policy', instrument_key: 'synthetic', version: 1, content_sha256: 'a'.repeat(64),
      source_instrument: null, approved_by: null, approved_at: null,
    },
    // Trusteeships (platform 0099): a pending trusteeship whose period follows its effective date.
    ue_governance_trusteeships: {
      status: 'pending', scope: {}, effective_at: new Date(Date.now() - 86400000).toISOString(),
      expires_at: new Date(Date.now() + 30 * 86400000).toISOString(), activated_at: null, activated_by: null,
      ended_at: null, ended_by: null, restored_mandate_ids: null, revoked_mandate_ids: null,
    },
  }
  for (const [name, overrides] of Object.entries(metadataOverrides))
    for (const row of proposed.get(name) ?? []) Object.assign(row, overrides)
  const seed = async (name: string, chain: string[] = []): Promise<[Row, Row]> => {
    if (cache.has(name)) return cache.get(name)!
    if (GUARDED_CASE_RUNTIME_TABLES.some((table) => table === name)) {
      assert(guardedResult, `SOURCE_GUARDED_CASE_FIXTURE_REQUIRED:${name}`)
      assertGuardedCaseSeedRows(guardedResult, [organizationIds[0], organizationIds[1]])
      const rows = guardedResult.seedRows[name as (typeof GUARDED_CASE_RUNTIME_TABLES)[number]]!
      cache.set(name, rows)
      return rows
    }
    if (isSourceFamilyRuntimeTable(name)) {
      const pair = sourceFamilies?.seedRows[name]
      assert(pair, `SOURCE_COMMAND_FAMILY_ROW_PAIR_REQUIRED:${name}`)
      cache.set(name,pair)
      return pair
    }
    // Workflow-owned rows exist only as their workflows produce them; there is no synthetic parent.
    assert(!isWorkflowRuntimeTable(name), `SOURCE_WORKFLOW_ROWS_REQUIRED:${name}`)
    if (seedFailures.has(name))
      throw new Error(`UE_V2_SYNTHETIC_PARENT_FAILED:${name}:${seedFailures.get(name)}`)
    assert.notEqual(name, 'recognition_awards', 'OPERATOR_NOMINATION_SEED_FORBIDDEN')
    const rows = proposed.get(name)
    if (!rows) throw new Error(`UE_V2_SYNTHETIC_SOURCE_TABLE_REQUIRED:${name}`)
    if (chain.includes(name)) return rows
    const tableForeignKeys = foreignKeys.filter((fk) => fk.table === name)
    for (const group of physicalForeignKeyGroups(tableForeignKeys)) {
      const rule = rules.find((entry) => entry.table === name)
      if (optionalForeignKeyAbsent(group,rows[0],columns,rule?.predicate)) continue
      const first = group[0]
      const parents = first.parent === name ? rows : await seed(first.parent, [...chain, name])
      for (const party of [0, 1]) for (const fk of group) rows[party][fk.column] = parents[party][fk.referenced]
    }
    await seedClient.query('SAVEPOINT ue_v2_seed')
    try {
      const inserted: Row[] = []
      for (const row of rows) {
        const names = Object.keys(row)
        const result = await insertAsActor<Row>(
          name,
          row,
          `INSERT INTO ${relation(name)} (${names.map(quote).join(',')}) VALUES (${names.map((_, index) => `$${index + 1}`).join(',')}) RETURNING *,ctid::text AS ue_v2_ctid`,
          names.map((column) => row[column]),
        )
        inserted.push(result.rows[0])
      }
      await seedClient.query('RELEASE SAVEPOINT ue_v2_seed')
      const pair: [Row, Row] = [inserted[0], inserted[1]]
      cache.set(name, pair)
      return pair
    } catch (error: unknown) {
      await seedClient.query('ROLLBACK TO SAVEPOINT ue_v2_seed')
      await seedClient.query('RELEASE SAVEPOINT ue_v2_seed')
      seedFailures.set(name, failureText(error))
      throw error
    }
  }
  const resolveGuarded = async () => {
    if (guardedResult) return guardedResult
    assert(!preparingGuarded, 'RECURSIVE_GUARDED_CASE_FIXTURE_FORBIDDEN')
    if (!guardedPending)
      guardedPending = (async () => {
        preparingGuarded = true
        try {
          assert(runtimeSessions, 'GUARDED_CASE_PRODUCTION_SESSION_FACTORY_REQUIRED')
          await seedClient.query('BEGIN')
          try {
            await seed('organizations')
            await seedClient.query('COMMIT')
          } catch (error) {
            await seedClient.query('ROLLBACK')
            throw error
          }
          const result = await qualifyGuardedCaseRuntimeSecurity({
            operator: seedClient,
            runtime: runtimeClient,
            system: systemClient,
            sessions: runtimeSessions,
            plan,
            organizationIds: [organizationIds[0], organizationIds[1]],
          })
          const failed = result.reports.find((report) => report.status !== 'PASS')
          assert(!failed, `SOURCE_GUARDED_CASE_FIXTURE_FAILED:${failed?.table}:${failed?.failure}`)
          assertGuardedCaseSeedRows(result, [organizationIds[0], organizationIds[1]])
          guardedResult = result
          return result
        } finally {
          preparingGuarded = false
        }
      })()
    return guardedPending
  }
  let workflowPending: Promise<WorkflowRuntimeQualification> | undefined
  const resolveWorkflow = () =>
    (workflowPending ??= (async () => {
      assert(runtimeSessions && plan.authExecution, 'SOURCE_WORKFLOW_CANONICAL_SESSIONS_REQUIRED')
      return prepareWorkflowRuntimeSecurity({
        operator: seedClient,
        runtime: runtimeClient,
        system: systemClient,
        sessions: runtimeSessions,
        plan,
        guarded: await resolveGuarded(),
      })
    })())
  const dialect = new PgDialect()
  const scoped = async <T>(
    client: pg.Client,
    role: string,
    party: number,
    operation: () => Promise<T>,
    missing?: 'user' | 'org' | 'bearer',
  ) => {
    assertRuntimeQualificationActive(control?.signal)
    const execute = async (binding?: Parameters<typeof authenticatedOrgBindingSql>[0]) => {
      await client.query('BEGIN')
      try {
        await client.query('SET LOCAL search_path = pg_catalog, public, pg_temp')
        await client.query(`SET LOCAL ROLE ${quote(role)}`)
        if (binding) {
          const compiled = dialect.sqlToQuery(authenticatedOrgBindingSql(binding))
          await client.query(compiled.sql, compiled.params)
        } else
          await client.query(
            "SELECT set_config('app.current_user_id',$1,true),set_config('app.current_org_id',$2,true)",
            [actorUsers[party], actorOrganizations[party]],
          )
        if (missing)
          await client.query('SELECT set_config($1,$2,true)', [
            missing === 'user'
              ? 'app.current_user_id'
              : missing === 'org'
                ? 'app.current_org_id'
                : 'app.current_session_token',
            '',
          ])
        await assertRestrictedRuntimeTransaction(client, role, disposableDatabase)
        const result = await operation()
        // The real transaction would validate deferred workflow/audit guards at
        // COMMIT. Validate before our deliberate rollback as well: an UPDATE
        // that only survives until ROLLBACK is not an authorized positive.
        await client.query('SET CONSTRAINTS ALL IMMEDIATE')
        assertRuntimeQualificationActive(control?.signal)
        return result
      } finally {
        await client.query('ROLLBACK')
      }
    }
    if (plan.authExecution)
      return runtimeSessions!.withActor(actorUsers[party], actorOrganizations[party])(execute)
    return execute()
  }
  const freshInsertFixture = async (
    target: string,
    seedTarget = false,
    actorClass: 'MEMBER' | 'ORG_ADMIN' | 'PLATFORM_ADMIN' = 'MEMBER',
  ): Promise<{ row: Row; party: number }> => {
    const party = actorOrganizations.length
    actorOrganizations.push(randomUUID())
    actorUsers.push(randomUUID())
    const fresh = new Map<string, Row>()
    await seedClient.query('BEGIN')
    try {
      if (plan.authExecution) {
        const actor = await seedClient.query<Row>(
          'INSERT INTO user_management.users(user_id,email,is_system_admin) VALUES ($1,$2,$3) RETURNING *',
          [
            actorUsers[party],
            `ue-v2-positive-${party}@example.invalid`,
            actorClass === 'PLATFORM_ADMIN',
          ],
        )
        fresh.set('user_management.users', actor.rows[0])
        await seedClient.query(
          'INSERT INTO user_management.organization_users(user_id,organization_id,role,is_active) VALUES ($1,$2,$3,true)',
          [
            actorUsers[party],
            actorOrganizations[party],
            actorClass === 'MEMBER' ? 'member' : 'admin',
          ],
        )
      }
      const prepare = async (name: string, chain: string[] = []): Promise<Row> => {
        if (fresh.has(name)) return fresh.get(name)!
        assert(!chain.includes(name), `UE_V2_POSITIVE_INSERT_CYCLIC_FIXTURE_REQUIRED:${name}`)
        const factory = fixtureRows.get(name)
        assert(factory, `UE_V2_POSITIVE_INSERT_PARENT_SOURCE_REQUIRED:${name}`)
        const row = factory(party)
        const rule = rules.find((entry) => entry.table === name)
        for (const group of physicalForeignKeyGroups(foreignKeys.filter((entry) => entry.table === name))) {
          if (optionalForeignKeyAbsent(group,row,columns,rule?.predicate)) continue
          const first = group[0]
          assert(first.parent !== target, `UE_V2_POSITIVE_INSERT_TARGET_PARENT_CYCLE:${target}`)
          const parent = await prepare(first.parent, [...chain, name])
          for (const fk of group) row[fk.column] = parent[fk.referenced]
        }
        if (name === target && !seedTarget) return row
        assert.notEqual(name, 'recognition_awards', 'OPERATOR_NOMINATION_SEED_FORBIDDEN')
        const names = Object.keys(row)
        const inserted = await insertAsActor<Row>(
          name,
          row,
          `INSERT INTO ${relation(name)} (${names.map(quote).join(',')}) VALUES (${names.map((_, index) => `$${index + 1}`).join(',')}) RETURNING *,ctid::text AS ue_v2_ctid`,
          names.map((name) => row[name]),
        )
        fresh.set(name, inserted.rows[0])
        return inserted.rows[0]
      }
      const row = await prepare(target)
      await seedClient.query('SET CONSTRAINTS ALL IMMEDIATE')
      await seedClient.query('COMMIT')
      return { row, party }
    } catch (error) {
      await seedClient.query('ROLLBACK')
      throw error
    }
  }
  const denied = async (operation: () => Promise<pg.QueryResult>) => {
    try {
      const result = await operation()
      assert.equal(result.rowCount, 0, 'UE_V2_CROSS_TENANT_MUTATION_SUCCEEDED')
    } catch (error: unknown) {
      if (code(error) !== '42501') throw error
    }
  }
  const reports: { table: string; status: 'PASS' | 'FAIL'; cases: string[]; failure?: string }[] =
    []
  const relevant = systemContracts
    ? rules.filter((rule) =>
        rule.systemPrivileges.some((privilege) =>
          ['INSERT', 'UPDATE', 'DELETE'].includes(privilege),
        ),
      )
    : rules.filter(
        (rule) =>
          /RLS_REQUIRED$/.test(rule.classification) ||
          rule.classification === 'FRAMEWORK_DEDICATED_EXECUTION_CONTEXT' ||
          rule.classification === 'PLATFORM_METADATA_DEDICATED_EXECUTION_CONTEXT' ||
          (rule.classification === 'UNOWNED_CURRENT_SOURCE' &&
            plan.tables
              .find((table) => table.name === rule.table)
              ?.columns.some((column) =>
                ['organization_id', 'org_id', 'user_id'].includes(column.name),
              )),
      )
  let columnComponentProofs: unknown
  let columnPreparation:
    | Promise<{
        recognition: ReturnType<typeof createRuntimeColumnQualification>
        moduleAdmission: ReturnType<typeof createModuleAdmissionRuntimeQualification>
      }>
    | undefined
  const prepareColumnComponents = () =>
    (columnPreparation ??= (async () => {
      assertRuntimeQualificationActive(control?.signal)
      assert(runtimeSessions && plan.authExecution, 'UE_V2_COLUMN_CANONICAL_SESSIONS_REQUIRED')
      const metadata = new Map<string, [Row, Row]>()
      for (const name of [
        'recognition_programs',
        'recognition_award_types',
        'commercial_contracts',
        'contract_line_items',
        'org_entitlements',
        'contract_covered_orgs',
      ]) {
        assertRuntimeQualificationActive(control?.signal)
        const prior = new Set(cache.keys())
        await seedClient.query('BEGIN')
        try {
          const pair = await seed(name)
          await seedClient.query('SET CONSTRAINTS ALL IMMEDIATE')
          await seedClient.query('COMMIT')
          metadata.set(name, pair)
        } catch (error) {
          await seedClient.query('ROLLBACK')
          for (const key of cache.keys()) if (!prior.has(key)) cache.delete(key)
          throw error
        }
      }
      const fixtures = await prepareRuntimeColumnActors({
        operator: seedClient,
        sessions: runtimeSessions,
        organizations: [organizationIds[0], organizationIds[1]],
        programs: metadata.get('recognition_programs')!.map((row) => String(row.id)) as [
          string,
          string,
        ],
        types: metadata.get('recognition_award_types')!.map((row) => String(row.id)) as [
          string,
          string,
        ],
      })
      const input = {
        operatorClient: seedClient,
        runtimeClient,
        systemClient,
        disposableDatabase,
        ...fixtures,
      }
      assertRuntimeQualificationActive(control?.signal)
      return {
        recognition: createRuntimeColumnQualification(input),
        moduleAdmission: createModuleAdmissionRuntimeQualification({
          ...input,
          rows: Object.fromEntries(metadata),
        }),
      }
    })())
  let sourceFamiliesPending:Promise<SourceFamilyRuntimeQualification>|undefined
  const resolveSourceFamilies=()=>sourceFamiliesPending??=(async()=>{
    assert(runtimeSessions&&plan.authExecution,'SOURCE_FAMILY_CANONICAL_SESSIONS_REQUIRED')
    const guarded=await resolveGuarded()
    const workflow=await resolveWorkflow()
    // The pre-formal workflow witnesses are actual completed observations, never cached decisions.
    for(const table of WORKFLOW_RUNTIME_TABLES)if(!workflowReports.has(table))
      workflowReports.set(table,await workflow.qualifyTable(table))
    assert([...workflowReports.values()].every(report=>report.status==='PASS'),
      'SOURCE_FAMILY_PRIMARY_WORKFLOW_NOT_QUALIFIED')
    await prepareColumnComponents()
    await seedClient.query('BEGIN')
    try { await seed('joint_hs_committees');await seedClient.query('SET CONSTRAINTS ALL IMMEDIATE');await seedClient.query('COMMIT') }
    catch(error){await seedClient.query('ROLLBACK');throw error}
    const input:WorkflowRuntimeInput={operator:seedClient,runtime:runtimeClient,system:systemClient,
      sessions:runtimeSessions,plan,guarded}
    const directory=openGuardedSessionHarness(input)
    try {
      assert(guarded.parties,'SOURCE_FAMILY_REAL_PARTIES_REQUIRED')
      for(const party of guarded.parties){
        const actors=[party.party.member,party.party.handler,party.party.officer,...party.party.executives,
          party.party.classes[0],party.party.classes[1]]
        for(const actor of new Map(actors.map(actor=>[actor.userId,actor])).values())
          await directory.projectOwnDirectory(actor)
      }
    } finally {await directory.end()}
    sourceFamilies=await prepareSourceFamilyRuntimeFixtures(input,systemContracts)
    return sourceFamilies
  })()
  const sourceFamilyDependency=(table:string,seen=new Set<string>()):boolean=>{
    if(isSourceFamilyRuntimeTable(table))return true
    if(seen.has(table))return false;seen.add(table)
    return foreignKeys.filter(key=>key.table===table&&key.parent!==table)
      .some(key=>sourceFamilyDependency(key.parent,seen))
  }
  let sourceMatrixFailure:unknown
  try {
  const orderedRelevant = systemContracts
    ? relevant
    : orderRuntimeReports(
        relevant,
        [...GUARDED_CASE_RUNTIME_TABLES,...SOURCE_FAMILY_RUNTIME_TABLES],
        Object.keys(RUNTIME_COLUMN_PRIVILEGE_CONTRACTS),
      )
  for (const rule of orderedRelevant) {
    assertRuntimeQualificationActive(control?.signal)
    const cases: string[] = []
    try {
      // Prepare source-owned guarded parents before an ordinary child's seed
      // transaction starts. The six protected tables have no generic fallback.
      if (guardedCaseFixtureDependency(plan, rule.table)) {
        assertRuntimeQualificationActive(control?.signal)
        await resolveGuarded()
        assertRuntimeQualificationActive(control?.signal)
      }
      if (GUARDED_CASE_RUNTIME_TABLES.some((table) => table === rule.table)) {
        const report = guardedResult?.reports.find((entry) => entry.table === rule.table)
        assert(
          report && guardedCaseReportComplete(report),
          `SOURCE_GUARDED_TABLE_PROOF_REQUIRED:${rule.table}`,
        )
        reports.push(report)
        yield report
        continue
      }
      // Kernel and conversation records are changed only through their audited workflows, which the
      // workflow fixture drives in real sessions; raw synthetic writes are refused, never substituted.
      if (isWorkflowRuntimeTable(rule.table)) {
        assertRuntimeQualificationActive(control?.signal)
        let report=workflowReports.get(rule.table)
        if(!report){report=await (await resolveWorkflow()).qualifyTable(rule.table);workflowReports.set(rule.table,report)}
        assertRuntimeQualificationActive(control?.signal)
        if (report.status === 'PASS')
          assert(workflowReportComplete(report), `SOURCE_WORKFLOW_TABLE_PROOF_REQUIRED:${rule.table}`)
        reports.push(report)
        yield report
        continue
      }
      if ((!systemContracts&&isSourceFamilyRuntimeTable(rule.table)) ||
          (systemContracts&&isSourceFamilySystemTable(rule.table))) {
        const families=await resolveSourceFamilies()
        const report=(systemContracts?families.systemReports:families.reports).get(rule.table)
        assert(report,`SOURCE_FAMILY_EXACT_REPORT_REQUIRED:${rule.table}`)
        if(report.status==='PASS')assert(systemContracts?sourceFamilySystemReportComplete(report):
          sourceFamilyRuntimeReportComplete(report),`SOURCE_FAMILY_CLOSURE_REQUIRED:${rule.table}`)
        reports.push(report);yield report;continue
      }
      if(sourceFamilyDependency(rule.table))await resolveSourceFamilies()
      if (rule.status !== 'COMPLETE') throw new Error('UE_V2_CURRENT_SECURITY_SOURCE_UNRESOLVED')
      if (systemContracts) {
        const contract = systemContracts.find((contract) => contract.table === rule.table)
        assert(contract, `UE_V2_SYSTEM_MUTATION_CONTRACT_REQUIRED:${rule.table}`)
        const candidate = await freshInsertFixture(
          rule.table,
          !rule.systemPrivileges.includes('INSERT'),
        )
        if (contract.preallocateInsertIdentity) candidate.row[contract.selector] = randomUUID()
        const writable = columns.find(
          (column) =>
            column.table === rule.table &&
            column.name === contract.updateColumn &&
            !column.generated,
        )
        const insertColumns = columns.filter(
          (column) =>
            column.table === rule.table &&
            !column.generated &&
            !column.identity &&
            column.name in candidate.row,
        )
        const projection = (names: string[]) =>
          names.length
            ? ` RETURNING ${names.map((name) => (name === '*' ? '*' : quote(name))).join(',')}`
            : ''
        const snapshot = async () =>
          (
            await seedClient.query(
              `SELECT to_jsonb(t) AS row FROM ${relation(rule.table)} t ORDER BY ${quote(contract.selector)}`,
            )
          ).rows
        const before = await snapshot()
        const selectorValue = candidate.row[contract.selector]
        const deniedSystem = async (statement: string, parameters: unknown[] = []) =>
          assert.rejects(
            scoped(systemClient, 'union_eyes_system', candidate.party, () =>
              systemClient.query(statement, parameters),
            ),
            (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
          )
        const insertSql = `INSERT INTO ${relation(rule.table)} (${insertColumns.map((column) => quote(column.name)).join(',')}) VALUES (${insertColumns.map((_, index) => `$${index + 1}`).join(',')})`
        const insertParameters = insertColumns.map((column) =>
          syntheticParameter(column.type, candidate.row[column.name]),
        )
        await scoped(systemClient, 'union_eyes_system', candidate.party, async () => {
          const actor = (
            await systemClient.query<{ role: string; superuser: boolean; bypass: boolean }>(
              'SELECT current_user AS role,rolsuper AS superuser,rolbypassrls AS bypass FROM pg_roles WHERE rolname=current_user',
            )
          ).rows[0]
          assert.deepEqual(actor, { role: 'union_eyes_system', superuser: false, bypass: false })
          cases.push('GENUINE_NOINHERIT_SYSTEM_ROLE_NO_SUPERUSER_NO_BYPASSRLS')
          let key = selectorValue
          if (rule.systemPrivileges.includes('INSERT')) {
            if (contract.writeOwnedFeeResult) {
              const inserted = await insertWriteOwnedFeeAdjustment(
                drizzle(systemClient),
                feeAdjustmentFixture(candidate.row),
              )
              key = inserted.id
              await systemClient.query('SET CONSTRAINTS ALL IMMEDIATE')
              cases.push('SOURCE_AUTHORIZED_INSERT_WRITE_OWNED_COMPLETE_RESULT_AND_CONSTRAINTS')
            } else {
              const inserted = await systemClient.query(
                insertSql + projection(contract.insertReturning),
                insertParameters,
              )
              assert.equal(inserted.rowCount, 1, `UE_V2_SYSTEM_INSERT_DENIED:${rule.table}`)
              if (contract.insertReturning.length) {
                const expectedColumns = contract.insertReturning.includes('*')
                  ? columns
                      .filter((column) => column.table === rule.table)
                      .map((column) => column.name)
                  : contract.insertReturning
                assert.deepEqual(Object.keys(inserted.rows[0]).sort(), [...expectedColumns].sort())
                key = inserted.rows[0][contract.selector] ?? key
              }
              await systemClient.query('SET CONSTRAINTS ALL IMMEDIATE')
              cases.push('SOURCE_AUTHORIZED_INSERT_RETURNING_SHAPE_AND_CONSTRAINTS')
            }
          }
          if (rule.systemPrivileges.includes('UPDATE')) {
            assert(writable, `UE_V2_SYSTEM_UPDATE_COLUMN_REQUIRED:${rule.table}`)
            assert(key !== undefined, `UE_V2_SYSTEM_CALLER_SELECTOR_VALUE_REQUIRED:${rule.table}`)
            const result = await systemClient.query(
              `UPDATE ${relation(rule.table)} SET ${quote(writable.name)}=$1 WHERE ${quote(contract.selector)}=$2` +
                projection(contract.updateReturning),
              [contract.updateValue, key],
            )
            assert.equal(
              result.rowCount,
              1,
              `UE_V2_SYSTEM_CALLER_UPDATE_SELECTOR_DENIED:${rule.table}`,
            )
            if (contract.updateReturning.length) {
              const expectedColumns = contract.updateReturning.includes('*')
                ? columns
                    .filter((column) => column.table === rule.table)
                    .map((column) => column.name)
                : contract.updateReturning
              assert.deepEqual(Object.keys(result.rows[0]).sort(), [...expectedColumns].sort())
              assert.equal(result.rows[0][contract.selector], key)
              if (contract.updateReturning.includes('*')) {
                const actual = result.rows[0][writable.name]
                assert.equal(
                  actual instanceof Date ? actual.toISOString() : actual,
                  contract.updateValue,
                )
              }
            }
            await systemClient.query('SET CONSTRAINTS ALL IMMEDIATE')
            cases.push('SOURCE_AUTHORIZED_UPDATE_CALLER_SELECTOR_RETURNING_SHAPE_AND_CONSTRAINTS')
          }
          if (rule.systemPrivileges.includes('DELETE')) {
            assert(key !== undefined, `UE_V2_SYSTEM_DELETE_SELECTOR_VALUE_REQUIRED:${rule.table}`)
            assert.equal(
              (
                await systemClient.query(
                  `DELETE FROM ${relation(rule.table)} WHERE ${quote(contract.selector)}=$1`,
                  [key],
                )
              ).rowCount,
              1,
            )
            await systemClient.query('SET CONSTRAINTS ALL IMMEDIATE')
            cases.push('SOURCE_AUTHORIZED_DELETE_CALLER_SELECTOR_AND_CONSTRAINTS')
          }
        })
        assert.deepEqual(
          await snapshot(),
          before,
          `UE_V2_SYSTEM_MUTATION_ROLLBACK_RESIDUE:${rule.table}`,
        )
        cases.push('SYSTEM_MUTATIONS_ROLLED_BACK_WITH_EXACT_ROW_SNAPSHOT')
        if (contract.writeOwnedFeeResult)
          cases.push(
            ...(await qualifyFeeAdjustmentWriteOwnedResult(
              seedClient,
              systemClient,
              feeAdjustmentFixture(candidate.row),
              systemWriter,
            )),
          )
        for (const operation of [
          { privilege: 'INSERT', sql: insertSql, parameters: insertParameters },
          {
            privilege: 'UPDATE',
            sql: `UPDATE ${relation(rule.table)} SET ${quote(contract.selector)}=$1`,
            parameters: [selectorValue],
          },
          { privilege: 'DELETE', sql: `DELETE FROM ${relation(rule.table)}`, parameters: [] },
          { privilege: 'SELECT', sql: `SELECT * FROM ${relation(rule.table)}`, parameters: [] },
        ].filter((operation) => !rule.systemPrivileges.includes(operation.privilege))) {
          await deniedSystem(operation.sql, operation.parameters)
          cases.push(`SYSTEM_SOURCE_UNAUTHORIZED_${operation.privilege}_DENIED`)
        }
        for (const role of ['ue_v2_owner', 'union_eyes_system']) {
          await assert.rejects(
            runtimeClient.query(`SET ROLE ${quote(role)}`),
            (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
          )
        }
        cases.push('ORDINARY_LOGIN_CANNOT_ESCALATE_TO_SYSTEM_OR_OWNER')
        reports.push({ table: rule.table, status: 'PASS', cases })
        yield reports[reports.length - 1]
        continue
      }
      if (
        rule.classification === 'FRAMEWORK_DEDICATED_EXECUTION_CONTEXT' ||
        rule.classification === 'PLATFORM_METADATA_DEDICATED_EXECUTION_CONTEXT'
      ) {
        const proof = frameworkProof?.tableReports.find((entry) => entry.table === rule.table)
        assert.equal(
          frameworkProof?.result,
          'PASS',
          'UE_V2_FRAMEWORK_SEPARATE_CONTEXT_PROOF_REQUIRED',
        )
        assert.equal(proof?.status, 'PASS', 'UE_V2_FRAMEWORK_TABLE_PROOF_REQUIRED')
        assert(proof && proof.cases.length > 0, 'UE_V2_FRAMEWORK_NONEMPTY_PROOF_REQUIRED')
        reports.push({ table: rule.table, status: 'PASS', cases: proof.cases })
        yield reports[reports.length - 1]
        continue
      }
      if (RUNTIME_COLUMN_PRIVILEGE_CONTRACTS[rule.table]) {
        const components = await prepareColumnComponents()
        const component = rule.table.startsWith('recognition_')
          ? components.recognition
          : components.moduleAdmission
        const proof = await component.qualifyTable(rule.table, control?.signal)
        columnComponentProofs = {
          recognition: components.recognition.result(),
          moduleAdmission: components.moduleAdmission.result(),
        }
        if (proof.status === 'PASS')
          assert(
            completeRuntimeColumnReport(
              proof,
              rule.table === 'recognition_awards',
              !rule.table.startsWith('recognition_'),
            ),
            'UE_V2_INCOMPLETE_COLUMN_COMPONENT_PROOF',
          )
        reports.push(proof)
        yield proof
        continue
      }
      const priorSeeds = new Set(cache.keys())
      await seedClient.query('BEGIN')
      let rows: [Row, Row]
      try {
        rows = await seed(rule.table)
        await seedClient.query('SET CONSTRAINTS ALL IMMEDIATE')
        await seedClient.query('COMMIT')
      } catch (error: unknown) {
        await seedClient.query('ROLLBACK')
        for (const key of cache.keys()) if (!priorSeeds.has(key)) cache.delete(key)
        throw error
      }
      if (rule.runtimePrivileges.includes('SELECT')) {
        for (const party of [0, 1]) {
          await scoped(runtimeClient, 'union_eyes_runtime', party, async () => {
            const visible = await runtimeClient.query<{ row: string }>(
              `SELECT ctid::text AS row FROM ${relation(rule.table)}`,
            )
            assert(
              visible.rows.some((row) => row.row === rows[party].ue_v2_ctid),
              'UE_V2_OWN_TENANT_ROW_INACCESSIBLE',
            )
            assert(
              !visible.rows.some((row) => row.row === rows[1 - party].ue_v2_ctid),
              'UE_V2_FOREIGN_TENANT_ROW_VISIBLE',
            )
          })
        }
        cases.push('ORG_A_B_BIDIRECTIONAL_READ_ISOLATION')
        if (plan.authExecution) {
          await scoped(runtimeClient, 'union_eyes_runtime', 0, async () => {
            await runtimeClient.query("SELECT set_config('app.current_org_id',$1,true)", [
              organizationIds[1],
            ])
            assert.equal(
              (await runtimeClient.query(`SELECT * FROM ${relation(rule.table)}`)).rowCount,
              0,
            )
          })
          cases.push('FORGED_FOREIGN_ORGANIZATION_CONTEXT_DENIED')
          await scoped(
            runtimeClient,
            'union_eyes_runtime',
            0,
            async () => {
              assert.equal(
                (await runtimeClient.query(`SELECT * FROM ${relation(rule.table)}`)).rowCount,
                0,
              )
            },
            'bearer',
          )
          cases.push('MISSING_SESSION_BEARER_DENIED')
        }
        await scoped(
          runtimeClient,
          'union_eyes_runtime',
          0,
          async () => {
            const result = await runtimeClient.query(`SELECT * FROM ${relation(rule.table)}`)
            assert.equal(result.rowCount, 0)
          },
          'user',
        )
        cases.push('MISSING_AUTHENTICATED_USER_DENIED')
        if (
          plan.authExecution ||
          (rule.classification !== 'USER_RLS_REQUIRED' &&
            rule.classification !== 'MIXED_GLOBAL_TENANT_RLS_REQUIRED')
        ) {
          await scoped(
            runtimeClient,
            'union_eyes_runtime',
            0,
            async () => {
              const result = await runtimeClient.query(`SELECT * FROM ${relation(rule.table)}`)
              assert.equal(result.rowCount, 0)
            },
            'org',
          )
          cases.push('MISSING_ORGANIZATION_DENIED')
        }
        await assert.rejects(
          scoped(runtimeClient, 'union_eyes_runtime', 0, async () => {
            await runtimeClient.query('SET LOCAL row_security = off')
            await runtimeClient.query(`SELECT * FROM ${relation(rule.table)}`)
          }),
          (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
        )
        cases.push('ORDINARY_ROLE_ROW_SECURITY_BYPASS_DENIED')
      }
      if (rule.runtimePrivileges.includes('UPDATE')) {
        const writable = columns.find(
          (column) => column.table === rule.table && !column.generated && !column.identity,
        )!
        await denied(() =>
          scoped(runtimeClient, 'union_eyes_runtime', 0, () =>
            runtimeClient.query(
              `UPDATE ${relation(rule.table)} SET ${quote(writable.name)}=${quote(writable.name)} WHERE ctid=$1::tid`,
              [rows[1].ue_v2_ctid],
            ),
          ),
        )
        cases.push('FOREIGN_TENANT_UPDATE_DENIED')
        await scoped(runtimeClient, 'union_eyes_runtime', 0, async () => {
          // Targets the seeded own row: source workflows (the guarded case fixture) legitimately
          // add more rows to this tenant, and an unfiltered write of one value would collide on
          // unique columns. Foreign isolation is proven separately (FOREIGN_TENANT_UPDATE_DENIED).
          const result = await runtimeClient.query(
            `UPDATE ${relation(rule.table)} SET ${quote(writable.name)}=$1 WHERE ctid=$2::tid`,
            [syntheticParameter(writable.type, rows[0][writable.name]), rows[0].ue_v2_ctid],
          )
          assert.equal(result.rowCount, 1, 'UE_V2_OWN_TENANT_UPDATE_DENIED')
        })
        cases.push('OWN_TENANT_UPDATE_ALLOWED_AND_ROLLED_BACK')
        for (const fk of foreignKeys.filter((entry) => entry.table === rule.table)) {
          const parent = plan.tables.find((entry) => entry.name === fk.parent)
          if (
            !parent ||
            !(
              (plan.authExecution &&
                fk.parent === 'user_management.users' &&
                fk.referenced === 'user_id') ||
              OWNERSHIP_PROTECTED_CLASSES.some(
                (classification) => classification === parent.authority?.classification,
              )
            )
          )
            continue
          await seedClient.query('BEGIN')
          const priorParentSeeds = new Set(cache.keys())
          let parentRows: [Row, Row]
          try {
            parentRows = await seed(fk.parent)
            await seedClient.query('SET CONSTRAINTS ALL IMMEDIATE')
            await seedClient.query('COMMIT')
          } catch (error: unknown) {
            await seedClient.query('ROLLBACK')
            for (const key of cache.keys()) if (!priorParentSeeds.has(key)) cache.delete(key)
            throw error
          }
          const foreignParentUpdate = () =>
            scoped(runtimeClient, 'union_eyes_runtime', 0, () =>
              runtimeClient.query(
                `UPDATE ${relation(rule.table)} SET ${quote(fk.column)}=$1 WHERE ctid=$2::tid`,
                [parentRows[1][fk.referenced], rows[0].ue_v2_ctid],
              ),
            )
          const immutableIdentity = IDENTITY_IMMUTABLE_ATTRIBUTION[rule.table]
          if (immutableIdentity?.columns.includes(fk.column)) {
            // The identity column cannot move at all, so the foreign-tenant re-point is refused by the guard.
            await assert.rejects(
              foreignParentUpdate,
              // RLS (42501) or the table's own physical guard (restrict_violation, 23001) may refuse first.
              (error: unknown) => code(error) === '42501' ||
                (immutableIdentity.sqlState === undefined && code(error) === '23001') ||
                sourceImmutableParentRefused(rule.table, fk.column, error),
            )
          } else {
            await denied(foreignParentUpdate)
          }
          cases.push(`EXISTING_FOREIGN_TENANT_FK_DENIED:${fk.column}`)
          if (
            plan.authExecution &&
            fk.parent === 'user_management.users' &&
            fk.referenced === 'user_id'
          ) {
            const updateParent = () =>
              scoped(runtimeClient, 'union_eyes_runtime', 0, () =>
                runtimeClient.query(
                  `UPDATE ${relation(rule.table)} SET ${quote(fk.column)}=$1 WHERE ctid=$2::tid`,
                  [sameOrgParent, rows[0].ue_v2_ctid],
                ),
              )
            const immutable = IDENTITY_IMMUTABLE_ATTRIBUTION[rule.table]
            if (rule.table === 'ai_usage_metrics' && fk.column === 'user_id') {
              await denied(updateParent)
              cases.push(`SAME_ORG_OTHER_USER_OWN_PARENT_DENIED:${fk.column}`)
            } else if (immutable?.columns.includes(fk.column)) {
              await assert.rejects(updateParent, (error: unknown) =>
                sourceImmutableParentRefused(rule.table, fk.column, error))
              cases.push(`IDENTITY_IMMUTABLE_ATTRIBUTION_REFUSED:${fk.column}`)
            } else {
              const result = await updateParent()
              assert.equal(result.rowCount, 1, 'UE_V2_SAME_ORG_ATTRIBUTION_PARENT_DENIED')
              cases.push(`SAME_ORG_ATTRIBUTION_PARENT_ALLOWED_AND_ROLLED_BACK:${fk.column}`)
            }
          }
        }
      }
      if (rule.runtimePrivileges.includes('INSERT')) {
        const insertColumns = columns.filter(
          (column) => column.table === rule.table && !column.identity && !column.generated,
        )
        const uniqueKeys = await seedClient.query<{ columns: (string | null)[] }>(
          `SELECT array_agg(a.attname::text ORDER BY key.position) AS columns
           FROM pg_index i
           CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY key(number,position)
           LEFT JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=key.number
           WHERE i.indrelid=$1::regclass AND i.indisunique AND key.position<=i.indnkeyatts
           GROUP BY i.indexrelid`,
          [relation(rule.table)],
        )
        const ownInsert = { ...rows[0] }
        let requiresFreshActor = false
        for (const key of uniqueKeys.rows) {
          if (
            key.columns.some((name) =>
              columns.some(
                (column) =>
                  column.table === rule.table && column.name === name && Boolean(column.identity),
              ),
            )
          )
            continue
          const mutable = insertColumns.find(
            (column) =>
              key.columns.includes(column.name) &&
              ![
                'organization_id',
                'org_id',
                'source_organization_id',
                'user_id',
                'claimed_by_user_id',
              ].includes(column.name) &&
              !foreignKeys.some((fk) => fk.table === rule.table && fk.column === column.name) &&
              !column.labels?.length &&
              // A value pinned to satisfy the table's own CHECK constraint is not free to vary.
              !(column.name in (metadataOverrides[rule.table] ?? {})) &&
              (column.type === 'uuid' || /^(?:character varying|varchar|text)/.test(column.type)),
          )
          if (!mutable) {
            requiresFreshActor = true
            continue
          }
          ownInsert[mutable.name] =
            mutable.type === 'uuid'
              ? randomUUID()
              : `ue-v2-${randomUUID()}`.slice(
                  0,
                  Number(mutable.type.match(/\((\d+)\)/)?.[1] ?? 100),
                )
        }
        const positive = requiresFreshActor
          ? await freshInsertFixture(rule.table)
          : { row: ownInsert, party: 0 }
        const positiveColumns = insertColumns.filter((column) => column.name in positive.row)
        await scoped(runtimeClient, 'union_eyes_runtime', positive.party, async () => {
          const inserted = await runtimeClient.query(
            `INSERT INTO ${relation(rule.table)} (${positiveColumns.map((column) => quote(column.name)).join(',')}) VALUES (${positiveColumns.map((_, index) => `$${index + 1}`).join(',')})`,
            positiveColumns.map((column) =>
              syntheticParameter(column.type, positive.row[column.name]),
            ),
          )
          assert.equal(inserted.rowCount, 1, `UE_V2_OWN_TENANT_INSERT_DENIED:${rule.table}`)
          await runtimeClient.query('SET CONSTRAINTS ALL IMMEDIATE')
        })
        cases.push('OWN_TENANT_INSERT_ALLOWED_CONSTRAINT_VERIFIED_AND_ROLLED_BACK')
        await assert.rejects(
          scoped(runtimeClient, 'union_eyes_runtime', 0, () =>
            runtimeClient.query(
              `INSERT INTO ${relation(rule.table)} (${insertColumns.map((column) => quote(column.name)).join(',')}) VALUES (${insertColumns.map((_, index) => `$${index + 1}`).join(',')})`,
              insertColumns.map((column) => syntheticParameter(column.type, rows[1][column.name])),
            ),
          ),
          (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
        )
        cases.push('FOREIGN_TENANT_INSERT_RLS_DENIED')
        const authParents = plan.authExecution
          ? foreignKeys.filter(
              (fk) =>
                fk.table === rule.table &&
                fk.parent === 'user_management.users' &&
                fk.referenced === 'user_id',
            )
          : []
        if (authParents.length) {
          const keys = await seedClient.query<{ columns: string[] }>(
            `SELECT array_agg(a.attname::text ORDER BY key.position) AS columns
             FROM pg_index i
             CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY key(number,position)
             LEFT JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=key.number
             WHERE i.indrelid=$1::regclass AND i.indisunique AND key.position<=i.indnkeyatts
             GROUP BY i.indexrelid`,
            [relation(rule.table)],
          )
          // Every unique key other than id gets one freely varying, non-tenant, non-FK text/uuid
          // column, so the attribution inserts never collide with the seeded row. Null values stay
          // null (a partial unique key does not apply to them).
          const varyingKeyColumns = keys.rows
            .filter((key) => !(key.columns.length === 1 && key.columns[0] === 'id'))
            .map((key) =>
              key.columns.find(
                (name) =>
                  !['organization_id', 'org_id'].includes(name) &&
                  !foreignKeys.some((fk) => fk.table === rule.table && fk.column === name) &&
                  insertColumns.some(
                    (column) =>
                      column.name === name &&
                      (column.type === 'uuid' || /^(?:character varying|varchar|text)/.test(column.type)),
                  ),
              ),
            )
          assert(
            insertColumns.some((column) => column.name === 'id' && column.type === 'uuid') &&
              keys.rows.some((key) => key.columns.length === 1 && key.columns[0] === 'id') &&
              varyingKeyColumns.every((name) => name !== undefined),
            `UE_V2_AUTH_PARENT_INSERT_UNIQUE_FIXTURE_REQUIRED:${rule.table}`,
          )
          const freshKeyValue = (column: Column) =>
            column.type === 'uuid'
              ? randomUUID()
              : `ue-v2-${randomUUID()}`.slice(0, Number(column.type.match(/\((\d+)\)/)?.[1] ?? 100))
          for (const fk of authParents) {
            const insertParent = (parentUserId: string): Promise<pg.QueryResult> =>
              scoped(runtimeClient, 'union_eyes_runtime', 0, () =>
                runtimeClient.query(
                  `INSERT INTO ${relation(rule.table)} (${insertColumns.map((column) => quote(column.name)).join(',')}) VALUES (${insertColumns.map((_, index) => `$${index + 1}`).join(',')})`,
                  insertColumns.map((column) =>
                    syntheticParameter(
                      column.type,
                      column.name === 'id'
                        ? randomUUID()
                        : column.name === fk.column
                          ? parentUserId
                          : varyingKeyColumns.includes(column.name) && rows[0][column.name] != null
                            ? freshKeyValue(column)
                            : rows[0][column.name],
                    ),
                  ),
                ),
              )
            assert.equal(
              (await insertParent(userIds[0])).rowCount,
              1,
              'UE_V2_OWN_AUTH_PARENT_INSERT_DENIED',
            )
            cases.push(`OWN_AUTH_PARENT_INSERT_ALLOWED_AND_ROLLED_BACK:${fk.column}`)
            await assert.rejects(
              insertParent(userIds[1]),
              (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
            )
            cases.push(`OWN_ORG_FOREIGN_AUTH_PARENT_INSERT_DENIED:${fk.column}`)
            if (rule.table === 'ai_usage_metrics' && fk.column === 'user_id') {
              await assert.rejects(
                insertParent(sameOrgParent),
                (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
              )
              cases.push(`SAME_ORG_OTHER_USER_OWN_PARENT_INSERT_DENIED:${fk.column}`)
            } else {
              assert.equal(
                (await insertParent(sameOrgParent)).rowCount,
                1,
                'UE_V2_SAME_ORG_ATTRIBUTION_PARENT_INSERT_DENIED',
              )
              cases.push(`SAME_ORG_ATTRIBUTION_PARENT_INSERT_ALLOWED_AND_ROLLED_BACK:${fk.column}`)
            }
          }
        }
      }
      if (rule.runtimePrivileges.includes('DELETE')) {
        await denied(() =>
          scoped(runtimeClient, 'union_eyes_runtime', 0, () =>
            runtimeClient.query(`DELETE FROM ${relation(rule.table)} WHERE ctid=$1::tid`, [
              rows[1].ue_v2_ctid,
            ]),
          ),
        )
        cases.push('FOREIGN_TENANT_DELETE_DENIED')
      }
      if (rule.systemPrivileges.includes('SELECT')) {
        await scoped(systemClient, 'union_eyes_system', 0, async () => {
          const visible = await systemClient.query<{ row: string }>(
            `SELECT ctid::text AS row FROM ${relation(rule.table)}`,
          )
          assert(rows.every((seeded) => visible.rows.some((row) => row.row === seeded.ue_v2_ctid)))
        })
        cases.push('EXPLICIT_SOURCE_AUTHORIZED_SYSTEM_READ')
      }
      if (plan.authExecution) {
        for (const actorClass of ['MEMBER', 'ORG_ADMIN', 'PLATFORM_ADMIN'] as const) {
          const own = await freshInsertFixture(rule.table, true, actorClass)
          const writable = columns.find(
            (column) => column.table === rule.table && !column.generated && !column.identity,
          )!
          const mutations = [
            {
              privilege: 'UPDATE',
              sql: `UPDATE ${relation(rule.table)} SET ${quote(writable.name)}=${quote(writable.name)} WHERE ctid=$1::tid`,
              ownSql: `UPDATE ${relation(rule.table)} SET ${quote(writable.name)}=$1`,
              ownParameters: [syntheticParameter(writable.type, own.row[writable.name])],
            },
            {
              privilege: 'DELETE',
              sql: `DELETE FROM ${relation(rule.table)} WHERE ctid=$1::tid`,
              ownSql: `DELETE FROM ${relation(rule.table)}`,
              ownParameters: [],
            },
          ].filter((entry) => rule.runtimePrivileges.includes(entry.privilege))
          if (rule.runtimePrivileges.includes('SELECT')) {
            await scoped(runtimeClient, 'union_eyes_runtime', own.party, async () => {
              assert.equal(
                (
                  await runtimeClient.query(
                    `SELECT 1 FROM ${relation(rule.table)} WHERE ctid=$1::tid`,
                    [own.row.ue_v2_ctid],
                  )
                ).rowCount,
                1,
                `UE_V2_ACTOR_OWN_READ_DENIED:${rule.table}:${actorClass}`,
              )
              assert.equal(
                (
                  await runtimeClient.query(
                    `SELECT 1 FROM ${relation(rule.table)} WHERE ctid=$1::tid`,
                    [rows[0].ue_v2_ctid],
                  )
                ).rowCount,
                0,
                `UE_V2_ACTOR_FOREIGN_READ_ALLOWED:${rule.table}:${actorClass}`,
              )
            })
            for (const missing of ['user', 'org', 'bearer'] as const)
              await scoped(
                runtimeClient,
                'union_eyes_runtime',
                own.party,
                async () => {
                  assert.equal(
                    (await runtimeClient.query(`SELECT 1 FROM ${relation(rule.table)}`)).rowCount,
                    0,
                    `UE_V2_ACTOR_MISSING_${missing}_READ_ALLOWED:${rule.table}:${actorClass}`,
                  )
                },
                missing,
              )
            cases.push(`${actorClass}:OWN_READ_ALLOWED_FOREIGN_READ_DENIED`)
            cases.push(`${actorClass}:MISSING_USER_ORGANIZATION_AND_BEARER_READ_DENIED`)
          }
          for (const mutation of mutations) {
            await scoped(runtimeClient, 'union_eyes_runtime', own.party, async () => {
              assert.equal(
                (await runtimeClient.query(mutation.ownSql, mutation.ownParameters)).rowCount,
                1,
                `UE_V2_ACTOR_OWN_${mutation.privilege}_DENIED:${rule.table}:${actorClass}`,
              )
              await runtimeClient.query('SET CONSTRAINTS ALL IMMEDIATE')
            })
            await denied(() =>
              scoped(runtimeClient, 'union_eyes_runtime', own.party, () =>
                runtimeClient.query(mutation.sql, [rows[0].ue_v2_ctid]),
              ),
            )
            await denied(() =>
              scoped(
                runtimeClient,
                'union_eyes_runtime',
                own.party,
                () => runtimeClient.query(mutation.ownSql, mutation.ownParameters),
                'bearer',
              ),
            )
            cases.push(
              `${actorClass}:OWN_${mutation.privilege}_ALLOWED_CONSTRAINT_VERIFIED_FOREIGN_AND_UNAUTHENTICATED_DENIED`,
            )
          }
          if (rule.runtimePrivileges.includes('INSERT')) {
            const candidate = await freshInsertFixture(rule.table, false, actorClass)
            const candidateColumns = columns.filter(
              (column) =>
                column.table === rule.table &&
                !column.generated &&
                !column.identity &&
                column.name in candidate.row,
            )
            const sql = `INSERT INTO ${relation(rule.table)} (${candidateColumns.map((column) => quote(column.name)).join(',')}) VALUES (${candidateColumns.map((_, index) => `$${index + 1}`).join(',')})`
            const parameters = candidateColumns.map((column) =>
              syntheticParameter(column.type, candidate.row[column.name]),
            )
            const countBefore = (
              await seedClient.query<{ count: string }>(
                `SELECT count(*)::text AS count FROM ${relation(rule.table)}`,
              )
            ).rows[0].count
            await scoped(runtimeClient, 'union_eyes_runtime', candidate.party, async () => {
              assert.equal(
                (await runtimeClient.query(sql, parameters)).rowCount,
                1,
                `UE_V2_ACTOR_OWN_INSERT_DENIED:${rule.table}:${actorClass}`,
              )
              await runtimeClient.query('SET CONSTRAINTS ALL IMMEDIATE')
            })
            await assert.rejects(
              scoped(
                runtimeClient,
                'union_eyes_runtime',
                candidate.party,
                () => runtimeClient.query(sql, parameters),
                'bearer',
              ),
              (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
            )
            assert.equal(
              (
                await seedClient.query<{ count: string }>(
                  `SELECT count(*)::text AS count FROM ${relation(rule.table)}`,
                )
              ).rows[0].count,
              countBefore,
              `UE_V2_ACTOR_INSERT_ROLLBACK_RESIDUE:${rule.table}:${actorClass}`,
            )
            await assert.rejects(
              scoped(runtimeClient, 'union_eyes_runtime', 0, () =>
                runtimeClient.query(sql, parameters),
              ),
              (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
            )
            const parentConstraints = new Map<string, ForeignKey[]>()
            for (const fk of foreignKeys.filter((entry) => entry.table === rule.table)) {
              const parent = plan.tables.find((table) => table.name === fk.parent)
              const parentClassification =
                rules.find((entry) => entry.table === fk.parent)?.classification ??
                parent?.authority?.classification
              if (
                fk.parent === 'user_management.users' ||
                OWNERSHIP_PROTECTED_CLASSES.some(
                  (classification) => classification === parentClassification,
                )
              )
                parentConstraints.set(fk.constraint, [
                  ...(parentConstraints.get(fk.constraint) ?? []),
                  fk,
                ])
            }
            for (const [constraint, keys] of parentConstraints) {
              const parentName = keys[0].parent
              if (!cache.has(parentName)) {
                const priorParentSeeds = new Set(cache.keys())
                await seedClient.query('BEGIN')
                try {
                  await seed(parentName)
                  await seedClient.query('SET CONSTRAINTS ALL IMMEDIATE')
                  await seedClient.query('COMMIT')
                } catch (error: unknown) {
                  await seedClient.query('ROLLBACK')
                  for (const name of cache.keys())
                    if (!priorParentSeeds.has(name)) cache.delete(name)
                  throw error
                }
              }
              const parent = cache.get(parentName)?.[0]
              assert(
                parent,
                `UE_V2_ACTOR_FOREIGN_PARENT_FIXTURE_REQUIRED:${rule.table}:${constraint}`,
              )
              const foreign = { ...candidate.row }
              for (const key of keys) foreign[key.column] = parent[key.referenced]
              const foreignColumns = columns.filter(
                (column) =>
                  column.table === rule.table &&
                  !column.generated &&
                  !column.identity &&
                  column.name in foreign,
              )
              assert(
                keys.every((key) => foreignColumns.some((column) => column.name === key.column)),
                `UE_V2_ACTOR_FOREIGN_PARENT_WRITABLE_COLUMNS_REQUIRED:${rule.table}:${constraint}`,
              )
              await assert.rejects(
                scoped(runtimeClient, 'union_eyes_runtime', candidate.party, () =>
                  runtimeClient.query(
                    `INSERT INTO ${relation(rule.table)} (${foreignColumns.map((column) => quote(column.name)).join(',')}) VALUES (${foreignColumns.map((_, index) => `$${index + 1}`).join(',')})`,
                    foreignColumns.map((column) =>
                      syntheticParameter(column.type, foreign[column.name]),
                    ),
                  ),
                ),
                (error: unknown) => refusedByPolicyOrGuard(rule.table, error) ||
                  sourceForeignParentInsertRefused(rule.table, constraint, error),
              )
              cases.push(`${actorClass}:EXISTING_FOREIGN_PARENT_INSERT_DENIED:${constraint}`)
            }
            cases.push(
              `${actorClass}:OWN_INSERT_ALLOWED_CONSTRAINT_VERIFIED_FOREIGN_AND_UNAUTHENTICATED_DENIED`,
            )
          }
          const fixtureColumns = columns.filter(
            (column) =>
              column.table === rule.table &&
              !column.generated &&
              !column.identity &&
              column.name in own.row,
          )
          for (const operation of [
            { privilege: 'SELECT', sql: `SELECT * FROM ${relation(rule.table)}`, parameters: [] },
            {
              privilege: 'UPDATE',
              sql: `UPDATE ${relation(rule.table)} SET ${quote(writable.name)}=$1`,
              parameters: [syntheticParameter(writable.type, own.row[writable.name])],
            },
            { privilege: 'DELETE', sql: `DELETE FROM ${relation(rule.table)}`, parameters: [] },
            {
              privilege: 'INSERT',
              sql: `INSERT INTO ${relation(rule.table)} (${fixtureColumns.map((column) => quote(column.name)).join(',')}) VALUES (${fixtureColumns.map((_, index) => `$${index + 1}`).join(',')})`,
              parameters: fixtureColumns.map((column) =>
                syntheticParameter(column.type, own.row[column.name]),
              ),
            },
          ].filter((operation) => !rule.runtimePrivileges.includes(operation.privilege))) {
            await assert.rejects(
              scoped(runtimeClient, 'union_eyes_runtime', own.party, () =>
                runtimeClient.query(operation.sql, operation.parameters),
              ),
              (error: unknown) => refusedByPolicyOrGuard(rule.table, error),
            )
            cases.push(`${actorClass}:SOURCE_UNAUTHORIZED_${operation.privilege}_DENIED`)
          }
          assert.equal(
            (
              await seedClient.query(`SELECT 1 FROM ${relation(rule.table)} WHERE ctid=$1::tid`, [
                own.row.ue_v2_ctid,
              ])
            ).rowCount,
            1,
            `UE_V2_ACTOR_FIXTURE_ROLLBACK_RESIDUE:${rule.table}:${actorClass}`,
          )
          cases.push(
            `${actorClass}:${mutations.length || rule.runtimePrivileges.includes('INSERT') ? 'FIXTURE_MUTATIONS_ROLLED_BACK' : 'READONLY_OR_DENIED_FIXTURE_RETAINED'}`,
          )
        }
      }
      reports.push({ table: rule.table, status: 'PASS', cases })
    } catch (error: unknown) {
      reports.push({ table: rule.table, status: 'FAIL', cases, failure: failureText(error) })
    }
    yield reports[reports.length - 1]
  }
  for (const target of ['ue_v2_owner', 'union_eyes_system']) {
    await assert.rejects(
      runtimeClient.query(`SET ROLE ${quote(target)}`),
      (error: unknown) => code(error) === '42501',
    )
  }
  // Zero SYSTEM authority is a property of the plan's complete compiled security source. The caller's
  // `rules` may be only the subset it qualifies (the tenant matrix passes RLS_REQUIRED tables), and
  // several zero-SYSTEM tables are CONTAINED_NO_AUTHORITY, so they are never looked up there.
  const planSecurity = compileSecurity(plan).rules
  const zeroSystemReports: {
    table: string
    status: 'PASS' | 'FAIL'
    cases: string[]
    failure?: string
  }[] = []
  for (const table of ZERO_SYSTEM_MUTATION_TABLES) {
    const cases: string[] = []
    try {
      const source = planSecurity.find((rule) => rule.table === table)
      assert(
        source &&
          source.status === 'COMPLETE' &&
          source.systemPrivileges.length === 0 &&
          !source.systemSelectColumns?.length,
        'UE_V2_ZERO_SYSTEM_SOURCE_AUTHORITY_REQUIRED',
      )
      const column = columns.find(
        (column) => column.table === table && !column.generated && !column.identity,
      )
      assert(column, 'UE_V2_ZERO_SYSTEM_PHYSICAL_SOURCE_REQUIRED')
      const before = await runtimeFieldHistory(seedClient, [table])
      for (const [operation, statement] of [
        ['SELECT', `SELECT * FROM ${relation(table)}`],
        ['INSERT', `INSERT INTO ${relation(table)} (${quote(column.name)}) VALUES(NULL)`],
        ['UPDATE', `UPDATE ${relation(table)} SET ${quote(column.name)}=${quote(column.name)}`],
        ['DELETE', `DELETE FROM ${relation(table)}`],
      ]) {
        await assert.rejects(
          scoped(systemClient, 'union_eyes_system', 0, () => systemClient.query(statement)),
          (error: unknown) => code(error) === '42501',
          'UE_V2_EXPLICIT_ZERO_SYSTEM_PERMISSION_DENIAL_REQUIRED',
        )
        assert.deepEqual(
          await runtimeFieldHistory(seedClient, [table]),
          before,
          'UE_V2_ZERO_SYSTEM_DENIAL_HISTORY_CHANGED',
        )
        cases.push(`SYSTEM_SOURCE_UNAUTHORIZED_${operation}_DENIED_WITH_UNCHANGED_HISTORY`)
      }
      zeroSystemReports.push({ table, status: 'PASS', cases })
    } catch (error) {
      zeroSystemReports.push({
        table,
        status: 'FAIL',
        cases,
        failure: code(error)
          ? `ZERO_SYSTEM_DATABASE_FAILURE_${code(error)}`
          : 'ZERO_SYSTEM_ASSERTION_OR_CALLBACK_FAILURE',
      })
    }
  }
  const zeroSystemPassed = zeroSystemReports.every((report) => report.status === 'PASS')
  const qualified = reports.filter((report) => report.status === 'PASS').length
  const actorTables = relevant.filter(
    (rule) =>
      rule.classification !== 'FRAMEWORK_DEDICATED_EXECUTION_CONTEXT' &&
      rule.classification !== 'PLATFORM_METADATA_DEDICATED_EXECUTION_CONTEXT',
  )
  const actorQualified = actorTables.filter((rule) =>
    runtimeActorClassReportComplete(
      rule,
      reports.find((report) => report.table === rule.table),
    ),
  ).length
  return {
    status: qualified === reports.length && zeroSystemPassed ? 'PASS_COMPONENT_MATRIX' : 'FAIL',
    denominator: relevant.length,
    qualified,
    failed: reports.length - qualified,
    reports,
    syntheticOnly: true,
    realLeastPrivilegeLoginUsed: true,
    ...(systemContracts
      ? {
          nativeSystemMutationQualification: {
            result: qualified === relevant.length && zeroSystemPassed ? 'PASS' : 'FAIL',
            sourcePlanDigest: hash(JSON.stringify(plan)),
            contractDigest: hash(JSON.stringify(systemContracts)),
            denominator: relevant.length,
            qualified,
            sourceAuthorizedPrivilegesOnly: true,
            callerContracts: systemContracts,
            actualCallerExecution: 'NOT_PROVEN',
            wholeSecurityQualification: 'NOT_PROVEN',
          },
        }
      : {}),
    nativeActorClassQualification: {
      result: plan.authExecution && actorQualified === actorTables.length ? 'PASS' : 'NOT_PROVEN',
      requiredClasses: ['MEMBER', 'ORG_ADMIN', 'PLATFORM_ADMIN', 'UNAUTHENTICATED'],
      denominator: actorTables.length,
      qualified: actorQualified,
      sourceAuthorizedPrivilegesOnly: true,
      databaseActorBinding: 'LIVE_CANONICAL_USER_MEMBERSHIP_AND_SESSION',
      applicationActorMapping: 'NOT_PROVEN',
    },
    columnComponentProofs,
    sourceCommandFixtureProvenance:sourceFamilies?.provenance,
    zeroSystemAuthorityQualification: {
      result: zeroSystemPassed ? 'PASS' : 'FAIL',
      denominator: ZERO_SYSTEM_MUTATION_TABLES.length,
      qualified: zeroSystemReports.filter((report) => report.status === 'PASS').length,
      reports: zeroSystemReports,
    },
    applicationActorMapping: 'NOT_PROVEN',
    insertAndAllActorClasses: 'NOT_PROVEN',
    wholeSecurityQualification: 'NOT_PROVEN',
  }
  } catch(error) {
    sourceMatrixFailure=error;throw error
  } finally {
    try {if(sourceFamilies)await sourceFamilies.end()}
    catch(cleanup){if(sourceMatrixFailure)throw new AggregateError([sourceMatrixFailure,cleanup],
      'Runtime matrix and source-family connection cleanup failed',{cause:sourceMatrixFailure});throw cleanup}
  }
}

export async function proveRuntimeSecurity(
  ...args: Parameters<typeof iterateRuntimeSecurityReports>
) {
  const iterator = iterateRuntimeSecurityReports(...args)
  let next = await iterator.next()
  while (!next.done) next = await iterator.next()
  return next.value
}
