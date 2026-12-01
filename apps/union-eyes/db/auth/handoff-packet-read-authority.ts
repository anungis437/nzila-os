/** Case-list metadata, named archive participants and non-content lifecycle integrity are separate fixed purposes.
 * Current actor/session/case authority comes from the existing canonical read blocks. */
import {readBlock} from './formal-person-read-authority'
import {FORMAL_PERSON_IDENTITY_OWNER} from './formal-person-source-interface'
import {FORMAL_PERSON_IDENTITY_CATALOG_QUERY,boundedCaseIdentityFunctionViolations} from './formal-person-identity'
import {preservingSchemaCreateHandoff} from './installer-owner-context'
import {HANDOFF_PACKET_PRIVATE_ORG,HANDOFF_PACKET_PRIVATE_ID,HANDOFF_PACKET_PRIVATE_CASE} from './handoff-packet-private-source-policy'
import {assertPolicySourceArtifactBytes,assertPolicySourceBinding,completePolicySourceViolations,type PolicySourceBinding} from '../../../../tooling/scripts/lib/union-eyes-policy-source-contract'
import type {CurrentPolicyDescriptor} from '../../../../tooling/scripts/lib/union-eyes-current-security-contract'
import type {CompleteCompanionSourceContext} from '../../../../tooling/scripts/lib/union-eyes-companion-source-context'
export const HANDOFF_PACKET_READ_FUNCTION='public.ue_handoff_packet_runtime_read_v1'
export const HANDOFF_PACKET_READ_ARGUMENTS='row_org uuid, target_case_id uuid, packet_recipient text, packet_assembler text, packet_content_mode text'
export const HANDOFF_PACKET_READ_SCOPE=['public.grievance_handoff_packets'] as const
export const HANDOFF_PACKET_READ_BODY=`
#variable_conflict use_variable
DECLARE member_visible boolean:=false;internal_visible boolean:=false;
BEGIN
 IF row_org IS NULL OR target_case_id IS NULL OR packet_content_mode IS NULL
  OR packet_content_mode NOT IN ('internal','limited') OR NULLIF(current_setting('app.current_user_id',true),'') IS NULL
  OR (NULLIF(current_setting('app.current_user_id',true),'') IS DISTINCT FROM packet_recipient
    AND NULLIF(current_setting('app.current_user_id',true),'') IS DISTINCT FROM packet_assembler) THEN RETURN false; END IF;
 <<internal_read>> ${readBlock('case:read_internal','internal_visible')}
 IF internal_visible THEN RETURN true; END IF;
 IF packet_content_mode IS DISTINCT FROM 'limited' OR NULLIF(current_setting('app.current_user_id',true),'') IS NULL
   OR (NULLIF(current_setting('app.current_user_id',true),'') IS DISTINCT FROM packet_recipient
     AND NULLIF(current_setting('app.current_user_id',true),'') IS DISTINCT FROM packet_assembler)
 THEN RETURN false; END IF;
 <<member_read>> ${readBlock('case:read','member_visible')}
 RETURN member_visible;
END;`
export const HANDOFF_PACKET_INSERT_BODY=`
#variable_conflict use_variable
DECLARE export_allowed boolean:=false;
BEGIN
 <<case_export>> ${readBlock('case:export_sealed_evidence','export_allowed')}
 RETURN export_allowed;
END;`
const sourceStart=`
#variable_conflict use_variable
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');packet record;source_found boolean;internal_visible boolean:=false;
 prior_org text:=current_setting('${HANDOFF_PACKET_PRIVATE_ORG}',true);prior_packet text:=current_setting('${HANDOFF_PACKET_PRIVATE_ID}',true);
 prior_case text:=current_setting('${HANDOFF_PACKET_PRIVATE_CASE}',true);
BEGIN
 IF actor IS NULL OR row_org IS NULL OR target_case_id IS NULL OR target_packet_id IS NULL
  OR row_org::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
  OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN RETURN NULL; END IF;
 BEGIN
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ORG}',row_org::text,true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ID}',target_packet_id::text,true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_CASE}','',true);
  SELECT p.id,p.grievance_id,p.handoff_record_id,p.recipient_user_id,p.assembled_by,p.packet_sha256,p.manifest,p.content INTO packet
   FROM public.grievance_handoff_packets p WHERE p.organization_id=row_org AND p.id=target_packet_id
    AND p.case_kind='grievance' AND p.claim_id IS NULL AND p.grievance_id=target_case_id;
  source_found:=FOUND;
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ORG}',coalesce(prior_org,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ID}',coalesce(prior_packet,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_CASE}',coalesce(prior_case,''),true);
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ORG}',coalesce(prior_org,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ID}',coalesce(prior_packet,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_CASE}',coalesce(prior_case,''),true);RAISE;
 END;
 IF NOT source_found THEN RETURN NULL; END IF;
`
const rowFields="'id',packet.id::text,'grievance_id',packet.grievance_id::text,'recipient_user_id',packet.recipient_user_id,'assembled_by',packet.assembled_by,'handoff_record_id',packet.handoff_record_id::text,'packet_sha256',packet.packet_sha256,'manifest',packet.manifest"
/** A case handler receives only the original list projection, including historical manifests. */
export const HANDOFF_PACKET_METADATA_BODY=`
#variable_conflict use_variable
DECLARE internal_visible boolean:=false;result jsonb;
 prior_org text:=current_setting('${HANDOFF_PACKET_PRIVATE_ORG}',true);prior_packet text:=current_setting('${HANDOFF_PACKET_PRIVATE_ID}',true);
 prior_case text:=current_setting('${HANDOFF_PACKET_PRIVATE_CASE}',true);
BEGIN
 <<internal_read>> ${readBlock('case:read_internal','internal_visible')}
 IF internal_visible IS NOT TRUE THEN RETURN '[]'::jsonb; END IF;
 BEGIN
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ORG}',row_org::text,true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ID}','',true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_CASE}',target_case_id::text,true);
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id::text,'recipient_user_id',p.recipient_user_id,
   'assembled_by',p.assembled_by,'assembled_at',p.assembled_at,'packet_sha256',p.packet_sha256,
   'included_documents',p.included_documents,'withheld_documents',p.withheld_documents,'manifest',p.manifest)
   ORDER BY p.assembled_at DESC,p.id),'[]'::jsonb) INTO result FROM public.grievance_handoff_packets p
   WHERE p.organization_id=row_org AND p.case_kind='grievance' AND p.claim_id IS NULL AND p.grievance_id=target_case_id;
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ORG}',coalesce(prior_org,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ID}',coalesce(prior_packet,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_CASE}',coalesce(prior_case,''),true);
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ORG}',coalesce(prior_org,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_ID}',coalesce(prior_packet,''),true);
  PERFORM set_config('${HANDOFF_PACKET_PRIVATE_CASE}',coalesce(prior_case,''),true);RAISE;
 END;
 RETURN result;
END;`
const compact=(expression:string)=>`public.ue_handoff_packet_compact_json_v1(${expression})`
const digest=(expression:string)=>`encode(sha256(convert_to(${compact(expression)},'UTF8')),'hex')`
const safeArray=(name:string)=>`CASE WHEN jsonb_typeof(packet.content->'${name}')='array' THEN packet.content->'${name}' ELSE '[]'::jsonb END`
const keys=(expression:string)=>`CASE WHEN jsonb_typeof(${expression})='object' THEN ARRAY(SELECT k FROM jsonb_object_keys(${expression}) k ORDER BY k COLLATE "C") ELSE ARRAY[]::text[] END`
const sectionNames=['caseRecord','timeline','deadlines','representationRecords','documents'] as const
const sections=sectionNames.map(name=>`jsonb_build_object('name','${name}','count',CASE WHEN jsonb_typeof(packet.content->'${name}')='array' THEN jsonb_array_length(packet.content->'${name}') ELSE 1 END,'sha256',${digest(`packet.content->'${name}'`)})`).join(',')
const validShape=`(${keys('packet.content')}=ARRAY['caseRecord','deadlines','documents','representationRecords','timeline']::text[]
 AND jsonb_typeof(packet.content->'caseRecord')='object'
 AND ${sectionNames.filter(name=>name!=='caseRecord').map(name=>`jsonb_typeof(packet.content->'${name}')='array'`).join(' AND ')})`
