/** Pure current-source programme. No role adoption, journal registration,
 * target catalogue learning, historical marker or live installation occurs.
 * The attested constructor must supply exact whole-source predecessor/current
 * admission and bounded temporary owner preparation/finalization externally. */
import {CASE_AUTHORITY_READER_ROLE} from '@/db/auth/case-authority-reader-schema'
import {EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS} from '@/db/auth/external-packet-authority'
import {EXTERNAL_RECIPIENT_CODE_FUNCTIONS,EXTERNAL_RECIPIENT_CODE_POLICIES} from './external-recipient-code-program'
import {EXTERNAL_RECIPIENT_LINK_FUNCTIONS,EXTERNAL_RECIPIENT_LINK_COLUMNS,EXTERNAL_RECIPIENT_LINK_POLICIES} from './external-recipient-link-program'
import {EXTERNAL_PACKET_OWNER,EXTERNAL_PACKET_SCOPE_FUNCTION,EXTERNAL_PACKET_SOURCE_FINGERPRINT_FUNCTION,
 EXTERNAL_PACKET_BOUND_PARTIES_FUNCTION,compileExternalPacketStorePolicySql} from './external-packet-program'
import {EXTERNAL_PACKET_INSTITUTION_FUNCTIONS} from './external-packet-institution-program'
import {EXTERNAL_PACKET_PREPARE_FUNCTIONS} from './external-packet-prepare-program'
import {EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS} from './external-packet-lifecycle-program'
import {EXTERNAL_PACKET_DOCUMENT_SOURCE_FUNCTION} from './external-packet-document-program'
import {EXTERNAL_PACKET_READ_FUNCTIONS} from './external-packet-read-program'
import {EXTERNAL_PACKET_CHOICES_FUNCTION} from './external-packet-choice-program'
import {compileExternalPacketSourcePoliciesFromColumns,externalPacketSourceColumns,EXTERNAL_PACKET_SOURCE_POLICY_TABLES,type ExternalPacketSourceColumnDescriptor} from './external-packet-source-policies'
export const EXTERNAL_PACKET_CURRENT_FUNCTIONS=[...EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS,
 EXTERNAL_PACKET_SCOPE_FUNCTION,EXTERNAL_PACKET_SOURCE_FINGERPRINT_FUNCTION,EXTERNAL_PACKET_BOUND_PARTIES_FUNCTION,
 ...EXTERNAL_PACKET_INSTITUTION_FUNCTIONS,...EXTERNAL_RECIPIENT_CODE_FUNCTIONS,...EXTERNAL_RECIPIENT_LINK_FUNCTIONS,
 ...EXTERNAL_PACKET_PREPARE_FUNCTIONS,...EXTERNAL_PACKET_LIFECYCLE_FUNCTIONS,EXTERNAL_PACKET_DOCUMENT_SOURCE_FUNCTION,
 ...EXTERNAL_PACKET_READ_FUNCTIONS,EXTERNAL_PACKET_CHOICES_FUNCTION] as const
export const EXTERNAL_PACKET_CURRENT_POLICY_TABLES=[...new Set(['ue_external_packet_requests','ue_external_packet_events',
 'ue_authority_requests','representation_authorities',...EXTERNAL_PACKET_SOURCE_POLICY_TABLES])] as const
const signature=(f:typeof EXTERNAL_PACKET_CURRENT_FUNCTIONS[number])=>'public.'+f.name+'('+f.args.split(',').filter(Boolean)
 .map(a=>a.trim().replace(/\s+DEFAULT NULL$/,'').split(/\s+/).slice(1).join(' ')).join(',')+')'
