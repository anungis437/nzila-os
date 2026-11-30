import type {StorageAuthorityEntry} from './types'
/** Ordinary principals remain denied; the separately inspected fixed-purpose private programme owns every operation. */
export const externalPacketDeclarationEntries:StorageAuthorityEntry[] = ['ue_external_packet_requests','ue_external_packet_events'].map(table=>({
 table,classification:'TENANT_RLS_REQUIRED',
 scopeDisposition:'OTHER_EXPLICITLY_JUSTIFIED',
 reason:'No ordinary runtime, SYSTEM or PUBLIC raw table authority. Source-owned114 consent/grant/approval/release/receipt RPCs execute only under the independently inspected isolated NOLOGIN ue_external_packet_reader and canonical fixed-purpose bridges, with exact actor/tenant/request binding, append-only guards and coupled immutable audits. The tenant-facing purpose consumer requires current tenant/request policies and grants only to its isolated owner; ordinary application principals retain no raw table or column privileges.',
 supportingCapability:['apps/union-eyes/db/auth/external-packet-companion.ts','apps/union-eyes/lib/representation-workflows/external-packet-lifecycle-service.ts','apps/union-eyes/lib/representation-workflows/external-packet-prepare-service.ts','apps/union-eyes/lib/representation-workflows/external-packet-release-service.ts'],requiredRuntimePrivileges:[],requiredSystemPrivileges:[],invocationAuthority:'NONE',dbExecutionPrincipal:'NONE',reviewPriority:'NONE',
}))
