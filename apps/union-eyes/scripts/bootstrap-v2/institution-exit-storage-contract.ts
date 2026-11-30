/** A platform target handle is a purpose-bound attribution, never foreign row visibility. */
import { getTableConfig } from 'drizzle-orm/pg-core'
import { institutionExitRequests, institutionExitReceipts } from '../../db/schema/institution-exit-schema'
import { institutionExitMetadataPredicate } from '../../db/auth/institution-exit-guards'
import { assertDrizzleFamilyForeignKeys } from './declared-family-projection'
import type { SourceTable } from './source'
import type { SourceForeignKey } from './foreign-key-groups'

const declarations = [institutionExitRequests, institutionExitReceipts]
export const INSTITUTION_EXIT_DECLARATION_SOURCE = 'apps/union-eyes/db/schema/institution-exit-schema.ts'
const normalizedType = (value: string) => value === 'timestamptz' ? 'timestamp with time zone' : value
function assertFamily(tables: readonly SourceTable[]) {
  for (const declaration of declarations) {
    const config = getTableConfig(declaration), matches = tables.filter(t => t.name === config.name)
    if (matches.length !== 1) throw Error('UE_INSTITUTION_EXIT_COMPLETE_SOURCE_FAMILY_REQUIRED:' + config.name)
    const table = matches[0], a = table.authority
    if (table.source !== INSTITUTION_EXIT_DECLARATION_SOURCE || table.columns.length !== config.columns.length ||
      config.columns.some(column => table.columns.filter(c => c.name === column.name && c.notNull === column.notNull && normalizedType(c.type) === normalizedType(column.getSQLType())).length !== 1))
      throw Error('UE_INSTITUTION_EXIT_EXACT_SOURCE_COLUMNS_REQUIRED:' + config.name)
    const privileges = config.name === 'ue_institution_exit_requests' ? ['INSERT','SELECT','UPDATE'] : ['INSERT','SELECT']
    if (!a || a.classification !== 'USER_RLS_REQUIRED' || JSON.stringify([...(a.requiredRuntimePrivileges ?? [])].sort()) !== JSON.stringify(privileges) ||
      a.requiredSystemPrivileges.length !== 0 || a.invocationAuthority !== 'TENANT_USER' || a.dbExecutionPrincipal !== 'TENANT_RUNTIME')
      throw Error('UE_INSTITUTION_EXIT_REQUESTER_AUTHORITY_REQUIRED:' + config.name)
  }
  assertDrizzleFamilyForeignKeys('institution-exit-metadata', declarations, tables)
  const parent = tables.filter(t => t.name === 'organizations')
  if (parent.length !== 1 || parent[0].authority?.classification !== 'TENANT_RLS_REQUIRED' ||
    !parent[0].columns.some(c => c.name === 'id' && c.type === 'uuid' && c.notNull))
    throw Error('UE_INSTITUTION_EXIT_TYPED_ORGANIZATION_PARENT_REQUIRED')
}

export function institutionExitParentPurpose(
  table: SourceTable,
  fk: SourceForeignKey & { constraintColumns: { column: string; referencedColumn: string }[] },
  tables: readonly SourceTable[],
  canonical: boolean,
): string | null {
  if (table.name !== 'ue_institution_exit_requests' || fk.table !== 'organizations' || fk.column !== 'target_organization_id') return null
  if (!canonical) throw Error('UE_INSTITUTION_EXIT_CANONICAL_SOURCE_REQUIRED')
  assertFamily(tables)
  if (fk.referencedColumn !== 'id' || fk.constraintColumns.length !== 1 ||
    fk.constraintColumns[0].column !== 'target_organization_id' || fk.constraintColumns[0].referencedColumn !== 'id')
    throw Error('UE_INSTITUTION_EXIT_EXACT_TARGET_PARENT_REQUIRED')
  return `("ue_institution_exit_requests"."user_id"=NULLIF(current_setting('app.current_user_id',true),'') AND ${institutionExitMetadataPredicate('"ue_institution_exit_requests"."organization_id"', '"ue_institution_exit_requests"."user_id"', '"ue_institution_exit_requests"."target_organization_id"')})`
}
