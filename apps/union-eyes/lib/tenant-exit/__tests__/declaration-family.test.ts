import { describe, it, expect } from 'vitest'
import * as applicationSchema from '@/db/schema'
import { tenantExitRequests, tenantExitArtifacts } from '@/db/schema/tenant-exit-schema'
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core'
import {
  assertDrizzleFamilyReachability,
  assertDrizzleFamilyForeignKeys,
} from '@/scripts/bootstrap-v2/declared-family-projection'
import type { SourceTable } from '@/scripts/bootstrap-v2/source'
import { storageAuthorityManifest } from '@/db/rls-storage-authority'
const declarations = [tenantExitRequests, tenantExitArtifacts]
const tuple = [
  { column: 'organization_id', referencedColumn: 'organization_id' },
  { column: 'user_id', referencedColumn: 'user_id' },
  { column: 'request_id', referencedColumn: 'id' },
]
const source: SourceTable[] = [
  {
    name: 'ue_tenant_exit_requests',
    foreignKeys: [{ column: 'organization_id', table: 'organizations', referencedColumn: 'id' }],
  },
  {
    name: 'ue_tenant_exit_artifacts',
    foreignKeys: tuple.map((entry) => ({
      ...entry,
      table: 'ue_tenant_exit_requests',
      constraintColumns: tuple,
    })),
  },
].map((table) => ({
  ...table,
  columns: [],
  authority: null,
  source: 'component FK oracle only',
  sourceDigest: 'not-a-published-collector-receipt',
}))
describe('actual application declaration and least-authority tenant-exit storage family', () => {
  it('reaches the actual app schema, preserves the full requester/tenant parent tuple, and refuses missing/flattened declarations', () => {
    expect(() =>
      assertDrizzleFamilyReachability('tenant-exit', declarations, applicationSchema),
    ).not.toThrow()
    expect(() => assertDrizzleFamilyForeignKeys('tenant-exit', declarations, source)).not.toThrow()
    expect(() =>
      assertDrizzleFamilyReachability('tenant-exit', declarations, { tenantExitRequests }),
    ).toThrow(/EXPORT_CONFLICTS/)
    const flattened = source.map((table) => ({
      ...table,
      foreignKeys: table.foreignKeys.map(({ constraintColumns: _, ...key }) => key),
    }))
    expect(() => assertDrizzleFamilyForeignKeys('tenant-exit', declarations, flattened)).toThrow(
      /FOREIGN_KEY_CONFLICTS/,
    )
  })
  it('declares ciphertext and requester-only rights with no SYSTEM operation or writable receipt-confirmation phase', () => {
    const entries = storageAuthorityManifest.filter((row) =>
      row.table.startsWith('ue_tenant_exit_'),
    )
    expect(
      entries.map((x) => ({
        table: x.table,
        classification: x.classification,
        runtime: x.requiredRuntimePrivileges,
        system: x.requiredSystemPrivileges,
      })),
    ).toEqual([
      {
        table: 'ue_tenant_exit_requests',
        classification: 'USER_RLS_REQUIRED',
        runtime: ['SELECT', 'INSERT', 'UPDATE'],
        system: [],
      },
      {
        table: 'ue_tenant_exit_artifacts',
        classification: 'USER_RLS_REQUIRED',
        runtime: ['SELECT', 'INSERT'],
        system: [],
      },
    ])
    const config = getTableConfig(tenantExitRequests),
      status = config.checks.find((c) => c.name === 'ue_exit_request_status')
    expect(status).toBeDefined()
    expect(new PgDialect().sqlToQuery(status!.value).sql).toBe(
      "status IN('requested','partial_ready','blocked','cancelled')",
    )
    expect(
      getTableConfig(tenantExitArtifacts)
        .columns.find((c) => c.name === 'ciphertext')
        ?.getSQLType(),
    ).toBe('bytea')
    expect(config.columns.some((c) => c.name === 'transfer_proof')).toBe(false)
  })
})
