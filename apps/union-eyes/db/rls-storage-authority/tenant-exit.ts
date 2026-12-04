import type { StorageAuthorityEntry } from './types'
/** This scope is private request metadata/ciphertext, not a case-content/controller grant. */
export const tenantExitEntries: StorageAuthorityEntry[] = [
  {
    table: 'ue_tenant_exit_requests',
    classification: 'USER_RLS_REQUIRED',
    reason:
      'Requester-private selected-case export intent. Current canonical user+organization only; guarded phase changes and mandatory same-transaction audit. Institution/controller/retention/holds remain unverified and deletion blocked. Receipt confirmation is derived only from a server-signed immutable canonical audit proof, never a writable request phase.',
    supportingCapability: ['app/api/tenant-exit/requests/route.ts', 'lib/tenant-exit/service.ts'],
    requiredRuntimePrivileges: ['SELECT', 'INSERT', 'UPDATE'],
    requiredSystemPrivileges: [],
    invocationAuthority: 'TENANT_USER',
    dbExecutionPrincipal: 'TENANT_RUNTIME',
    reviewPriority: 'NONE',
  },
  {
    table: 'ue_tenant_exit_artifacts',
    classification: 'USER_RLS_REQUIRED',
    reason:
      'Immutable authenticated ciphertext of bounded, explicitly partial selected primary case fields/member-staff notes/typed audit headers. Ordinary row SELECT exposes no plaintext. Preparation and release require fresh case export/internal authority; every encrypted binding/inner manifest/digest is verified before use. No SYSTEM access or deletion.',
    supportingCapability: [
      'app/api/tenant-exit/requests/[id]/artifact/route.ts',
      'lib/tenant-exit/artifact-envelope.ts',
      'lib/tenant-exit/service.ts',
    ],
    requiredRuntimePrivileges: ['SELECT', 'INSERT'],
    requiredSystemPrivileges: [],
    invocationAuthority: 'TENANT_USER',
    dbExecutionPrincipal: 'TENANT_RUNTIME',
    reviewPriority: 'NONE',
  },
]
