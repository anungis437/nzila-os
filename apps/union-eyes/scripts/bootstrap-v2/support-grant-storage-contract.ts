/** Final SYSTEM metadata projection is narrower than the tenant lifecycle writer. */
import { getTableConfig } from 'drizzle-orm/pg-core'
import { ueSupportAccessGrants } from '../../db/schema/domains/infrastructure/support-access'
import { SUPPORT_GRANT_READ_COLUMNS } from '../../db/auth/support-grant-storage'
import type { SourceTable } from './source'
const normalized = (value: string) => value.replace(/^varchar/, 'character varying').replace(/^timestamptz$/, 'timestamp with time zone')

export function supportGrantSystemReadColumns(table: SourceTable): readonly string[] | null {
  if (table.name !== 'ue_support_access_grants') return null
  const config = getTableConfig(ueSupportAccessGrants), a = table.authority
  if (table.source !== 'apps/union-eyes/db/schema/domains/infrastructure/support-access.ts' || table.columns.length !== config.columns.length ||
    config.columns.some(c => table.columns.filter(actual => actual.name === c.name && actual.notNull === c.notNull && normalized(actual.type) === normalized(c.getSQLType())).length !== 1) ||
    !a || a.classification !== 'TENANT_RLS_REQUIRED' || a.invocationAuthority !== 'MIXED' || a.dbExecutionPrincipal !== 'MIXED' ||
    JSON.stringify([...a.requiredRuntimePrivileges].sort()) !== JSON.stringify(['INSERT','SELECT','UPDATE']) ||
    JSON.stringify(a.requiredSystemPrivileges) !== JSON.stringify(['SELECT']) ||
    SUPPORT_GRANT_READ_COLUMNS.some(name => !table.columns.some(c => c.name === name)))
    throw Error('UE_SUPPORT_GRANT_EXACT_SOURCE_METADATA_PROJECTION_REQUIRED')
  return SUPPORT_GRANT_READ_COLUMNS
}