const limitedSafe=`(NOT EXISTS(SELECT FROM unnest(${keys("packet.content->'caseRecord'")}) k WHERE k NOT IN ('id','grievance_number','type','status'))
 AND jsonb_array_length(${safeArray('timeline')})=0 AND jsonb_array_length(${safeArray('deadlines')})=0 AND jsonb_array_length(${safeArray('representationRecords')})=0)`
const sourceDigest=`jsonb_build_object('content',packet.content,'contentPolicy',packet.manifest->'contentPolicy','documents',packet.manifest->'documents','sections',packet.manifest->'sections')
 || CASE WHEN packet.manifest ? 'recipientPermissions' THEN jsonb_build_object('recipientPermissions',packet.manifest->'recipientPermissions') ELSE '{}'::jsonb END
 || CASE WHEN packet.manifest ? 'documentClassPolicy' THEN jsonb_build_object('documentClassPolicy',packet.manifest->'documentClassPolicy') ELSE '{}'::jsonb END`
export const HANDOFF_PACKET_INTEGRITY_BODY=sourceStart+`
 -- The fixed internal mode requests only the canonical internal branch, never the member-visible branch.
 <<internal_read>> ${readBlock('case:read_internal','internal_visible')}
 IF internal_visible IS NOT TRUE THEN RETURN NULL; END IF;
 RETURN jsonb_build_object(${rowFields},'content_proof',jsonb_build_object(
  'validShape',coalesce(${validShape},false),'limitedSafe',coalesce(${limitedSafe},false),
  'caseRecordId',packet.content->'caseRecord'->'id',
  'packetSha256',${digest("jsonb_build_object('manifest',packet.manifest-'packetSha256','content',packet.content)")},
  'sourceSha256',${digest(sourceDigest)},'sections',jsonb_build_array(${sections}),
  'documents',(SELECT coalesce(jsonb_agg(jsonb_build_object('documentId',d->'id','versionId',d->'versionId','versionNo',d->'versionNo',
   'contentSha256',d->'contentSha256','storageKeySha256',d->'storageKeySha256','admission',d->'admission','class',d->'class') ORDER BY ordinal),'[]'::jsonb)
   FROM jsonb_array_elements(${safeArray('documents')}) WITH ORDINALITY item(d,ordinal))));
END;`
export const HANDOFF_PACKET_READ_FUNCTIONS=[
 {name:'ue_handoff_packet_runtime_insert_v1',args:'row_org uuid, target_case_id uuid',types:'2950 2950',names:['row_org','target_case_id'],returns:'boolean',body:HANDOFF_PACKET_INSERT_BODY},
 {name:'ue_handoff_packet_runtime_read_v1',args:HANDOFF_PACKET_READ_ARGUMENTS,types:'2950 2950 25 25 25',names:['row_org','target_case_id','packet_recipient','packet_assembler','packet_content_mode'],returns:'boolean',body:HANDOFF_PACKET_READ_BODY},
 {name:'ue_handoff_packet_metadata_v1',args:'row_org uuid, target_case_id uuid',types:'2950 2950',names:['row_org','target_case_id'],returns:'jsonb',body:HANDOFF_PACKET_METADATA_BODY},
 {name:'ue_handoff_packet_lifecycle_integrity_v1',args:'row_org uuid, target_case_id uuid, target_packet_id uuid',types:'2950 2950 2950',names:['row_org','target_case_id','target_packet_id'],returns:'jsonb',body:HANDOFF_PACKET_INTEGRITY_BODY},
] as const
export function compileHandoffPacketReadSql(){
 const owner=FORMAL_PERSON_IDENTITY_OWNER,handoff=preservingSchemaCreateHandoff(owner,'ue.handoff_packet_read.install_topology')
 return `DO $handoff_packet_read_prerequisites$ BEGIN
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolinherit OR rolcanlogin OR rolcreatedb OR rolcreaterole))
   OR NOT has_schema_privilege('${owner}','public','USAGE') OR has_schema_privilege('${owner}','public','CREATE') OR has_schema_privilege('${owner}','public','USAGE WITH GRANT OPTION')
   OR to_regprocedure('public.ue_case_person_source_v1(uuid,uuid,uuid)') IS NULL OR to_regprocedure('public.ue_handoff_packet_compact_json_v1(jsonb)') IS NULL THEN
   RAISE EXCEPTION 'Protected handoff packet source prerequisites differ'; END IF;
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN (${HANDOFF_PACKET_READ_FUNCTIONS.map(f=>`'${f.name}'`).join(',')}))
   OR EXISTS(SELECT FROM pg_policy WHERE polrelid='public.grievance_handoff_packets'::regclass AND polname IN ('ue_handoff_packet_runtime_read','ue_handoff_packet_runtime_insert')) THEN
   RAISE EXCEPTION 'Handoff packet read authority requires exact attested reconciliation'; END IF;
 END $handoff_packet_read_prerequisites$;
 ${handoff.prepare}
 ${HANDOFF_PACKET_READ_FUNCTIONS.map(f=>`CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns} LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog
 AS $handoff_packet_read$${f.body}$handoff_packet_read$;
 ALTER FUNCTION public.${f.name}(${f.args}) OWNER TO ${owner};
 REVOKE ALL ON FUNCTION public.${f.name}(${f.args}) FROM PUBLIC,union_eyes_runtime,union_eyes_system,ue_v2_owner;
 GRANT EXECUTE ON FUNCTION public.${f.name}(${f.args}) TO union_eyes_runtime,ue_v2_owner;`).join('\n')}
 ${handoff.restore}
 CREATE POLICY ue_handoff_packet_runtime_read ON public.grievance_handoff_packets AS RESTRICTIVE FOR SELECT TO union_eyes_runtime
 USING (${HANDOFF_PACKET_READ_FUNCTION}(organization_id,
  CASE WHEN case_kind='claim' AND grievance_id IS NULL THEN claim_id WHEN case_kind='grievance' AND claim_id IS NULL THEN grievance_id ELSE NULL END,
  recipient_user_id,assembled_by,manifest->'contentPolicy'->>'mode'));
 CREATE POLICY ue_handoff_packet_runtime_insert ON public.grievance_handoff_packets AS RESTRICTIVE FOR INSERT TO union_eyes_runtime
 WITH CHECK (assembled_by IS NOT DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'')
  AND NULLIF(current_setting('app.current_user_id',true),'') IS NOT NULL
  AND public.ue_handoff_packet_runtime_insert_v1(organization_id,
   CASE WHEN case_kind='claim' AND grievance_id IS NULL THEN claim_id WHEN case_kind='grievance' AND claim_id IS NULL THEN grievance_id ELSE NULL END));`
}
const policyQuery=`SELECT n.nspname AS schema,c.relname AS table,p.polname AS name,p.polcmd AS command,p.polpermissive AS permissive,
 ARRAY(SELECT CASE WHEN r=0 THEN 'PUBLIC'::text ELSE pg_get_userbyid(r)::text END FROM unnest(p.polroles) r) AS roles,
 pg_get_expr(p.polqual,p.polrelid) AS using,pg_get_expr(p.polwithcheck,p.polrelid) AS check FROM pg_policy p
 JOIN pg_class c ON c.oid=p.polrelid JOIN pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname='grievance_handoff_packets' ORDER BY p.polname`
