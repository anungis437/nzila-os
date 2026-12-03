import type {StorageAuthorityEntry} from './types'
/** Declaration-only storage; the later exact-purpose programme is not activated by these exports. */
export const externalPacketDeclarationEntries:StorageAuthorityEntry[] = ['ue_external_packet_requests','ue_external_packet_events'].map(table=>({
 table,classification:'CONTAINED_NO_AUTHORITY',
 reason:'Prospective0114 private declarations only. No runtime/SYSTEM raw path, source-purpose reader, consent, institutional approval, release or acknowledgement is activated. Any later0082 purpose authority requires separate reviewed source/role/policy/guard and caller adoption.',
 supportingCapability:[],requiredRuntimePrivileges:[],requiredSystemPrivileges:[],invocationAuthority:'NONE',dbExecutionPrincipal:'NONE',reviewPriority:'NONE',
}))
