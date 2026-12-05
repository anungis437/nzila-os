/** Governed matters: party-only visibility. No account, case, office, voting or finance authority; no SYSTEM access. */
import { getTableConfig } from 'drizzle-orm/pg-core'
import { governedMatters, governedMatterActs, governedMatterParties } from '../../db/schema/governed-matter-schema'
import type { SourceTable } from './source'

export const GOVERNED_MATTER_STORAGE_VERSION = 'ue-governed-matter-source/1'
export const GOVERNED_MATTER_MODEL_SOURCE = 'apps/union-eyes/backend/auth_core/governed_matter_models.py'
export const GOVERNED_MATTER_DECLARATION_SOURCE = 'apps/union-eyes/db/schema/governed-matter-schema.ts'
export const GOVERNED_MATTER_TABLE_DECLARATIONS = [governedMatters, governedMatterActs, governedMatterParties]
const declarations = GOVERNED_MATTER_TABLE_DECLARATIONS.map(getTableConfig)
const names = new Set(declarations.map((c) => c.name))
const org = "nullif(current_setting('app.current_org_id',true),'')::uuid"
const actor = "nullif(current_setting('app.current_user_id',true),'')"
const live = (rowOrg: string) => `user_management.auth_business_org_authorized(${rowOrg},NULL::text[])`
const same = (a: readonly string[] | string | undefined, b: readonly string[]) =>
  Array.isArray(a) && JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
const normalizedType = (type: string) => (type === 'timestamptz' ? 'timestamp with time zone' : type)

/** The caller's latest roster entry on that matter is a grant. Reads only the caller's own party rows. */
export const liveParty = (matterColumn: string) =>
  `EXISTS(SELECT FROM public.ue_governed_matter_parties p WHERE p.matter_id=${matterColumn} AND p.principal_user_id=${actor} AND p.action='granted' ` +
  `AND NOT EXISTS(SELECT FROM public.ue_governed_matter_parties q WHERE q.matter_id=p.matter_id AND q.principal_user_id=p.principal_user_id AND q.revision>p.revision))`

function validateFamily(tables: readonly SourceTable[]) {
  for (const declaration of declarations) {
    const matches = tables.filter((t) => t.name === declaration.name)
    if (matches.length !== 1) throw new Error(`UE_V2_GOVERNED_MATTER_COMPLETE_FAMILY_REQUIRED:${declaration.name}`)
    const table = matches[0],
      a = table.authority
    if (![GOVERNED_MATTER_MODEL_SOURCE, GOVERNED_MATTER_DECLARATION_SOURCE].includes(table.source))
      throw new Error(`UE_V2_GOVERNED_MATTER_SOURCE_REQUIRED:${table.name}`)
    if (
      table.columns.length !== declaration.columns.length ||
      declaration.columns.some(
        (c) =>
          table.columns.filter(
            (actual) =>
              actual.name === c.name &&
              normalizedType(actual.type) === normalizedType(c.getSQLType()) &&
              actual.notNull === c.notNull,
          ).length !== 1,
      )
    )
      throw new Error(`UE_V2_GOVERNED_MATTER_COLUMNS_REQUIRED:${table.name}`)
    const fks = table.foreignKeys.map((f) => `${f.column}:${f.table}:${f.referencedColumn}`).sort()
    if (JSON.stringify(fks) !== JSON.stringify(['organization_id:organizations:id']))
      throw new Error(`UE_V2_GOVERNED_MATTER_PHYSICAL_FKS_REQUIRED:${table.name}`)
    if (
      !a ||
      a.table !== table.name ||
      a.classification !== 'TENANT_RLS_REQUIRED' ||
      !same(a.requiredRuntimePrivileges, ['SELECT', 'INSERT']) ||
      !same(a.requiredSystemPrivileges, []) ||
      a.invocationAuthority !== 'TENANT_USER' ||
      a.dbExecutionPrincipal !== 'TENANT_RUNTIME'
    )
      throw new Error(`UE_V2_GOVERNED_MATTER_STORAGE_AUTHORITY_REQUIRED:${table.name}`)
  }
}

export function governedMatterPolicy(table: SourceTable, tables: readonly SourceTable[], canonical: boolean) {
  if (!names.has(table.name)) return null
  if (!canonical) throw new Error('UE_V2_GOVERNED_MATTER_CANONICAL_CONTEXT_REQUIRED')
  validateFamily(tables)
  const row = `"${table.name}"`
  const scoped = `${row}."organization_id"=${org} AND ${live(`${row}."organization_id"`)}`
  let predicate: string, writePredicate: string
  if (table.name === 'ue_governed_matter_parties') {
    predicate = `${scoped} AND ${row}."principal_user_id"=${actor}`
    writePredicate = `${scoped} AND ${row}."recorded_by"=${actor}`
  } else if (table.name === 'ue_governed_matters') {
    predicate = `${scoped} AND (${row}."opened_by"=${actor} OR ${liveParty(`${row}."id"`)})`
    writePredicate = `${scoped} AND ${row}."opened_by"=${actor}`
  } else {
    predicate = `${scoped} AND ${liveParty(`${row}."matter_id"`)}`
    writePredicate = `${scoped} AND ${row}."recorded_by"=${actor}`
  }
  return { predicate, writePredicate, parentPurpose: () => null }
}
