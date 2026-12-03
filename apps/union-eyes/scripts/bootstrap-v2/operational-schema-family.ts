/** Source-aware public OPS context, deliberately preserving legacy audit_security.audit_logs. */
import { is } from 'drizzle-orm'
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core'
import { ueSupportAccessGrants } from '../../db/schema/domains/infrastructure/support-access'
import { ueOperationalIncidents } from '../../db/schema/domains/infrastructure/operational-controls'
import { ingestionBatches } from '../../db/schema/ingestion-schema'
import {
  alertRules,
  alertExecutions,
  alertTriggerType,
  alertSeverity,
  alertFrequency,
  alertExecutionStatus,
} from '../../db/schema/domains/infrastructure/alerting'
import {
  assertDrizzleFamilyReachability,
  assertDrizzleFamilyForeignKeys,
} from './declared-family-projection'
import type { SourceTable } from './source'
export const OPERATIONAL_POLICY_TABLE_OWNERS = {
  ue_support_access_grants: 'apps/union-eyes/db/schema/domains/infrastructure/support-access.ts',
  ue_operational_incidents:
    'apps/union-eyes/db/schema/domains/infrastructure/operational-controls.ts',
  ingestion_batches: 'apps/union-eyes/db/schema/ingestion-schema.ts',
  alert_rules: 'apps/union-eyes/backend/core/models.py',
  alert_executions: 'apps/union-eyes/backend/core/models.py',
  audit_logs: 'apps/union-eyes/backend/core/models.py',
} as const
export const OPERATIONAL_PUBLIC_DECLARATIONS = [
  ueSupportAccessGrants,
  ueOperationalIncidents,
  ingestionBatches,
  alertRules,
  alertExecutions,
]
// These are application string domains; the Django physical owner is varchar63.
// No enum CHECK/type is manufactured for existing rows, and no target type is learned.
const applicationStringDomains = {
  'alert_rules.trigger_type': alertTriggerType,
  'alert_rules.severity': alertSeverity,
  'alert_rules.frequency': alertFrequency,
  'alert_rules.last_execution_status': alertExecutionStatus,
  'alert_executions.triggered_by': alertTriggerType,
  'alert_executions.status': alertExecutionStatus,
}
const type = (value: string) =>
  value
    .replace(/^varchar/, 'character varying')
    .replace(/^timestamptz$/, 'timestamp with time zone')
export function operationalSchemaFamilyConflicts(
  applicationSchema: Record<string, unknown>,
  tables: readonly SourceTable[],
) {
  const conflicts: Record<string, unknown>[] = []
  for (const [name, owner] of Object.entries(OPERATIONAL_POLICY_TABLE_OWNERS)) {
    const rows = tables.filter((table) => table.name === name)
    if (rows.length !== 1 || rows[0].source !== owner)
      conflicts.push({
        table: name,
        kind: 'CURRENT_SOURCE_OWNER',
        expected: owner,
        actual: rows.map((row) => row.source),
      })
  }
  for (const table of OPERATIONAL_PUBLIC_DECLARATIONS) {
    const config = getTableConfig(table),
      expected = tables.find((row) => row.name === config.name)
    if (config.schema && config.schema !== 'public')
      throw Error('OPS family declarations must be public')
    if (!expected) continue
    for (const name of [
      ...new Set([...expected.columns.map((c) => c.name), ...config.columns.map((c) => c.name)]),
    ].sort()) {
      const physical = expected.columns.find((c) => c.name === name),
        declared = config.columns.find((c) => c.name === name)
      const domain =
        applicationStringDomains[`${config.name}.${name}` as keyof typeof applicationStringDomains]
      const compatibleDomain =
        !!physical &&
        !!declared &&
        !!domain &&
        type(physical.type) === 'character varying(63)' &&
        declared.getSQLType() === domain.enumName &&
        JSON.stringify(declared.enumValues) === JSON.stringify(domain.enumValues)
      if (
        !physical ||
        !declared ||
        physical.notNull !== declared.notNull ||
        (type(physical.type) !== type(declared.getSQLType()) && !compatibleDomain)
      )
        conflicts.push({
          table: config.name,
          kind: 'PUBLIC_COLUMN_CONTRACT',
          column: name,
          physical,
          declared: declared ? { type: declared.getSQLType(), notNull: declared.notNull } : null,
        })
    }
  }
  const publicExports = Object.values(applicationSchema)
    .filter((value) => is(value, PgTable))
    .map((value) => getTableConfig(value as PgTable))
    .filter((config) => (config.schema ?? 'public') === 'public')
  // Existing explicit collector owners need not be renamed into legacy app aliases.
  // A same-name declaration in another schema is a separate physical object.
  for (const name of [
    'ue_support_access_grants',
    'ue_operational_incidents',
    'alert_rules',
    'alert_executions',
  ])
    if (publicExports.filter((config) => config.name === name).length !== 1)
      conflicts.push({ table: name, kind: 'EXACT_PUBLIC_APPLICATION_EXPORT' })
  return conflicts
}
export function assertOperationalSchemaFamily(
  applicationSchema: Record<string, unknown>,
  tables: readonly SourceTable[],
) {
  const conflicts = operationalSchemaFamilyConflicts(applicationSchema, tables)
  if (conflicts.length)
    throw Error('UE_OPERATIONAL_SCHEMA_FAMILY_CONFLICTS:' + JSON.stringify(conflicts))
  assertDrizzleFamilyReachability(
    'operational-incidents',
    [ueOperationalIncidents],
    applicationSchema,
  )
  assertDrizzleFamilyForeignKeys('operational-incidents', [ueOperationalIncidents], tables)
}
