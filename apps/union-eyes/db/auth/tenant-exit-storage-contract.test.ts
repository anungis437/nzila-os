/** Descriptor boundary tests only; the independently published PG16 policy context remains required. */
import { expect, it } from 'vitest'
import {
  tenantExitStorageViolations,
  TENANT_EXIT_STORAGE_SCOPE,
  compileTenantExitStorageSql,
} from './tenant-exit-storage-contract'
import type { CurrentPolicyDescriptor } from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
const policies: CurrentPolicyDescriptor[] = TENANT_EXIT_STORAGE_SCOPE.map((table) => ({
  schema: 'public',
  table: table.split('.')[1],
  name: 'fixture_declared_requester_boundary',
  command: '*',
  permissive: false,
  roles: ['union_eyes_runtime'],
  using: 'fixture exact requester',
  check: 'fixture exact requester',
}))
const context = {
  functions: [],
  requiredPhysicalTriggers: [],
  policyTables: [...TENANT_EXIT_STORAGE_SCOPE],
  policies,
}
const rows = () =>
  policies.map((policy) => ({
    name: policy.table,
    owner: 'ue_v2_owner',
    rowSecurity: true,
    forceRowSecurity: true,
    columnAcl: [],
    policies: [{ ...policy }],
    acl: [
      ...['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'].map(
        (privilege) => ({
          role: 'ue_v2_owner',
          grantor: 'ue_v2_owner',
          privilege,
          grantable: false,
        }),
      ),
      ...(policy.table === 'ue_tenant_exit_requests'
        ? ['SELECT', 'INSERT', 'UPDATE']
        : ['SELECT', 'INSERT']
      ).map((privilege) => ({
        role: 'union_eyes_runtime',
        grantor: 'ue_v2_owner',
        privilege,
        grantable: false,
      })),
    ],
  }))
it('requires the complete independently source-bound policy context, retaining exact all-policy geometry', () => {
  expect(tenantExitStorageViolations(rows(), context)).toEqual([])
  const reordered = rows()
  reordered[0].acl = reordered[0].acl.map(
    (row) => Object.fromEntries(Object.entries(row).reverse()) as typeof row,
  )
  expect(tenantExitStorageViolations(reordered, context)).toEqual([])
  expect(tenantExitStorageViolations(rows())).not.toEqual([])
  const target = rows()
  target[0].policies[0].using = 'true'
  expect(tenantExitStorageViolations(target, context)).not.toEqual([])
  const extra = rows()
  extra[0].policies.push({
    ...policies[0],
    name: 'unexpected_permissive',
    permissive: true,
    using: 'true',
  })
  expect(tenantExitStorageViolations(extra, context)).not.toEqual([])
})
it('refuses owner, RLS, raw system/column/grantable privilege and missing-store drift', () => {
  for (const change of [
    (row: ReturnType<typeof rows>[number]) => (row.owner = 'postgres'),
    (row: ReturnType<typeof rows>[number]) => (row.forceRowSecurity = false),
    (row: ReturnType<typeof rows>[number]) =>
      row.acl.push({
        role: 'union_eyes_system',
        grantor: 'ue_v2_owner',
        privilege: 'SELECT',
        grantable: false,
      }),
    (row: ReturnType<typeof rows>[number]) => (row.acl[0].grantable = true),
  ]) {
    const target = rows()
    change(target[0])
    expect(tenantExitStorageViolations(target, context)).not.toEqual([])
  }
  expect(tenantExitStorageViolations(rows().slice(1), context)).not.toEqual([])
})
it('emits only requester/session bounded source policies, without SYSTEM writes or new SQL functions', () => {
  const sql = compileTenantExitStorageSql()
  expect(sql).toContain('AS RESTRICTIVE FOR ALL TO union_eyes_runtime')
  expect(sql).toContain('auth_business_org_authorized(organization_id,NULL::text[])')
  expect(sql).not.toMatch(/CREATE (?:OR REPLACE )?FUNCTION|GRANT[^;]*TO union_eyes_system/)
})
