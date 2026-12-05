import { compileCurrentReviewVisibilitySql } from '../../db/auth/review-visibility-current'
import { foreignKeyTuplePredicate, groupedForeignKeys } from './foreign-key-groups'
import { ENFORCEMENT_GEOMETRY_OVERRIDES } from '../rls-enforcement/enforcement-geometry-overrides'
import { hash, quote, type SourceTable, type V2Plan } from './source'
import {
  AUTH_BUSINESS_MEMBER_PARENT_PREDICATE,
  AUTH_BUSINESS_ORG_PREDICATE,
  AUTH_BUSINESS_USER_PARENT_PREDICATE,
} from './auth-sql'
import {
  FRAMEWORK_MODEL_OWNERS,
  FRAMEWORK_ROLES,
  PLATFORM_METADATA_MODEL_OWNERS,
} from './framework-contract'
import { RUNTIME_COLUMN_PRIVILEGE_CONTRACTS, SYSTEM_COLUMN_ONLY_READ_CONTRACTS, SYSTEM_COLUMN_READ_CONTRACTS } from './service-column-contracts'
import { assertExternalSyncLogColumnAuthority, EXTERNAL_SYNC_LOG_SYSTEM_READ_COLUMNS } from './external-sync-log-storage-contract'
import { assertCurrentRewardSource } from './rewards-storage-contract'
import { assertCurrentModuleAdmissionSource } from './module-admission-storage-contract'
import { memberLifecyclePolicy } from './member-lifecycle-storage-contract'
import { governedMatterPolicy } from './governed-matter-storage-contract'
import { institutionExitParentPurpose } from './institution-exit-storage-contract'
import { supportGrantSystemReadColumns } from './support-grant-storage-contract'
import { compileBusinessSessionPolicy } from '../../db/auth/business-session-policy'
import { compileContainedParentPolicy, type ContainedParentPolicy } from './contained-parent-policies'

const ref = (table: string) => `public.${quote(table)}`
const org = "nullif(current_setting('app.current_org_id', true), '')"
const user = "nullif(current_setting('app.current_user_id', true), '')"
export const OWNERSHIP_PROTECTED_CLASSES = [
  'TENANT_RLS_REQUIRED',
  'PARENT_OWNED_RLS_REQUIRED',
  'USER_RLS_REQUIRED',
  'MIXED_GLOBAL_TENANT_RLS_REQUIRED',
  'MULTI_PARTY_RLS_REQUIRED',
] as const
export interface SecurityRule {
  table: string
  classification: string
  predicate: string | null
  writePredicate: string | null
  checkPredicate: string | null
  runtimePrivileges: string[]
  runtimeColumnPrivileges?: { privilege: 'SELECT' | 'INSERT'; columns: string[] }[]
  systemPrivileges: string[]
  systemSelectColumns?: string[]
  source: string
  status: 'COMPLETE' | 'DENY_UNRESOLVED'
}

