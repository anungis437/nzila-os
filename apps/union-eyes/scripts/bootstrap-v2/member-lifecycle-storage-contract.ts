/** Exact prospective documentary membership purpose. No account/case/office authority or general multi-party exception. */
import { getTableConfig } from 'drizzle-orm/pg-core'
import {
  memberLifecycleEvents,
  memberTransferEvents,
  memberIdentityReviewEvents,
} from '../../db/schema/member-lifecycle-schema'
import type { SourceTable } from './source'
import type { SourceForeignKey } from './foreign-key-groups'
export const MEMBER_LIFECYCLE_STORAGE_VERSION = 'ue-member-lifecycle-source/1'
export const MEMBER_LIFECYCLE_MODEL_SOURCE =
  'apps/union-eyes/backend/auth_core/member_lifecycle_models.py'
export const MEMBER_LIFECYCLE_DECLARATION_SOURCE =
  'apps/union-eyes/db/schema/member-lifecycle-schema.ts'
export const MEMBER_LIFECYCLE_TABLE_DECLARATIONS = [memberLifecycleEvents, memberTransferEvents, memberIdentityReviewEvents]
const declarations = MEMBER_LIFECYCLE_TABLE_DECLARATIONS.map(getTableConfig)
const names = new Set(declarations.map((c) => c.name))
const transferName = 'ue_member_transfer_events'
const org = "nullif(current_setting('app.current_org_id',true),'')::uuid"
const actor = "nullif(current_setting('app.current_user_id',true),'')"
const admin = (rowOrg: string) =>
  `user_management.auth_business_org_authorized(${rowOrg},ARRAY['admin']::text[])`
const live = (rowOrg: string) =>
  `user_management.auth_business_org_authorized(${rowOrg},NULL::text[])`
// Exact reviewed import contract, independently checked against immutable0079 and the live source role declaration.
const importRoles =
  "ARRAY['admin','president','vice_president','secretary_treasurer','chief_steward','officer','steward','executive','ceo','governance']::text[]"
const same = (a: readonly string[] | string | undefined, b: readonly string[]) =>
  Array.isArray(a) && JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
const normalizedType = (type: string) =>
  type === 'timestamptz' ? 'timestamp with time zone' : type
