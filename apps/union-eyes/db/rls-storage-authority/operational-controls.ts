/** Exact operational metadata authority; sensitive case content remains governed separately. */
import type { StorageAuthorityEntry } from './types'
export const operationalControlsEntries: StorageAuthorityEntry[] = [{
  table: 'ue_operational_incidents', classification: 'TENANT_RLS_REQUIRED',
  reason: 'Prospective operational/privacy incident evidence. Real current tenant administrators/presidents, or platform-organization executives, create and manage their own organization records with coupled mandatory audit. Source-owned restrictive authority/intake policies remain an AND boundary over generic policies; original reports and closed evidence are retained. No SYSTEM incident access or case-content authority. Fresh and serving qualification pending.',
  supportingCapability: ['app/api/admin/operations/incidents/route.ts','app/api/admin/operations/incidents/[id]/route.ts','lib/operations/incident-control.ts'],
  requiredRuntimePrivileges: ['SELECT','INSERT','UPDATE'], requiredSystemPrivileges: [],
  invocationAuthority: 'TENANT_USER', dbExecutionPrincipal: 'TENANT_RUNTIME', reviewPriority: 'NONE',
}]
