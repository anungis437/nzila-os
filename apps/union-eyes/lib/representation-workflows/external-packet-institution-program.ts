/** New packet-only purpose functions. Existing document qualifications and helper
 * ACLs are unchanged. Source citations are recorded facts, never automatic
 * institutional adoption or a substitute for the actual current approval chain. */
import {CASE_AUTHORITY_READER_ROLE} from '@/db/auth/case-authority-reader-schema'
import {EXTERNAL_AUDIT_JSON_BODY} from '@/lib/external-resource-read/audit-contract'
import {EXTERNAL_AUTHORITY_EVENT_BODY,EXTERNAL_APPROVAL_VALID_BODY,EXTERNAL_OFFICE_VALID_BODY} from '@/lib/external-resource-read/institutional-source'
import {EXTERNAL_READ_POWER} from '@/lib/external-resource-read/qualification'
import {EXTERNAL_PACKET_AUTHORIZATION,EXTERNAL_PACKET_POWER} from './external-packet-contract'
import {EXTERNAL_PACKET_OWNER} from './external-packet-program'

const rename=(body:string)=>body.replaceAll('ue_external_read_json','ue_external_packet_json_v1')
 .replaceAll('ue_external_authority_event_valid','ue_external_packet_authority_event_v1')
 .replaceAll('ue_external_approval_valid','ue_external_packet_approval_valid_v1')
 .replaceAll('ue_external_office_valid','ue_external_packet_office_valid_v1')
const standingStart=EXTERNAL_OFFICE_VALID_BODY.indexOf('  IF live_membership THEN\n')
const standingEnd=EXTERNAL_OFFICE_VALID_BODY.indexOf('  FOR m IN SELECT',standingStart)
if(standingStart<0||standingEnd<standingStart||!EXTERNAL_OFFICE_VALID_BODY.slice(standingStart,standingEnd).includes('ue_authority_membership_rows'))
 throw Error('External packet office proof requires exact current bounded-standing reconciliation')
if(EXTERNAL_OFFICE_VALID_BODY.split(EXTERNAL_READ_POWER.replaceAll('.','[.]')).length!==2)
 throw Error('External packet purpose-power source changed')
// Canonical live standing comes only through the NEW fixed packet bridges.
// This owner receives no EXECUTE on generic old authentication helpers.
const office=rename(EXTERNAL_OFFICE_VALID_BODY.slice(0,standingStart)+EXTERNAL_OFFICE_VALID_BODY.slice(standingEnd))
 .replaceAll(EXTERNAL_READ_POWER.replaceAll('.','[.]'),EXTERNAL_PACKET_POWER.replaceAll('.','[.]'))
const compactKey=`
DECLARE result text:='';point integer;high integer;low integer;
BEGIN
 FOR position IN 1..char_length(value) LOOP
  point:=ascii(substr(value,position,1));
  IF point<=65535 THEN result:=result||lpad(to_hex(point),4,'0');
  ELSE high:=55296+(point-65536)/1024;low:=56320+mod(point-65536,1024);
   result:=result||lpad(to_hex(high),4,'0')||lpad(to_hex(low),4,'0');END IF;
 END LOOP;
 RETURN decode(result,'hex');
END;
`
/** Packet digests use compact JS JSON and UTF16 key ordering; institutional
 * audit/binding hashes retain the distinct existing Python JSON encoding. */
const compactJson=`
DECLARE kind text:=jsonb_typeof(value);result text;item record;first_item boolean:=true;number_value numeric;
BEGIN
 IF value IS NULL OR kind='null' THEN RETURN 'null';END IF;
 IF kind IN('string','boolean') THEN RETURN value::text;END IF;
 IF kind='number' THEN
  number_value:=(value::text)::numeric;
  IF number_value<>trunc(number_value) OR abs(number_value)>9007199254740991
   THEN RAISE EXCEPTION 'EXTERNAL_PACKET_SAFE_INTEGER_SOURCE_REQUIRED' USING ERRCODE='22023';END IF;
  RETURN trunc(number_value)::text;
 END IF;
 IF kind='array' THEN
  result:='[';
  FOR item IN SELECT element FROM jsonb_array_elements(value) WITH ORDINALITY AS a(element,ordinal) ORDER BY ordinal LOOP
   IF NOT first_item THEN result:=result||',';END IF;first_item:=false;
   result:=result||public.ue_external_packet_compact_json_v1(item.element);
  END LOOP;RETURN result||']';
 END IF;
 IF kind='object' THEN
  result:='{';
  FOR item IN SELECT key,entry FROM jsonb_each(value) AS o(key,entry) ORDER BY public.ue_external_packet_json_key_v1(key) LOOP
   IF NOT first_item THEN result:=result||',';END IF;first_item:=false;
   result:=result||to_jsonb(item.key)::text||':'||public.ue_external_packet_compact_json_v1(item.entry);
  END LOOP;RETURN result||'}';
 END IF;
 RAISE EXCEPTION 'EXTERNAL_PACKET_SOURCE_JSON_INVALID' USING ERRCODE='22023';
END;
`

