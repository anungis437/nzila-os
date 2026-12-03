import type { StorageAuthorityEntry } from './types'

/** Metadata ownership never confers organization content, controller or deletion authority. */
export const institutionExitEntries: StorageAuthorityEntry[] = [
  {
    table: 'ue_institution_exit_requests',
    classification: 'USER_RLS_REQUIRED',
    reason: 'Requester-private metadata protocol. Current canonical user and organization are mandatory; cross-organization target handles require actual scoped platform.organization.manage in PLATFORM_ORG. Target identity is neither content access nor controller authority. Immutable source references remain coverage unknown; mandatory audit and cancellation guard apply.',
    supportingCapability: ['app/api/institution-exit/requests/route.ts', 'lib/institution-exit/service.ts'],
    requiredRuntimePrivileges: ['SELECT', 'INSERT', 'UPDATE'],
    requiredSystemPrivileges: [],
    invocationAuthority: 'TENANT_USER',
    dbExecutionPrincipal: 'TENANT_RUNTIME',
    reviewPriority: 'NONE',
  },
  {
    table: 'ue_institution_exit_receipts',
    classification: 'USER_RLS_REQUIRED',
    reason: 'Immutable requester-private signed metadata observations, ordered by a bounded receipt chain and coupled to same-transaction audit. Per-case evaluation requires actual live read/internal/export authority and records no case content. Owned synthetic conditional-deletion receipts do not grant a live deletion endpoint, transfer, retention adoption or institution-wide completeness.',
    supportingCapability: ['app/api/institution-exit/requests/[id]/observe-case/route.ts', 'lib/institution-exit/proof.ts', 'lib/institution-exit/service.ts'],
    requiredRuntimePrivileges: ['SELECT', 'INSERT'],
    requiredSystemPrivileges: [],
    invocationAuthority: 'TENANT_USER',
    dbExecutionPrincipal: 'TENANT_RUNTIME',
    reviewPriority: 'NONE',
  },
]
