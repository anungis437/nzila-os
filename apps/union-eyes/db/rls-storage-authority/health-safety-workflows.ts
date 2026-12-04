import type { StorageAuthorityEntry } from './types'

/** Real H&S callers remain intersected with the source-owned case/metadata authority programme. */
export const healthSafetyWorkflowEntries: StorageAuthorityEntry[] = [
  {
    table: 'ue_health_safety_incident_bindings', classification: 'TENANT_RLS_REQUIRED',
    reason: 'Immutable typed incident-to-primary/formal case binding. Source-owned restrictive predicates and physical audit guards require actual case authority and prevent clinical disclosure through metadata. No roster/title-derived case entitlement or SYSTEM grant.',
    supportingCapability: ['lib/health-safety/incident-records.ts', 'db/auth/health-safety-incident-authority.ts'],
    requiredRuntimePrivileges: ['SELECT','INSERT'], requiredSystemPrivileges: [], invocationAuthority: 'TENANT_USER', dbExecutionPrincipal: 'TENANT_RUNTIME', reviewPriority: 'NONE',
  },
  {
    table: 'ue_hs_committee_case_contexts', scopeDisposition: 'OTHER_EXPLICITLY_JUSTIFIED', classification: 'TENANT_RLS_REQUIRED',
    reason: 'Source-reviewed committee metadata context intersects current case authority; proposal/review/revocation retain original evidence and coupled audit. Committee membership alone grants no case/clinical right.',
    supportingCapability: ['lib/health-safety/workflows.ts', 'db/auth/health-safety-workflow-authority.ts'],
    requiredRuntimePrivileges: ['SELECT','INSERT','UPDATE'], requiredSystemPrivileges: [], invocationAuthority: 'TENANT_USER', dbExecutionPrincipal: 'TENANT_RUNTIME', reviewPriority: 'NONE',
  },
  {
    table: 'ue_hs_intake_followups', scopeDisposition: 'OTHER_EXPLICITLY_JUSTIFIED', classification: 'TENANT_RLS_REQUIRED',
    reason: 'Durable metadata-only unbound incident follow-through, named owner and acknowledgment with explicit authority-pending state. Original receipt and case linkage are retained; no reporter narrative or clinical-content grant.',
    supportingCapability: ['lib/health-safety/workflows.ts', 'db/auth/health-safety-workflow-authority.ts'],
    requiredRuntimePrivileges: ['SELECT','INSERT','UPDATE'], requiredSystemPrivileges: [], invocationAuthority: 'TENANT_USER', dbExecutionPrincipal: 'TENANT_RUNTIME', reviewPriority: 'NONE',
  },
]