export const EXTERNAL_PACKET_CURRENT_ATTACHMENTS=[
 {table:'ue_authority_requests',name:'ue_external_recipient_code_guard',fn:'ue_guard_external_recipient_code_v1',deferred:false,events:'BEFORE INSERT OR UPDATE OR DELETE'},
 {table:'ue_authority_requests',name:'ue_external_recipient_code_audit',fn:'ue_check_external_recipient_code_audit_v1',deferred:true,events:'AFTER INSERT'},
 {table:'representation_authorities',name:'ue_external_recipient_pending_guard',fn:'ue_guard_external_recipient_pending_v1',deferred:false,events:'BEFORE INSERT OR UPDATE OR DELETE'},
 {table:'ue_external_packet_requests',name:'ue_external_packet_request_guard',fn:'ue_guard_external_packet_request_v1',deferred:false,events:'BEFORE INSERT OR UPDATE OR DELETE'},
 {table:'ue_external_packet_requests',name:'ue_external_packet_request_audit',fn:'ue_check_external_packet_request_audit_v1',deferred:true,events:'AFTER INSERT'},
 {table:'ue_external_packet_events',name:'ue_external_packet_event_guard',fn:'ue_guard_external_packet_event_v1',deferred:false,events:'BEFORE INSERT OR UPDATE OR DELETE'},
 {table:'ue_external_packet_events',name:'ue_external_packet_event_audit',fn:'ue_check_external_packet_event_audit_v1',deferred:true,events:'AFTER INSERT'},
] as const
export function compileExternalPacketCurrentProgramFromColumns(columns:readonly ExternalPacketSourceColumnDescriptor[]){
 const identities=EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(signature)
 if(new Set(identities).size!==identities.length)throw Error('Duplicate source-owned packet function identity')
 // All functions and policies/attachments are created while the genuine
 // canonical installer owns them. ACLs are set BEFORE ownership transfer.
 // Consequently SET-only owner leases never become inherited runtime powers.
 const create=EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(f=>`CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns}
  LANGUAGE plpgsql ${f.volatility==='i'?'IMMUTABLE':'VOLATILE'} SECURITY ${f.securityDefiner?'DEFINER':'INVOKER'}
  SET search_path=pg_catalog AS $external_packet_current$${f.body}$external_packet_current$;`).join('\n')
 const acl=EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(f=>`REVOKE ALL ON FUNCTION ${signature(f)} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
  ${f.callers.some(role=>role!==f.owner)?`GRANT EXECUTE ON FUNCTION ${signature(f)} TO ${f.callers.filter(role=>role!==f.owner).join(',')};`:''}`).join('\n')
 const transfer=EXTERNAL_PACKET_CURRENT_FUNCTIONS.map(f=>`ALTER FUNCTION ${signature(f)} OWNER TO ${f.owner};`).join('\n')
 return `
 SET LOCAL ROLE ue_v2_owner;
 ${create}
 ALTER TABLE public.ue_external_packet_requests ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.ue_external_packet_requests FORCE ROW LEVEL SECURITY;
 ALTER TABLE public.ue_external_packet_events ENABLE ROW LEVEL SECURITY;
 ALTER TABLE public.ue_external_packet_events FORCE ROW LEVEL SECURITY;
 REVOKE ALL ON public.ue_external_packet_requests,public.ue_external_packet_events FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT SELECT,INSERT ON public.ue_external_packet_requests,public.ue_external_packet_events TO ${EXTERNAL_PACKET_OWNER};
 GRANT SELECT(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at),
  INSERT(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at)
  ON public.ue_authority_requests TO ${EXTERNAL_PACKET_OWNER};
 GRANT SELECT(${EXTERNAL_RECIPIENT_LINK_COLUMNS.join(',')}),INSERT(${EXTERNAL_RECIPIENT_LINK_COLUMNS.join(',')})
  ON public.representation_authorities TO ${EXTERNAL_PACKET_OWNER};
 ${compileExternalPacketSourcePoliciesFromColumns(columns)}
 ${compileExternalPacketStorePolicySql()}
 ${EXTERNAL_RECIPIENT_CODE_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.${p.table} AS ${p.restrictive?'RESTRICTIVE':'PERMISSIVE'}
  FOR ${p.command} TO ${EXTERNAL_PACKET_OWNER} ${p.command==='SELECT'?'USING':'WITH CHECK'}(${p.predicate});`).join('\n')}
 ${EXTERNAL_RECIPIENT_LINK_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.representation_authorities FOR ${p.command}
  TO ${EXTERNAL_PACKET_OWNER} ${p.command==='SELECT'?'USING':'WITH CHECK'}(organization_id::text=NULLIF(current_setting('ue.external_packet_org',true),'')
   AND matter_type::text='grievance' AND matter_id::text=NULLIF(current_setting('ue.external_packet_case',true),''));`).join('\n')}
 CREATE POLICY ue_packet_recipient_pending_runtime_private ON public.representation_authorities AS RESTRICTIVE FOR SELECT
  TO union_eyes_runtime,union_eyes_system USING(NOT coalesce(metadata ? 'externalPacketRecipientClaim',false));
 ${EXTERNAL_PACKET_CURRENT_ATTACHMENTS.map(a=>`CREATE ${a.deferred?'CONSTRAINT ':''}TRIGGER ${a.name} ${a.events} ON public.${a.table}
  ${a.deferred?'DEFERRABLE INITIALLY DEFERRED ':''}FOR EACH ROW EXECUTE FUNCTION public.${a.fn}();`).join('\n')}
 ${acl}
 ${transfer}
 -- Exact role/bookend and whole-source admission remain mandatory outside
 -- this pure mutation source; no role/grant adoption or ledger stamping here.
 `
}
export const EXTERNAL_PACKET_REQUIRED_PRIVATE_OWNERS=[EXTERNAL_PACKET_OWNER,CASE_AUTHORITY_READER_ROLE] as const

/** Full physical-source reference; callers cannot supply desired target grants. */
export async function compileExternalPacketCurrentProgramSql(input:{physicalProgrammes:readonly string[]}){
 return compileExternalPacketCurrentProgramFromColumns(await externalPacketSourceColumns(input.physicalProgrammes))
}