function validateFamily(tables: readonly SourceTable[]) {
  for (const declaration of declarations) {
    const matches = tables.filter((t) => t.name === declaration.name)
    if (matches.length !== 1)
      throw new Error(`UE_V2_MEMBER_LIFECYCLE_COMPLETE_FAMILY_REQUIRED:${declaration.name}`)
    const table = matches[0],
      a = table.authority
    if (
      ![MEMBER_LIFECYCLE_MODEL_SOURCE, MEMBER_LIFECYCLE_DECLARATION_SOURCE].includes(table.source)
    )
      throw new Error(`UE_V2_MEMBER_LIFECYCLE_SOURCE_REQUIRED:${table.name}`)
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
      throw new Error(`UE_V2_MEMBER_LIFECYCLE_COLUMNS_REQUIRED:${table.name}`)
    const expectedFks = declaration.foreignKeys
      .map((f) => {
        const r = f.reference()
        return `${r.columns[0].name}:organizations:${r.foreignColumns[0].name}`
      })
      .sort()
    const actualFks = table.foreignKeys
      .map((f) => {
        if (
          f.constraintColumns &&
          (f.constraintColumns.length !== 1 ||
            f.constraintColumns[0].column !== f.column ||
            f.constraintColumns[0].referencedColumn !== f.referencedColumn)
        )
          throw new Error(`UE_V2_MEMBER_LIFECYCLE_SCALAR_FK_REQUIRED:${table.name}`)
        return `${f.column}:${f.table}:${f.referencedColumn}`
      })
      .sort()
    if (JSON.stringify(actualFks) !== JSON.stringify(expectedFks))
      throw new Error(`UE_V2_MEMBER_LIFECYCLE_PHYSICAL_FKS_REQUIRED:${table.name}`)
    if (
      !a ||
      a.table !== table.name ||
      a.classification !==
        (table.name === transferName ? 'MULTI_PARTY_RLS_REQUIRED' : 'TENANT_RLS_REQUIRED') ||
      !same(a.requiredRuntimePrivileges, ['SELECT', 'INSERT']) ||
      !same(a.requiredSystemPrivileges, []) ||
      a.invocationAuthority !== 'TENANT_USER' ||
      a.dbExecutionPrincipal !== 'TENANT_RUNTIME'
    )
      throw new Error(`UE_V2_MEMBER_LIFECYCLE_STORAGE_AUTHORITY_REQUIRED:${table.name}`)
  }
  const parents = tables.filter((t) => t.name === 'organizations')
  if (
    parents.length !== 1 ||
    parents[0].authority?.classification !== 'TENANT_RLS_REQUIRED' ||
    ![
      'apps/union-eyes/backend/auth_core/models.py',
      'apps/union-eyes/db/schema-organizations.ts',
    ].includes(parents[0].source) ||
    !parents[0].columns.some((c) => c.name === 'id' && c.type === 'uuid' && c.notNull)
  )
    throw new Error('UE_V2_MEMBER_LIFECYCLE_ORGANIZATION_PARENT_REQUIRED')
}
export function memberLifecyclePolicy(
  table: SourceTable,
  tables: readonly SourceTable[],
  canonical: boolean,
) {
  if (!names.has(table.name)) return null
  if (!canonical) throw new Error('UE_V2_MEMBER_LIFECYCLE_CANONICAL_CONTEXT_REQUIRED')
  validateFamily(tables)
  const rowOrg = `"${table.name}"."organization_id"`,
    member = `"${table.name}"."member_user_id"`
  let predicate: string, writePredicate: string
  if (table.name === 'ue_member_lifecycle_events') {
    predicate = `${rowOrg}=${org} AND ${live(rowOrg)} AND (${member}=${actor} OR ${admin(rowOrg)})`
    writePredicate = `${rowOrg}=${org} AND ${admin(rowOrg)}`
  } else if (table.name === transferName) {
    const source = '"ue_member_transfer_events"."source_organization_id"',
      destination = '"ue_member_transfer_events"."destination_organization_id"',
      action = '"ue_member_transfer_events"."action"'
    predicate = `${org} IN(${source},${destination}) AND ${live(org)} AND (${member}=${actor} OR ${admin(org)})`
    // The immutable source guard additionally proves prior state, both approvals, actual destination onboarding and mandatory audit.
    writePredicate = `(${predicate}) AND ((${org}=${source} AND ${admin(org)} AND ${action} IN('requested','source_reviewed','resolved','cancelled')) OR (${org}=${destination} AND ${admin(org)} AND ${action} IN('destination_confirmed','completed')) OR (${action} IN('disputed','appealed') AND (${member}=${actor} OR ${admin(org)})))`
  } else {
    const row = '"ue_member_identity_review_events"'
    const importActor = `${live(rowOrg)} AND EXISTS(SELECT FROM user_management.ue_authority_membership_rows(${rowOrg},ARRAY[${actor}]) import_actor WHERE import_actor.user_id=${actor} AND import_actor.organization_id=${rowOrg} AND import_actor.member_active AND import_actor.user_active AND import_actor.lifecycle_state='active' AND lower(import_actor.role)=ANY(${importRoles}))`
    const importOwn = `${row}."origin"='import' AND ${row}."recorded_by"=${actor} AND (${importActor})`
    predicate = `${rowOrg}=${org} AND (${admin(rowOrg)} OR (${importOwn}))`
    writePredicate = `${rowOrg}=${org} AND (${admin(rowOrg)} OR (${importOwn} AND ${row}."status"='opened' AND ${row}."revision"=1))`
  }
  return {
    predicate,
    writePredicate,
    /** A source/destination event attributes an organization, not authority to read that organization's private row.
     * Exact scalar physical FKs remain in DDL. Reusing this actor/side/action purpose replaces only their SELECT-based
     * visibility check; all unrelated, contained and composite parents retain the existing compiler rules. */
    parentPurpose(
      fk: SourceForeignKey & { constraintColumns: { column: string; referencedColumn: string }[] },
    ) {
      if (
        table.name !== transferName ||
        fk.table !== 'organizations' ||
        fk.referencedColumn !== 'id' ||
        fk.constraintColumns.length !== 1 ||
        !['source_organization_id', 'destination_organization_id'].includes(fk.column)
      )
        return null
      return `(${writePredicate})`
    },
  }
}
