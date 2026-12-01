/** Protected source-derived column grants, never a target-catalogue allowlist.
 * Snapshot sources use complete reviewed columns. The membership directory
 * lookup uses only its four explicit fields, verified against real source DDL.
 * Runtime/system receive no raw source or cross-tenant privileges here. */
import {sourceTableShapes} from '../../scripts/bootstrap-v2/source-schema-shape'
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
export const EXTERNAL_PACKET_SOURCE_TABLES=[
 'grievances','case_authority_scopes','case_respondents','claims','grievance_events','grievance_deadlines',
 'grievance_procedure_bindings','grievance_procedural_facts','grievance_procedural_exceptions','procedural_rule_sets',
 'procedural_rule_sources','procedural_holiday_calendars','collective_agreements','grievance_representation_records',
 'grievance_handoff_packets','documents','document_links','document_versions','document_intakes','ue_imported_document_evidence',
 'ue_authority_workaid_matters','ue_authority_approval_requests','ue_authority_approval_decisions','ue_authority_events',
 'ue_authority_issuance_rules','ue_authority_mandates','ue_authority_acceptances','ue_authority_recusals','ue_authority_delegations',
 'representation_authorities','user_signatures','document_access_grants','external_document_access_grants','organization_members',
] as const
/** The sole directory lookup reads these fields; it never fingerprints the directory row. */
export const EXTERNAL_PACKET_DIRECTORY_COLUMNS=['deleted_at','name','organization_id','user_id'] as const
/** Only the copied office adverse-party predicate reads these seven fields. */
export const EXTERNAL_PACKET_RESPONDENT_COLUMNS=['organization_id','recorded_at','respondent_user_id','revoked_at','revoked_by','revoked_proposal_id','scope_id'] as const
export function externalPacketPurposeColumns(table:typeof EXTERNAL_PACKET_SOURCE_TABLES[number],columns:readonly string[]){
 if(table==='case_respondents'){
  if(EXTERNAL_PACKET_RESPONDENT_COLUMNS.some(column=>!columns.includes(column)))throw Error('External packet respondent source column is absent')
  return [...EXTERNAL_PACKET_RESPONDENT_COLUMNS]
 }
 if(table!=='organization_members')return [...columns].sort()
 if(EXTERNAL_PACKET_DIRECTORY_COLUMNS.some(column=>!columns.includes(column)))throw Error('External packet directory source column is absent')
 return [...EXTERNAL_PACKET_DIRECTORY_COLUMNS]
}
/** Whole physical SOURCE programmes are required. Central adoption binds
 * these to its committed plan/phase/context; this pure AST helper itself is
 * not an opaque witness. No app-barrel, ORM-only or target-catalogue fallback. */
export async function externalPacketSourceColumns(physicalProgrammes:readonly string[]){
 if(!Array.isArray(physicalProgrammes)||!physicalProgrammes.length||physicalProgrammes.some(s=>typeof s!=='string'||!s.trim()))
  throw Error('External packet complete physical source programmes are required')
 const shapes=await sourceTableShapes(physicalProgrammes,EXTERNAL_PACKET_SOURCE_TABLES)
 return EXTERNAL_PACKET_SOURCE_TABLES.map(table=>{
  const columns=Object.keys(shapes[table]?.columns??{})
  if(!columns.length)throw Error('External packet complete source table is absent: '+table)
  return{table,select:externalPacketPurposeColumns(table,columns)}
 })
}
const org="NULLIF(current_setting('ue.external_packet_org',true),'')::uuid"
const caseId="NULLIF(current_setting('ue.external_packet_case',true),'')::uuid"
export const EXTERNAL_PACKET_SOURCE_POLICY_TABLES=[...EXTERNAL_PACKET_SOURCE_TABLES,'audit_logs'] as const
export function externalPacketSourcePredicate(table:typeof EXTERNAL_PACKET_SOURCE_TABLES[number]){
 if(table==='case_respondents')return`organization_id=${org} AND EXISTS(SELECT FROM public.case_authority_scopes packet_scope
  WHERE packet_scope.organization_id=case_respondents.organization_id AND packet_scope.id=case_respondents.scope_id
    AND packet_scope.case_id=${caseId})`
 if(table==='grievance_events'||table==='grievance_deadlines')return`grievance_id=${caseId} AND EXISTS(SELECT FROM public.grievances parent
  WHERE parent.organization_id=${org} AND parent.id=grievance_id)`
 return`organization_id=${org}`
}
export type ExternalPacketSourceColumnDescriptor={table:typeof EXTERNAL_PACKET_SOURCE_TABLES[number];select:readonly string[]}
export function compileExternalPacketSourcePoliciesFromColumns(columns:readonly ExternalPacketSourceColumnDescriptor[]){
 if(columns.length!==EXTERNAL_PACKET_SOURCE_TABLES.length||columns.some((entry,index)=>entry.table!==EXTERNAL_PACKET_SOURCE_TABLES[index]||!entry.select.length||new Set(entry.select).size!==entry.select.length||entry.select.some(name=>!/^[_a-z][_a-z0-9]*$/.test(name))))throw Error('Exact ordered packet source declarations required')
 if(columns.some(entry=>entry.table==='organization_members'&&JSON.stringify(entry.select)!==JSON.stringify(EXTERNAL_PACKET_DIRECTORY_COLUMNS)))throw Error('Exact purpose-bound directory columns required')
 if(columns.some(entry=>entry.table==='case_respondents'&&JSON.stringify(entry.select)!==JSON.stringify(EXTERNAL_PACKET_RESPONDENT_COLUMNS)))throw Error('Exact purpose-bound respondent columns required')
 const selects=columns.map(g=>`GRANT SELECT(${g.select.map(c=>'"'+c.replaceAll('"','""')+'"').join(',')}) ON public."${g.table}" TO ${EXTERNAL_PACKET_OWNER};
 CREATE POLICY ue_packet_source_read_${g.table} ON public."${g.table}" FOR SELECT TO ${EXTERNAL_PACKET_OWNER}
 USING(${externalPacketSourcePredicate(g.table)});`).join('\n')
 return selects+`
 GRANT SELECT(id,audit_id,created_at,updated_at,organization_id,action,resource_type,resource_id,user_id,correlation_id,details,changes,content_hash,previous_hash),
  INSERT(id,audit_id,created_at,updated_at,organization_id,action,resource_type,resource_id,user_id,details,changes,content_hash,previous_hash)
  ON public.audit_logs TO ${EXTERNAL_PACKET_OWNER};
 CREATE POLICY ue_packet_lifecycle_audit_chain_read ON public.audit_logs FOR SELECT TO ${EXTERNAL_PACKET_OWNER}
  USING(organization_id=${org});
 CREATE POLICY ue_packet_lifecycle_audit_insert ON public.audit_logs FOR INSERT TO ${EXTERNAL_PACKET_OWNER}
  WITH CHECK(organization_id=${org} AND user_id=NULLIF(current_setting('app.current_user_id',true),'')
   AND ((resource_type='external_packet_event' AND action IN('external_packet.member_consented','external_packet.member_withdrew',
    'external_packet.grant_issued','external_packet.grant_revoked','external_packet.approval_cast','external_packet.archive_released',
    'external_packet.recipient_acknowledged')) OR (resource_type='external_packet_request' AND action='external_packet.prepared')));`
}

/** Async source-DDL reference uses the same emitter as the registered synchronous producer. */
export async function compileExternalPacketSourcePoliciesSql(physicalProgrammes:readonly string[]){
 return compileExternalPacketSourcePoliciesFromColumns(await externalPacketSourceColumns(physicalProgrammes))
}