export const EXTERNAL_PACKET_AUTHORIZER_SCOPE_BODY=`
DECLARE scoped jsonb;q record;allowed boolean:=false;prior_request text:=current_setting('ue.external_packet_request',true);
 prior_org text:=current_setting('ue.external_packet_org',true);
BEGIN
 scoped:=public.ue_external_packet_scope_v1(requested_request_id);IF scoped IS NULL THEN RETURN false;END IF;
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 IF FOUND THEN
  PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
  SELECT EXISTS(SELECT FROM public.ue_authority_approval_requests r JOIN public.ue_authority_approval_decisions d
   ON d.organization_id=r.organization_id AND d.approval_request_id=r.id
   WHERE r.organization_id=q.organization_id AND r.id=approved_request_id AND r.id=(q.binding->>'approvalRequestId')::uuid
    AND r.subject_type='${EXTERNAL_PACKET_AUTHORIZATION}:'||q.binding_sha256 AND r.subject_id=q.grievance_id
    AND r.proposed_by=q.issuer_user_id AND r.subject_author_id=q.represented_member_user_id
    AND d.approver_user_id=authorizer_id AND d.authority_line_user_id=authorizer_id
    AND d.decision='approved' AND d.delegation_id IS NULL
    AND (q.binding->'approverUserIds') ? authorizer_id
    AND authorizer_id<>ALL(ARRAY[q.issuer_user_id,q.represented_member_user_id,q.representative_user_id])
    AND public.ue_external_packet_approval_valid_v1(q.organization_id,r.id,r.subject_type,r.subject_id,
      r.proposed_by,r.subject_author_id,1)) INTO allowed;
 END IF;
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);RETURN allowed IS TRUE;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);RAISE;
END;
`
export const EXTERNAL_PACKET_INSTITUTION_VALID_BODY=`
DECLARE scoped jsonb;q record;r record;d record;votes integer:=0;power text;valid boolean:=false;
 prior_request text:=current_setting('ue.external_packet_request',true);prior_org text:=current_setting('ue.external_packet_org',true);
BEGIN
 scoped:=public.ue_external_packet_scope_v1(requested_request_id);IF scoped IS NULL THEN RETURN false;END IF;
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT * INTO q FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 IF FOUND THEN
 PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
 <<institution>> BEGIN
  SELECT * INTO r FROM public.ue_authority_approval_requests WHERE organization_id=q.organization_id AND id=(q.binding->>'approvalRequestId')::uuid;
  IF NOT FOUND OR r.subject_type IS DISTINCT FROM '${EXTERNAL_PACKET_AUTHORIZATION}:'||q.binding_sha256
   OR r.subject_id<>q.grievance_id OR r.proposed_by<>q.issuer_user_id OR r.subject_author_id IS DISTINCT FROM q.represented_member_user_id
   OR r.risk_class IS DISTINCT FROM (q.binding->>'riskClass') OR r.required_approvals IS DISTINCT FROM (q.binding->>'requiredApprovals')::integer
   OR to_jsonb(r.named_approver_ids) IS DISTINCT FROM (q.binding->'approverUserIds')
   OR NOT(q.representative_user_id=ANY(r.adverse_user_ids))
   OR public.ue_external_packet_approval_valid_v1(q.organization_id,r.id,r.subject_type,r.subject_id,r.proposed_by,r.subject_author_id,1) IS NOT TRUE
   THEN EXIT institution;END IF;
  power:='${EXTERNAL_PACKET_POWER}:'||r.risk_class||':'||r.required_approvals::text;
  FOR d IN SELECT * FROM public.ue_authority_approval_decisions WHERE organization_id=q.organization_id AND approval_request_id=r.id LOOP
   IF d.decision<>'approved' OR d.delegation_id IS NOT NULL OR d.authority_line_user_id<>d.approver_user_id
    OR NOT isfinite(d.decided_at) OR d.decided_at<r.created_at OR d.decided_at>r.decided_at
    OR d.approver_user_id=ANY(r.adverse_user_ids) OR NOT(d.approver_user_id=ANY(r.named_approver_ids))
    OR d.approver_user_id=ANY(ARRAY[q.issuer_user_id,q.represented_member_user_id,q.representative_user_id])
    OR public.ue_external_packet_authorizer_live_v1(q.id,r.id,d.approver_user_id) IS NOT TRUE
    OR public.ue_external_packet_office_valid_v1(q.organization_id,q.grievance_id,d.approver_user_id,power,d.decided_at,q.expires_at) IS NOT TRUE
    OR public.ue_external_packet_authority_event_v1(q.organization_id,'ue_authority_approval_decisions',d.id,'INSERT',to_jsonb(d),NULL) IS NOT TRUE
    THEN votes:=0;EXIT institution;END IF;
   votes:=votes+1;
  END LOOP;
  valid:=votes>=r.required_approvals;
 END institution;
 END IF;
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);
 RETURN valid IS TRUE;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);RAISE;
END;
`
export const EXTERNAL_PACKET_INSTITUTION_FUNCTIONS=[
 {name:'ue_external_packet_json_key_v1',args:'value text',returns:'bytea',body:compactKey,volatility:'i',securityDefiner:false,callers:[EXTERNAL_PACKET_OWNER]},
 {name:'ue_external_packet_compact_json_v1',args:'value jsonb',returns:'text',body:compactJson,volatility:'i',securityDefiner:false,callers:[EXTERNAL_PACKET_OWNER]},
 {name:'ue_external_packet_json_v1',args:'value jsonb',returns:'text',body:rename(EXTERNAL_AUDIT_JSON_BODY),volatility:'i',securityDefiner:false,callers:[EXTERNAL_PACKET_OWNER]},
 {name:'ue_external_packet_authority_event_v1',args:'row_org uuid, target_source_table text, target_source_id uuid, target_operation text, expected_after jsonb, expected_before jsonb',returns:'boolean',body:rename(EXTERNAL_AUTHORITY_EVENT_BODY),volatility:'v',securityDefiner:false,callers:[EXTERNAL_PACKET_OWNER]},
 {name:'ue_external_packet_approval_valid_v1',args:'row_org uuid, request_id uuid, expected_subject_type text, expected_subject_id uuid, proposer text, author text, minimum_votes integer',returns:'boolean',body:rename(EXTERNAL_APPROVAL_VALID_BODY),volatility:'v',securityDefiner:false,callers:[EXTERNAL_PACKET_OWNER]},
 {name:'ue_external_packet_office_valid_v1',args:'row_org uuid, case_id uuid, person text, power text, authorized_at timestamptz, until_at timestamptz',returns:'boolean',body:office,volatility:'v',securityDefiner:false,callers:[EXTERNAL_PACKET_OWNER]},
 {name:'ue_external_packet_authorizer_scope_v1',args:'requested_request_id uuid, approved_request_id uuid, authorizer_id text',returns:'boolean',body:EXTERNAL_PACKET_AUTHORIZER_SCOPE_BODY,volatility:'v',securityDefiner:true,callers:[EXTERNAL_PACKET_OWNER,CASE_AUTHORITY_READER_ROLE]},
 {name:'ue_external_packet_institution_valid_v1',args:'requested_request_id uuid',returns:'boolean',body:EXTERNAL_PACKET_INSTITUTION_VALID_BODY,volatility:'v',securityDefiner:true,callers:[EXTERNAL_PACKET_OWNER]},
].map(fn=>({...fn,schema:'public',owner:EXTERNAL_PACKET_OWNER,searchPath:['pg_catalog']}))
export function compileExternalPacketInstitutionSql(){
 return EXTERNAL_PACKET_INSTITUTION_FUNCTIONS.map(fn=>{
  const args=fn.args.split(',').map(arg=>arg.trim().split(/\s+/).slice(1).join(' ')).join(','),signature=`public.${fn.name}(${args})`
  return `CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql
   ${fn.volatility==='i'?'IMMUTABLE':'VOLATILE'} SECURITY ${fn.securityDefiner?'DEFINER':'INVOKER'}
   SET search_path=pg_catalog AS $external_packet_institution$${fn.body}$external_packet_institution$;
   ALTER FUNCTION ${signature} OWNER TO ${EXTERNAL_PACKET_OWNER};
   REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
   ${fn.callers.includes(CASE_AUTHORITY_READER_ROLE)?`GRANT EXECUTE ON FUNCTION ${signature} TO ${CASE_AUTHORITY_READER_ROLE};`:''}`
 }).join('\n')
}