export const HANDOFF_PACKET_READ_CATALOG_QUERY=FORMAL_PERSON_IDENTITY_CATALOG_QUERY
 .replace("p.proname='ue_case_represented_identity_v1'",`p.proname IN (${HANDOFF_PACKET_READ_FUNCTIONS.map(f=>`'${f.name}'`).join(',')})`)
 .replace('SELECT p.oid::text AS oid,',`SELECT (SELECT coalesce(jsonb_agg(to_jsonb(policy_row) ORDER BY policy_row.name),'[]'::jsonb) FROM (${policyQuery}) policy_row) AS packet_policies,p.oid::text AS oid,`)
function policies(value:unknown):CurrentPolicyDescriptor[]{
 if(!Array.isArray(value))throw Error('Complete packet read policies are absent')
 return value.map(row=>{
  if(!row||typeof row!=='object'||typeof row.schema!=='string'||typeof row.table!=='string'||typeof row.name!=='string'||typeof row.command!=='string'
   ||typeof row.permissive!=='boolean'||!Array.isArray(row.roles)||row.roles.some((role:unknown)=>typeof role!=='string')
   ||!(row.using===null||typeof row.using==='string')||!(row.check===null||typeof row.check==='string'))throw Error('Complete packet read policy descriptor differs')
  return {schema:row.schema,table:row.table,name:row.name,command:row.command,permissive:row.permissive,roles:row.roles,using:row.using,check:row.check}
 })
}
export async function handoffPacketReadViolations(rows:Record<string,unknown>[],context?:CompleteCompanionSourceContext){
 const failures=rows.length===HANDOFF_PACKET_READ_FUNCTIONS.length?[]:['Packet read function family absent, overloaded or duplicated']
 for(const f of HANDOFF_PACKET_READ_FUNCTIONS)failures.push(...boundedCaseIdentityFunctionViolations(rows.filter(row=>row.proname===f.name),{
  name:f.name,body:f.body,arguments:f.args,argumentNames:f.names,argumentTypes:f.types,returns:f.returns,defaultCount:0,defaults:null}))
 if(!context)return [...failures,'Complete current packet read policy source context is absent']
 assertPolicySourceArtifactBytes(context.policyArtifactBytes,context.policyArtifactSha256)
 const expected=await assertPolicySourceBinding(context.programmes,HANDOFF_PACKET_READ_SCOPE,context.tables,JSON.parse(context.policyArtifactBytes) as PolicySourceBinding)
 for(const row of rows)failures.push(...completePolicySourceViolations(expected,policies(row.packet_policies),HANDOFF_PACKET_READ_SCOPE))
 return failures
}