export function compileSecurity(plan: V2Plan) {
  const blockers = [...plan.securityBlockers]
  const statements: string[] = [
    'REVOKE ALL ON SCHEMA public FROM PUBLIC;',
    'GRANT USAGE ON SCHEMA public TO union_eyes_runtime, union_eyes_system;',
    'ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;',
  ]
  const rules: SecurityRule[] = []
  const containedParentPolicies: ContainedParentPolicy[] = []
  const selfReferenceHelpers = new Set<string>()
  const geometry = (table: SourceTable, visited: string[]): string | null => {
    if (visited.includes(table.name)) return null
    const override = ENFORCEMENT_GEOMETRY_OVERRIDES.find((entry) => entry.table === table.name)
    if (table.authority?.classification === 'USER_RLS_REQUIRED') {
      const column =
        override?.kind === 'USER_DIRECT_COLUMN_OVERRIDE' ? override.userColumn : 'user_id'
      if (table.columns.some((entry) => entry.name === column))
        return `${quote(column)}::text = ${user}`
      return null
    }
    if (
      override?.kind === 'EXPLICIT_DIRECT_COLUMN_OVERRIDE' &&
      table.columns.some((column) => column.name === override.orgColumn)
    )
      return `${quote(override.orgColumn)}::text = ${org}`
    if (table.name === 'organizations') return `${quote('id')}::text = ${org}`
    if (table.columns.some((column) => column.name === 'organization_id'))
      return `${quote('organization_id')}::text = ${org}`
    if (table.columns.some((column) => column.name === 'org_id'))
      return `${quote('org_id')}::text = ${org}`
    let parents = table.foreignKeys
    if (
      table.name === 'document_signers' &&
      table.authority?.classification === 'PARENT_OWNED_RLS_REQUIRED'
    ) {
      parents = parents.filter(
        (foreignKey) =>
          foreignKey.column === 'document_id' && foreignKey.table === 'signature_documents',
      )
    }
    if (
      override &&
      ['PARENT', 'TENANT_VIA_PARENT', 'PARENT_VIA_USER'].includes(override.kind) &&
      'fkColumn' in override
    )
      parents = parents.filter((column) => column.column === override.fkColumn)
    const candidates = groupedForeignKeys(parents).flatMap((fk) => {
      const parent = plan.tables.find((entry) => entry.name === fk.table)
      if (!parent || !geometry(parent, [...visited, table.name])) return []
      return [
        `EXISTS (SELECT 1 FROM ${ref(parent.name)} AS v2_parent WHERE ${fk.constraintColumns.map(column => `v2_parent.${quote(column.referencedColumn)} = ${quote(table.name)}.${quote(column.column)}`).join(' AND ')})`,
      ]
    })
    return candidates.length === 1 ? candidates[0] : null
  }
  for (const table of [...plan.tables].sort((a, b) => a.name.localeCompare(b.name))) {
    if (plan.frameworkExecution && PLATFORM_METADATA_MODEL_OWNERS[table.name]) {
      if (table.source !== PLATFORM_METADATA_MODEL_OWNERS[table.name])
        throw new Error(`UE_V2_PLATFORM_METADATA_SOURCE_REQUIRED:${table.name}`)
      const administrator = 'user_management.ue_framework_admin_authorized()'
      statements.push(
        `ALTER TABLE ${ref(table.name)} ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE ${ref(table.name)} FORCE ROW LEVEL SECURITY;`,
        `REVOKE ALL ON TABLE ${ref(table.name)} FROM PUBLIC,union_eyes_runtime,union_eyes_system,${Object.values(FRAMEWORK_ROLES).map(quote).join(',')};`,
        `GRANT SELECT,INSERT,UPDATE,DELETE ON TABLE ${ref(table.name)} TO ${quote(FRAMEWORK_ROLES.admin)};`,
        `CREATE POLICY ue_platform_metadata_admin ON ${ref(table.name)} FOR ALL TO ${quote(FRAMEWORK_ROLES.admin)}
          USING (${administrator}) WITH CHECK (${administrator});`,
      )
      rules.push({
        table: table.name,
        classification: 'PLATFORM_METADATA_DEDICATED_EXECUTION_CONTEXT',
        predicate: administrator,
        writePredicate: administrator,
        checkPredicate: administrator,
        runtimePrivileges: [],
        systemPrivileges: [],
        source: table.source,
        status: 'COMPLETE',
      })
      continue
    }
    if (plan.frameworkExecution && FRAMEWORK_MODEL_OWNERS[table.name]) {
      if (table.source !== FRAMEWORK_MODEL_OWNERS[table.name])
        throw new Error(`UE_V2_FRAMEWORK_CURRENT_MODEL_REQUIRED:${table.name}`)
      statements.push(
        `ALTER TABLE ${ref(table.name)} ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE ${ref(table.name)} FORCE ROW LEVEL SECURITY;`,
        `REVOKE ALL ON TABLE ${ref(table.name)} FROM PUBLIC,union_eyes_runtime,union_eyes_system;`,
      )
      rules.push({
        table: table.name,
        classification: 'FRAMEWORK_DEDICATED_EXECUTION_CONTEXT',
        predicate: null,
        writePredicate: null,
        checkPredicate: null,
        runtimePrivileges: [],
        systemPrivileges: [],
        source: table.source,
        status: 'COMPLETE',
      })
      continue
    }
    if (table.name.startsWith('user_management.')) {
      const name = `${quote('user_management')}.${quote(table.name.slice('user_management.'.length))}`
      statements.push(
        `ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;`,
        `ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;`,
        `REVOKE ALL ON TABLE ${name} FROM PUBLIC, union_eyes_runtime, union_eyes_system;`,
      )
      if (!plan.authExecution)
        blockers.push({
          table: table.name,
          reason:
            'Canonical platform-auth schema is materialized and denied by default. Token-bearer/login/self-service execution context is not yet runtime-qualified; no auth grant inferred from the public-schema registry.',
        })
      rules.push({
        table: table.name,
        classification: plan.authExecution
          ? 'AUTH_DEDICATED_EXECUTION_CONTEXT'
          : 'AUTH_EXECUTION_CONTEXT_UNQUALIFIED',
        predicate: null,
        writePredicate: null,
        checkPredicate: null,
        runtimePrivileges: [],
        systemPrivileges: [],
        source: table.source,
        status: plan.authExecution ? 'COMPLETE' : 'DENY_UNRESOLVED',
      })
      continue
    }
    const authority = table.authority
    const classification = authority?.classification ?? 'UNOWNED_CURRENT_SOURCE'
    let predicate: string | null = null
    let writePredicate: string | null = null
    let complete =
      Boolean(authority) &&
      authority?.requiredRuntimePrivileges !== 'TBD' &&
      authority?.requiredSystemPrivileges !== 'TBD'
    const runtimePrivileges =
      authority?.requiredRuntimePrivileges === 'TBD'
        ? []
        : [...(authority?.requiredRuntimePrivileges ?? [])]
    const systemPrivileges =
      authority?.requiredSystemPrivileges === 'TBD'
        ? []
        : [...(authority?.requiredSystemPrivileges ?? [])]
    const lifecycleProjection = memberLifecyclePolicy(table, plan.tables, Boolean(plan.authExecution))
      ?? governedMatterPolicy(table, plan.tables, Boolean(plan.authExecution))
    const syncLogProjection=assertExternalSyncLogColumnAuthority(table,runtimePrivileges,systemPrivileges)
    const supportMetadataColumns=supportGrantSystemReadColumns(table)
    const runtimeColumnContract = RUNTIME_COLUMN_PRIVILEGE_CONTRACTS[table.name]
    const systemColumnContract = SYSTEM_COLUMN_ONLY_READ_CONTRACTS[table.name]
    if (runtimeColumnContract || systemColumnContract) {
      if (!assertCurrentRewardSource(table) && !assertCurrentModuleAdmissionSource(table))
        throw new Error(`UE_V2_RUNTIME_COLUMN_SOURCE_REQUIRED:${table.name}`)
      if (runtimeColumnContract && (systemPrivileges.length || runtimePrivileges.some(privilege =>
        privilege !== 'SELECT' && !(privilege === 'INSERT' && runtimeColumnContract.insert))))
        throw new Error(`UE_V2_REWARDS_RUNTIME_COLUMN_AUTHORITY_REQUIRED:${table.name}`)
      if (systemColumnContract && (runtimePrivileges.length || systemPrivileges.some(privilege => privilege !== 'SELECT')))
        throw new Error(`UE_V2_REWARDS_SIGNATURE_COLUMN_AUTHORITY_REQUIRED:${table.name}`)
    }
    const runtimeColumnPrivileges: NonNullable<SecurityRule['runtimeColumnPrivileges']> = runtimeColumnContract
      ? [
          ...(runtimePrivileges.includes('SELECT') ? [{ privilege: 'SELECT' as const, columns: [...runtimeColumnContract.select] }] : []),
          ...(runtimePrivileges.includes('INSERT') && runtimeColumnContract.insert ? [{ privilege: 'INSERT' as const, columns: [...runtimeColumnContract.insert] }] : []),
        ] : []
    const runtimeTablePrivileges = runtimePrivileges.filter(privilege => !runtimeColumnPrivileges.some(contract => contract.privilege === privilege))
    const systemTablePrivileges = systemColumnContract || syncLogProjection || supportMetadataColumns ? systemPrivileges.filter(privilege => privilege !== 'SELECT') : systemPrivileges
    const columnReadContract = SYSTEM_COLUMN_READ_CONTRACTS.find(
      (entry) => entry.table === table.name,
    )
    const systemSelectColumns = supportMetadataColumns ? [...supportMetadataColumns] : syncLogProjection ? [...EXTERNAL_SYNC_LOG_SYSTEM_READ_COLUMNS] : systemColumnContract && systemPrivileges.includes('SELECT')
      ? [...systemColumnContract]
      : columnReadContract &&
      systemPrivileges.some((privilege) => privilege === 'INSERT' || privilege === 'UPDATE') &&
      !systemPrivileges.includes('SELECT')
        ? [...columnReadContract.columns]
        : []
    if (runtimeColumnPrivileges.some(contract => contract.columns.some(name => !table.columns.some(column => column.name === name))))
      throw new Error(`UE_V2_RUNTIME_SOURCE_COLUMN_REQUIRED:${table.name}`)
    if (systemSelectColumns.some((name) => !table.columns.some((column) => column.name === name)))
      throw new Error(`UE_V2_SYSTEM_PREDICATE_COLUMN_REQUIRED:${table.name}`)
    if (lifecycleProjection) {
      predicate = lifecycleProjection.predicate
      writePredicate = lifecycleProjection.writePredicate
    } else if (
      ['TENANT_RLS_REQUIRED', 'PARENT_OWNED_RLS_REQUIRED', 'USER_RLS_REQUIRED'].includes(
        classification,
      )
    ) {
      predicate = geometry(table, [])
      writePredicate = predicate
      if (!predicate) complete = false
    } else if (classification === 'MIXED_GLOBAL_TENANT_RLS_REQUIRED') {
      if (table.columns.some((column) => column.name === 'organization_id')) {
        writePredicate = `${quote('organization_id')}::text = ${org}`
        predicate = `(${quote('organization_id')} IS NULL OR ${writePredicate})`
      } else complete = false
    } else if (classification === 'MULTI_PARTY_RLS_REQUIRED') {
      const override = ENFORCEMENT_GEOMETRY_OVERRIDES.find((entry) => entry.table === table.name)
      const organizationParents = table.foreignKeys.filter(
        (foreignKey) =>
          foreignKey.table === 'organizations' &&
          foreignKey.referencedColumn === 'id' &&
          table.columns.some(
            (column) => column.name === foreignKey.column && column.type === 'uuid',
          ),
      )
      if (
        override?.kind === 'MULTI_PARTY' &&
        [override.orgColumnA, override.orgColumnB].every((name) =>
          table.columns.some((column) => column.name === name),
        )
      ) {
        predicate = `(${quote(override.orgColumnA)}::text = ${org} OR ${quote(override.orgColumnB)}::text = ${org})`
        if (runtimePrivileges.some((privilege) => privilege !== 'SELECT')) complete = false
      } else if (
        override?.kind === 'SHARED_LIBRARY_ROOT' &&
        [override.orgColumn, override.sharingLevelColumn, override.sharedWithColumn].every((name) =>
          table.columns.some((column) => column.name === name),
        )
      ) {
        writePredicate = `${quote(override.orgColumn)}::text = ${org}`
        predicate = `(${writePredicate} OR ${org} = ANY(${quote(override.sharedWithColumn)}::text[]) OR ${quote(override.sharingLevelColumn)} = 'public')`
      } else if (
        override?.kind === 'SHARED_LIBRARY_CHILD' &&
        table.columns.some((column) => column.name === override.fkColumn) &&
        plan.tables.some((parent) => parent.name === 'shared_clause_library')
      ) {
        const match = `v2_parent.id = ${quote(table.name)}.${quote(override.fkColumn)}`
        predicate = `EXISTS (SELECT 1 FROM public.shared_clause_library v2_parent WHERE ${match})`
        writePredicate = `EXISTS (SELECT 1 FROM public.shared_clause_library v2_parent WHERE ${match} AND v2_parent.source_organization_id::text = ${org})`
      } else if (
        organizationParents.length === 2 &&
        new Set(organizationParents.map((foreignKey) => foreignKey.column)).size === 2 &&
        runtimePrivileges.every((privilege) => privilege === 'SELECT')
      ) {
        predicate = `(${organizationParents.map((foreignKey) => `${quote(foreignKey.column)}::text = ${org}`).join(' OR ')})`
      } else complete = false
    } else if (
      classification === 'GLOBAL_REFERENCE_DATA' ||
      classification === 'APP_SCOPED_NON_SENSITIVE'
    ) {
      predicate = 'true'
      writePredicate = 'true'
    } else if (
      !['SYSTEM_ONLY', 'LATENT_UNREACHABLE', 'CONTAINED_NO_AUTHORITY'].includes(classification)
    )
      complete = false
    if (
      runtimePrivileges.some((privilege) => (privilege === 'SELECT' ? !predicate : !writePredicate))
    )
      complete = false
    const containedParentChecks = groupedForeignKeys(table.foreignKeys).flatMap((foreignKey) => {
      const parent = plan.tables.find((entry) => entry.name === foreignKey.table)
      if (parent?.authority?.classification !== 'CONTAINED_NO_AUTHORITY') return []
      for (const part of foreignKey.constraintColumns) {
        const column = table.columns.find((entry) => entry.name === part.column)
        if (!column || typeof column.notNull !== 'boolean')
          throw new Error(`UE_V2_CONTAINED_PARENT_COLUMN_REQUIRED:${table.name}:${part.column}`)
        if (!parent.columns.some((entry) => entry.name === part.referencedColumn))
          throw new Error(`UE_V2_CONTAINED_PARENT_KEY_REQUIRED:${parent.name}:${part.referencedColumn}`)
      }
      // A contained parent has no ordinary or system visibility. Retaining a
      // physical FK does not authorize associating a new child with that row.
      return [foreignKey.constraintColumns.every(part => table.columns.find(column => column.name === part.column)?.notNull)
        ? 'false' : '(' + foreignKey.constraintColumns.filter(part => !table.columns.find(column => column.name === part.column)?.notNull).map(part => `${quote(part.column)} IS NULL`).join(' OR ') + ')']
    })
    let checkPredicate = writePredicate
    if (complete && checkPredicate) {
      const parentChecks = groupedForeignKeys(table.foreignKeys).flatMap((foreignKey) => {
        const lifecycleParentPurpose = lifecycleProjection?.parentPurpose(foreignKey)
        if (lifecycleParentPurpose) return [lifecycleParentPurpose]
        const exitMetadataPurpose = institutionExitParentPurpose(table, foreignKey, plan.tables, Boolean(plan.authExecution))
        if (exitMetadataPurpose) return [exitMetadataPurpose]
        if (foreignKey.constraintColumns.length > 1 && (foreignKey.table === 'user_management.users'
          || (table.name === 'correspondence' && foreignKey.table === 'profiles'))) {
          throw new Error(`UE_V2_AUTH_PARENT_TUPLE_SEMANTICS_REQUIRED:${table.name}:${foreignKey.table}`)
        }
        // These are participant attributions, not access to another person's
        // private profile. The FK still requires the contact anchor to exist;
        // canonical membership proves the referenced participant is active in
        // this organization without granting SELECT on their private profile.
        if (plan.authExecution && table.name === 'correspondence' && foreignKey.table === 'profiles'
          && foreignKey.referencedColumn === 'user_id'
          && ['drafted_by','assigned_signer_id','approved_by','signed_by','dispatched_by'].includes(foreignKey.column)) {
          return [`(${quote(foreignKey.column)} IS NULL OR ${AUTH_BUSINESS_MEMBER_PARENT_PREDICATE}(${quote(foreignKey.column)}::text, (${org})::uuid))`]
        }
        if (
          plan.authExecution &&
          foreignKey.table === 'user_management.users' &&
          foreignKey.referencedColumn === 'user_id'
        ) {
          const ownUser = table.name === 'ai_usage_metrics' && foreignKey.column === 'user_id'
          const memberAttribution =
            (table.name === 'insight_recommendations' &&
              ['acknowledged_by', 'dismissed_by'].includes(foreignKey.column)) ||
            (table.name === 'kpi_configurations' && foreignKey.column === 'created_by')
          if (!ownUser && !memberAttribution)
            throw new Error(
              `UE_V2_AUTH_PARENT_SEMANTICS_REQUIRED:${table.name}:${foreignKey.column}`,
            )
          const helper = ownUser
            ? AUTH_BUSINESS_USER_PARENT_PREDICATE
            : AUTH_BUSINESS_MEMBER_PARENT_PREDICATE
          return [
            `(${quote(foreignKey.column)} IS NULL OR ${helper}(${quote(foreignKey.column)}::text, (${org})::uuid))`,
          ]
        }
        const parent = plan.tables.find((entry) => entry.name === foreignKey.table)
        if (
          !parent ||
          !OWNERSHIP_PROTECTED_CLASSES.some(
            (classification) => classification === parent.authority?.classification,
          )
        )
          return []
        if (foreignKey.constraintColumns.length > 1) {
          for (const part of foreignKey.constraintColumns) {
            if (!table.columns.some(column => column.name === part.column)
              || !parent.columns.some(column => column.name === part.referencedColumn)) {
              throw new Error(`UE_V2_FOREIGN_KEY_TUPLE_COLUMN_REQUIRED:${table.name}:${part.column}`)
            }
          }
          if (parent.name === table.name) {
            const parts = foreignKey.constraintColumns
            const helper = `ue_v2_visible_parent_${hash(JSON.stringify([parent.name, parts])).slice(0, 16)}`
            const types = parts.map(part => parent.columns.find(column => column.name === part.referencedColumn)!.type)
            if (!selfReferenceHelpers.has(helper)) {
              // Keep the query behind the same invoker boundary as scalar self parents:
              // an UPDATE policy must not recursively expand its own SELECT scan.
              const parameters = types.map((type, index) => `parent_key_${index} ${type}`).join(', ')
              const matching = parts.map((part, index) => `v2_parent.${quote(part.referencedColumn)} = parent_key_${index}`).join(' AND ')
              statements.push(
                `CREATE FUNCTION public.${quote(helper)}(${parameters}) RETURNS boolean LANGUAGE plpgsql STABLE STRICT SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $ue_v2$ BEGIN RETURN EXISTS (SELECT 1 FROM ${ref(parent.name)} v2_parent WHERE ${matching}); END $ue_v2$;`,
                `REVOKE ALL ON FUNCTION public.${quote(helper)}(${types.join(', ')}) FROM PUBLIC, union_eyes_system;`,
                `GRANT EXECUTE ON FUNCTION public.${quote(helper)}(${types.join(', ')}) TO union_eyes_runtime;`,
              )
              selfReferenceHelpers.add(helper)
            }
            return ['(' + parts.map(part => `${quote(part.column)} IS NULL`).join(' OR ') +
              ` OR public.${quote(helper)}(${parts.map(part => quote(part.column)).join(', ')}))`]
          }
          return [foreignKeyTuplePredicate(table.name, foreignKey, quote, ref)]
        }
        if (parent.name === table.name) {
          const helper = `ue_v2_visible_parent_${hash(`${parent.name}:${foreignKey.referencedColumn}`).slice(0, 16)}`
          const key = parent.columns.find((column) => column.name === foreignKey.referencedColumn)
          if (!key) throw new Error(`UE_V2_SELF_REFERENCE_KEY_REQUIRED:${table.name}`)
          if (!selfReferenceHelpers.has(helper)) {
            // A separate invoker query avoids recursive UPDATE policy expansion without bypassing SELECT RLS.
            statements.push(
              `CREATE FUNCTION public.${quote(helper)}(parent_key ${key.type}) RETURNS boolean LANGUAGE plpgsql STABLE STRICT SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $ue_v2$ BEGIN RETURN EXISTS (SELECT 1 FROM ${ref(parent.name)} v2_parent WHERE v2_parent.${quote(foreignKey.referencedColumn)} = parent_key); END $ue_v2$;`,
              `REVOKE ALL ON FUNCTION public.${quote(helper)}(${key.type}) FROM PUBLIC, union_eyes_system;`,
              `GRANT EXECUTE ON FUNCTION public.${quote(helper)}(${key.type}) TO union_eyes_runtime;`,
            )
            selfReferenceHelpers.add(helper)
          }
          return [
            `(${quote(foreignKey.column)} IS NULL OR public.${quote(helper)}(${quote(foreignKey.column)}))`,
          ]
        }
        return [
          `(${quote(foreignKey.column)} IS NULL OR EXISTS (SELECT 1 FROM ${ref(parent.name)} v2_fk WHERE v2_fk.${quote(foreignKey.referencedColumn)} = ${quote(table.name)}.${quote(foreignKey.column)}))`,
        ]
      })
      // grievances.represented_member_user_id references user_management.users through a physical
      // guard (case-scope-physical-guards.ts), not a source-declared FK, so the loop above never sees
      // it. Existence alone let a grievance name a member of another organization; the represented
      // member must be an active member of the row's own organization.
      const guardDeclaredMemberAttributions =
        plan.authExecution && table.name === 'grievances'
          ? [
              `("represented_member_user_id" IS NULL OR ${AUTH_BUSINESS_MEMBER_PARENT_PREDICATE}("represented_member_user_id"::text, (${org})::uuid))`,
            ]
          : []
      const allParentChecks = [...parentChecks, ...guardDeclaredMemberAttributions, ...containedParentChecks]
      if (allParentChecks.length)
        checkPredicate = `(${checkPredicate}) AND ${allParentChecks.join(' AND ')}`
    }
    statements.push(
      `ALTER TABLE ${ref(table.name)} ENABLE ROW LEVEL SECURITY;`,
      `ALTER TABLE ${ref(table.name)} FORCE ROW LEVEL SECURITY;`,
      `REVOKE ALL ON TABLE ${ref(table.name)} FROM PUBLIC, union_eyes_runtime, union_eyes_system;`,
    )
    // A table REVOKE does not remove old per-column ACLs. Explicitly reset the
    // current reviewed reward columns before their bounded projections. The
    // legacy installer additionally quarantines all physical retained columns.
    if (assertCurrentRewardSource(table) || assertCurrentModuleAdmissionSource(table) || syncLogProjection)
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'REFERENCES'])
        statements.push(`REVOKE ${privilege} (${table.columns.map(column => quote(column.name)).join(', ')}) ON TABLE ${ref(table.name)} FROM PUBLIC, union_eyes_runtime, union_eyes_system;`)
    if (!complete) {
      blockers.push({
        table: table.name,
        reason: `Current-source security authority/geometry incomplete:${classification}; no runtime/system grants issued.`,
      })
    } else {
      for (const privilege of runtimePrivileges) {
        if (!predicate) {
          blockers.push({
            table: table.name,
            reason: `Runtime ${privilege} has no approved predicate:${classification}`,
          })
          complete = false
          break
        }
        const using = privilege === 'SELECT' ? predicate : writePredicate
        if (!using) throw new Error(`UE_V2_WRITE_PREDICATE_REQUIRED:${table.name}`)
        const authenticated = plan.authExecution
          ? // Session-only inputs: one evaluation per statement (InitPlan), not per row.
            `(SELECT ${AUTH_BUSINESS_ORG_PREDICATE}((${org})::uuid))`
          : `${user} IS NOT NULL`
        const guard = `(${authenticated} AND (${using}))`
        const checkGuard = `(${authenticated} AND (${checkPredicate}))`
        const columnGrant = runtimeColumnPrivileges.find(contract => contract.privilege === privilege)
        statements.push(
          `GRANT ${privilege}${columnGrant ? ` (${columnGrant.columns.map(quote).join(', ')})` : ''} ON TABLE ${ref(table.name)} TO union_eyes_runtime;`,
          `CREATE POLICY ${quote(`ue_v2_${privilege.toLowerCase()}`)} ON ${ref(table.name)} FOR ${privilege} TO union_eyes_runtime ${privilege === 'INSERT' ? `WITH CHECK (${checkGuard})` : privilege === 'UPDATE' ? `USING (${guard}) WITH CHECK (${checkGuard})` : `USING (${guard})`};`,
        )
      }
      if (systemPrivileges.length) {
        const systemCheck = containedParentChecks.length ? containedParentChecks.join(' AND ') : 'true'
        if (systemTablePrivileges.length)
          statements.push(`GRANT ${systemTablePrivileges.join(', ')} ON TABLE ${ref(table.name)} TO union_eyes_system;`)
        for (const privilege of systemPrivileges)
          statements.push(
            `CREATE POLICY ${quote(`ue_v2_system_${privilege.toLowerCase()}`)} ON ${ref(table.name)} FOR ${privilege} TO union_eyes_system ${privilege === 'INSERT' ? `WITH CHECK (${systemCheck})` : privilege === 'UPDATE' ? `USING (true) WITH CHECK (${systemCheck})` : 'USING (true)'};`,
          )
        if (systemSelectColumns.length) {
          statements.push(`GRANT SELECT (${systemSelectColumns.map(quote).join(', ')}) ON TABLE ${ref(table.name)} TO union_eyes_system;`)
          if (!systemPrivileges.includes('SELECT')) statements.push(`CREATE POLICY ue_v2_system_predicate_select ON ${ref(table.name)} FOR SELECT TO union_eyes_system USING (true);`)
        }
      }
      if (containedParentChecks.length && complete) {
        for (const command of ['INSERT', 'UPDATE'] as const) {
          const roles: ContainedParentPolicy['roles'] = []
          if (runtimePrivileges.includes(command)) roles.push('union_eyes_runtime')
          if (systemPrivileges.includes(command)) roles.push('union_eyes_system')
          if (!roles.length) continue
          const spec: ContainedParentPolicy = {
            schema: 'public', table: table.name,
            name: `ue_v2_contained_parent_${command.toLowerCase()}`, command,
            permissive: false, roles, using: command === 'UPDATE' ? 'true' : null,
            predicate: [...new Set(containedParentChecks)].join(' AND '),
          }
          containedParentPolicies.push(spec)
          statements.push(compileContainedParentPolicy(spec))
        }
      }
      if (plan.authExecution && complete && runtimePrivileges.length) statements.push(compileBusinessSessionPolicy(table.name))
    }
    rules.push({
      table: table.name,
      classification,
      predicate,
      writePredicate,
      checkPredicate,
      runtimePrivileges: complete ? runtimeTablePrivileges : [],
      ...(runtimeColumnPrivileges.length ? { runtimeColumnPrivileges: complete ? runtimeColumnPrivileges : [] } : {}),
      systemPrivileges: complete ? systemTablePrivileges : [],
      ...(systemSelectColumns.length
        ? { systemSelectColumns: complete ? systemSelectColumns : [] }
        : {}),
      source: authority?.reason ?? 'No security authority; denied rather than inferred.',
      status: complete ? 'COMPLETE' : 'DENY_UNRESOLVED',
    })
  }
  const reviewVisibility = compileCurrentReviewVisibilitySql(plan.tables)
  if (reviewVisibility) statements.push(reviewVisibility)
  return { rules, statements, blockers, containedParentPolicies }
}
