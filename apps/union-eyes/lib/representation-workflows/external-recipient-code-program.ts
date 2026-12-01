/** Fixed self-owned sharing-code operations on the existing request ledger.
 * The secret never enters SQL. These endpoints cannot issue representation,
 * membership, document or packet access. Source consumption is a separate
 * authority-checked command; its terminal row must use the same global key. */
import {CASE_DOMAIN_ROW_CURRENT_BODY} from '@/db/auth/case-primary-domain-guards'
import {CASE_AUTHORITY_READER_ROLE} from '@/db/auth/case-authority-reader-schema'
import {EXTERNAL_RECIPIENT_CONSUME_CHECKS,EXTERNAL_RECIPIENT_OPERATION_READ_PREDICATE} from './external-recipient-link-program'
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
import {EXTERNAL_RECIPIENT_CODE_OPERATION,EXTERNAL_RECIPIENT_CODE_TTL_SECONDS} from './external-recipient-code'
const operation=EXTERNAL_RECIPIENT_CODE_OPERATION
const ownList=`operation='${operation}' AND organization_id::text=NULLIF(current_setting('app.current_org_id',true),'')
 AND actor=NULLIF(current_setting('app.current_user_id',true),'') AND result->>'phase'='created'
 AND current_setting('ue.external_recipient_self_list',true)='1'`
const save=`prior_code text:=current_setting('ue.external_recipient_code',true);`
const restore=`PERFORM set_config('ue.external_recipient_code',coalesce(prior_code,''),true);`
const actor=`actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;`
const iso=(value:string)=>`to_char((${value}) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const open=`IF public.ue_external_packet_verified_self_v1() IS NOT TRUE THEN RETURN NULL;END IF;
 IF requested_code_id IS NULL THEN RETURN NULL;END IF;
 IF requested_code_id::text !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  THEN RAISE EXCEPTION 'RECIPIENT_CODE_ID_INVALID' USING ERRCODE='22023';END IF;
 PERFORM set_config('ue.external_recipient_code',requested_code_id::text,true);
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource::text,0))
 FROM (SELECT resource FROM unnest(ARRAY[requested_code_id,public.ue_external_recipient_terminal_id_v1(requested_code_id)]) resource ORDER BY resource) resources;`
const fetch=`SELECT r.id,r.organization_id,r.actor,r.result,r.request_hash INTO code FROM public.ue_authority_requests r
 WHERE r.id=requested_code_id AND r.operation='${operation}' AND r.organization_id=org AND r.actor=actor
 AND r.result->>'phase'='created' AND r.result->>'recipientUserId'=actor;`
export const EXTERNAL_RECIPIENT_TERMINAL_ID_BODY=`
DECLARE value text:=encode(sha256(convert_to('ue-external-packet-recipient-terminal/1'||chr(10)||code_id::text,'UTF8')),'hex');
BEGIN
 IF code_id IS NULL THEN RETURN NULL;END IF;
 -- SHA256-derived UUIDv8, shared with the application producer.
 value:=substr(value,1,12)||'8'||substr(value,14,3)||substr('89ab',((get_byte(decode(value,'hex'),8)>>4)&3)+1,1)||substr(value,18,15);
 RETURN (substr(value,1,8)||'-'||substr(value,9,4)||'-'||substr(value,13,4)||'-'||substr(value,17,4)||'-'||substr(value,21,12))::uuid;
END;`
export const EXTERNAL_RECIPIENT_MINT_BODY=`
#variable_conflict use_variable
DECLARE ${actor}${save} code record;value jsonb;created timestamptz;request_digest text;result jsonb;recorded_now boolean:=false;
BEGIN
 ${open}
 PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||org::text,0));
 IF token_sha256 IS NULL OR token_sha256 !~ '^[a-f0-9]{64}$' THEN RAISE EXCEPTION 'RECIPIENT_CODE_INPUT_INVALID' USING ERRCODE='22023';END IF;
 ${fetch}
 IF FOUND THEN
  IF code.result->>'tokenSha256' IS DISTINCT FROM token_sha256 THEN RAISE EXCEPTION 'RECIPIENT_CODE_OPERATION_CONFLICT' USING ERRCODE='23505';END IF;
  result:=code.result;
 ELSE
  created:=date_trunc('milliseconds',clock_timestamp());
  value:=jsonb_build_object('version',1,'phase','created','codeId',requested_code_id,'organizationId',org,
   'recipientUserId',actor,'tokenSha256',token_sha256,'createdAt',${iso('created')},
   'expiresAt',${iso(`created+interval '${EXTERNAL_RECIPIENT_CODE_TTL_SECONDS} seconds'`)});
  request_digest:=encode(sha256(convert_to(value::text,'UTF8')),'hex');
  INSERT INTO public.ue_authority_requests(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at)
   VALUES(requested_code_id,org,'external-recipient-code:create:'||requested_code_id::text,'${operation}',request_digest,actor,value,created);
  result:=value;recorded_now:=true;
 END IF;
 result:=jsonb_build_object('source',result,'receiptId',requested_code_id,'recordedNow',recorded_now);
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`
export const EXTERNAL_RECIPIENT_READ_BODY=`
#variable_conflict use_variable
DECLARE ${actor}${save} code record;terminal jsonb;result jsonb;
BEGIN
 ${open}${fetch}
 IF FOUND THEN
  SELECT r.result INTO terminal FROM public.ue_authority_requests r WHERE r.id=public.ue_external_recipient_terminal_id_v1(requested_code_id)
   AND r.operation='${operation}' AND r.result->>'codeId'=requested_code_id::text;
  -- The recipient learns only whether its own code was used/revoked, never a
  -- source organization's case ID, authority ID, actor or other private data.
  result:=jsonb_build_object('source',code.result,'phase',CASE WHEN terminal IS NOT NULL THEN terminal->>'phase'
   WHEN (code.result->>'expiresAt')::timestamptz<=clock_timestamp() THEN 'expired' ELSE 'available' END);
 END IF;
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`
export const EXTERNAL_RECIPIENT_LIST_BODY=`
#variable_conflict use_variable
DECLARE ${actor} prior_list text:=current_setting('ue.external_recipient_self_list',true);value jsonb;
BEGIN
 IF public.ue_external_packet_verified_self_v1() IS NOT TRUE THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_recipient_self_list','1',true);
 WITH rows AS(SELECT r.id,r.result,r.created_at FROM public.ue_authority_requests r
  WHERE r.organization_id=org AND r.actor=actor AND r.operation='${operation}' AND r.result->>'phase'='created'
   AND (r.result->>'expiresAt')::timestamptz>clock_timestamp() ORDER BY r.created_at DESC,r.id DESC LIMIT 101)
 SELECT jsonb_build_object('organizationId',org,'recipientUserId',actor,'codes',(SELECT coalesce(jsonb_agg(jsonb_build_object('codeId',p.id,
  'createdAt',p.result->>'createdAt','expiresAt',p.result->>'expiresAt') ORDER BY p.created_at DESC,p.id DESC),'[]'::jsonb)
  FROM(SELECT * FROM rows ORDER BY created_at DESC,id DESC LIMIT 100)p),'hasMore',(SELECT count(*)>100 FROM rows)) INTO value;
 PERFORM set_config('ue.external_recipient_self_list',coalesce(prior_list,''),true);RETURN value;
EXCEPTION WHEN OTHERS THEN PERFORM set_config('ue.external_recipient_self_list',coalesce(prior_list,''),true);RAISE;END;`
export const EXTERNAL_RECIPIENT_REVOKE_BODY=`
#variable_conflict use_variable
DECLARE ${actor}${save} code record;terminal jsonb;value jsonb;at timestamptz;terminal_id uuid;result jsonb;recorded_now boolean:=false;
BEGIN
 ${open}${fetch}
 IF FOUND THEN
  PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||org::text,0));
  terminal_id:=public.ue_external_recipient_terminal_id_v1(requested_code_id);
  SELECT r.result INTO terminal FROM public.ue_authority_requests r WHERE r.id=terminal_id AND r.operation='${operation}';
  IF terminal IS NULL THEN
   at:=date_trunc('milliseconds',clock_timestamp());
   value:=jsonb_build_object('version',1,'phase','revoked','codeId',requested_code_id,'codeOrganizationId',org,
    'recipientUserId',actor,'tokenSha256',code.result->>'tokenSha256','recordedAt',${iso('at')},
    'sourceOrganizationId',NULL,'caseId',NULL,'representationAuthorityId',NULL);
   INSERT INTO public.ue_authority_requests(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at)
    VALUES(terminal_id,org,'external-recipient-code:terminal:'||requested_code_id::text,'${operation}',
     encode(sha256(convert_to(value::text,'UTF8')),'hex'),actor,value,at);
   terminal:=value;recorded_now:=true;
  END IF;
  result:=jsonb_build_object('codeId',requested_code_id,'phase',terminal->>'phase','recordedNow',recorded_now,
   'receiptId',CASE WHEN terminal->>'phase'='revoked' THEN terminal_id ELSE NULL END,
   'source',CASE WHEN terminal->>'phase'='revoked' THEN terminal ELSE NULL END);
 END IF;
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`
export const EXTERNAL_RECIPIENT_CODE_SOURCE_BODY=`
DECLARE ${save} source jsonb;terminal jsonb;result jsonb;
BEGIN
 IF requested_code_id IS NULL OR token_sha256 IS NULL OR token_sha256 !~ '^[a-f0-9]{64}$' THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_recipient_code',requested_code_id::text,true);
 SELECT r.result INTO source FROM public.ue_authority_requests r WHERE r.id=requested_code_id AND r.operation='${operation}'
  AND r.result->>'phase'='created' AND r.result->>'tokenSha256'=token_sha256
  AND r.result->>'codeId'=r.id::text AND r.result->>'organizationId'=r.organization_id::text
  AND r.result->>'recipientUserId'=r.actor AND (r.result->>'createdAt')::timestamptz<=clock_timestamp();
 IF source IS NOT NULL THEN
  SELECT jsonb_build_object('id',r.id,'recordedBy',r.actor,'payload',r.result) INTO terminal FROM public.ue_authority_requests r
   WHERE r.id=public.ue_external_recipient_terminal_id_v1(requested_code_id) AND r.operation='${operation}'
    AND r.result->>'codeId'=requested_code_id::text;
  IF (source->>'expiresAt')::timestamptz>clock_timestamp() OR (terminal->'payload'->>'phase')='consumed' THEN
   result:=jsonb_build_object('source',source,'terminal',terminal);END IF;
 END IF;
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`
const checks=`
 IF current_user<>'${EXTERNAL_PACKET_OWNER}' OR public.ue_external_packet_current_actor_v1() IS NOT TRUE
  OR NEW.actor IS DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'')
  OR NEW.organization_id::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
  OR (NEW.result->'version') IS DISTINCT FROM '1'::jsonb
  OR NEW.result->>'codeId' IS DISTINCT FROM NULLIF(current_setting('ue.external_recipient_code',true),'')
  OR (NEW.result->>'tokenSha256') IS NULL OR (NEW.result->>'tokenSha256') !~ '^[a-f0-9]{64}$'
  OR NEW.request_hash IS DISTINCT FROM encode(sha256(convert_to(NEW.result::text,'UTF8')),'hex')
  THEN RAISE EXCEPTION 'RECIPIENT_CODE_ACTOR_OR_SOURCE_DENIED' USING ERRCODE='42501';END IF;
 code_id:=(NEW.result->>'codeId')::uuid;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource::text,0))
 FROM (SELECT resource FROM unnest(ARRAY[code_id,public.ue_external_recipient_terminal_id_v1(code_id)]) resource ORDER BY resource) resources;
 IF NEW.result->>'phase'='created' THEN
  IF public.ue_external_packet_verified_self_v1() IS NOT TRUE OR (NEW.result->>'recipientUserId') IS DISTINCT FROM NEW.actor
   THEN RAISE EXCEPTION 'RECIPIENT_CODE_SELF_REQUIRED' USING ERRCODE='42501';END IF;
  IF NEW.id IS DISTINCT FROM code_id OR NEW.idempotency_key IS DISTINCT FROM 'external-recipient-code:create:'||code_id::text
   OR NEW.result->>'organizationId' IS DISTINCT FROM NEW.organization_id::text
   OR (SELECT count(*) FROM jsonb_object_keys(NEW.result))<>8 OR isfinite((NEW.result->>'createdAt')::timestamptz) IS NOT TRUE
   OR (NEW.result->>'createdAt')::timestamptz IS DISTINCT FROM NEW.created_at
   OR (NEW.result->>'createdAt')::timestamptz>clock_timestamp()
   OR (NEW.result->>'expiresAt')::timestamptz IS DISTINCT FROM NEW.created_at+interval '${EXTERNAL_RECIPIENT_CODE_TTL_SECONDS} seconds'
   OR (NEW.result->>'expiresAt')::timestamptz<=clock_timestamp()
   THEN RAISE EXCEPTION 'RECIPIENT_CODE_CREATION_INVALID' USING ERRCODE='23514';END IF;
 ELSIF NEW.result->>'phase'='revoked' THEN
  IF public.ue_external_packet_verified_self_v1() IS NOT TRUE OR (NEW.result->>'recipientUserId') IS DISTINCT FROM NEW.actor
   THEN RAISE EXCEPTION 'RECIPIENT_CODE_SELF_REQUIRED' USING ERRCODE='42501';END IF;
  SELECT result INTO source FROM public.ue_authority_requests WHERE id=code_id AND operation='${operation}'
   AND organization_id=NEW.organization_id AND actor=NEW.actor AND result->>'phase'='created';
  IF source IS NULL OR NEW.id IS DISTINCT FROM public.ue_external_recipient_terminal_id_v1(code_id)
   OR NEW.idempotency_key IS DISTINCT FROM 'external-recipient-code:terminal:'||code_id::text
   OR (SELECT count(*) FROM jsonb_object_keys(NEW.result))<>10 OR NEW.result->>'codeOrganizationId' IS DISTINCT FROM NEW.organization_id::text
   OR NEW.result->>'tokenSha256' IS DISTINCT FROM source->>'tokenSha256'
   OR NEW.result->'sourceOrganizationId' IS DISTINCT FROM 'null'::jsonb OR NEW.result->'caseId' IS DISTINCT FROM 'null'::jsonb
   OR NEW.result->'representationAuthorityId' IS DISTINCT FROM 'null'::jsonb
   OR isfinite((NEW.result->>'recordedAt')::timestamptz) IS NOT TRUE OR (NEW.result->>'recordedAt')::timestamptz IS DISTINCT FROM NEW.created_at
   OR NEW.created_at>clock_timestamp()
   THEN RAISE EXCEPTION 'RECIPIENT_CODE_REVOCATION_INVALID' USING ERRCODE='23514';END IF;
 ELSIF NEW.result->>'phase'='consumed' THEN ${EXTERNAL_RECIPIENT_CONSUME_CHECKS}
 ELSE RAISE EXCEPTION 'RECIPIENT_CODE_OUTCOME_NOT_IMPLEMENTED' USING ERRCODE='42501';END IF;
`
// Consumption is accepted only with its exact private current source proof
// and an atomically written pending representation tuple. No active grant arises.
export const EXTERNAL_RECIPIENT_CODE_GUARD_BODY=`
DECLARE code_id uuid;source jsonb;context jsonb;authority record;
BEGIN
 IF TG_OP<>'INSERT' THEN
  IF OLD.operation='${operation}' OR OLD.idempotency_key LIKE 'external-recipient-code:%'
   OR (TG_OP='UPDATE' AND (NEW.operation='${operation}' OR NEW.idempotency_key LIKE 'external-recipient-code:%'))
   THEN RAISE EXCEPTION 'RECIPIENT_CODE_APPEND_ONLY' USING ERRCODE='42501';END IF;RETURN NEW;
 END IF;
 IF NEW.operation<>'${operation}' AND NEW.idempotency_key NOT LIKE 'external-recipient-code:%' THEN RETURN NEW;END IF;
 IF NEW.operation<>'${operation}' THEN RAISE EXCEPTION 'RECIPIENT_CODE_RESERVED_KEY' USING ERRCODE='42501';END IF;
 ${checks}RETURN NEW;END;`
export const EXTERNAL_RECIPIENT_CODE_AUDIT_BODY=`
DECLARE code_id uuid;source jsonb;context jsonb;authority record;${save}
BEGIN
 IF NEW.operation<>'${operation}' THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_recipient_code',NEW.result->>'codeId',true);
 ${checks}
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.user_id=NEW.actor
  AND a.resource_type='external_recipient_code' AND a.resource_id=NEW.id::text
  AND a.action='external_recipient_code.'||(NEW.result->>'phase') AND a.details->>'requestHash'=NEW.request_hash
  AND a.details->>'codeId'=code_id::text AND public.ue_external_packet_current_audit_row_v1(a.id,a.organization_id))
  THEN RAISE EXCEPTION 'RECIPIENT_CODE_MANDATORY_AUDIT_REQUIRED' USING ERRCODE='23514';END IF;
 ${restore}RETURN NULL;EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`
export const EXTERNAL_RECIPIENT_CODE_FUNCTIONS=[
 {name:'ue_external_recipient_terminal_id_v1',args:'code_id uuid',returns:'uuid',body:EXTERNAL_RECIPIENT_TERMINAL_ID_BODY,public:false},
 {name:'ue_external_packet_row_current_v1',args:'row_xmin xid',returns:'boolean',body:CASE_DOMAIN_ROW_CURRENT_BODY,public:false},
 {name:'ue_external_recipient_code_create_v1',args:'requested_code_id uuid, token_sha256 text',returns:'jsonb',body:EXTERNAL_RECIPIENT_MINT_BODY,public:true},
 {name:'ue_external_recipient_code_read_v1',args:'requested_code_id uuid',returns:'jsonb',body:EXTERNAL_RECIPIENT_READ_BODY,public:true},
 {name:'ue_external_recipient_code_list_v1',args:'',returns:'jsonb',body:EXTERNAL_RECIPIENT_LIST_BODY,public:true},
 {name:'ue_external_recipient_code_revoke_v1',args:'requested_code_id uuid',returns:'jsonb',body:EXTERNAL_RECIPIENT_REVOKE_BODY,public:true},
 {name:'ue_external_recipient_code_source_v1',args:'requested_code_id uuid, token_sha256 text',returns:'jsonb',body:EXTERNAL_RECIPIENT_CODE_SOURCE_BODY,public:false},
 {name:'ue_guard_external_recipient_code_v1',args:'',returns:'trigger',body:EXTERNAL_RECIPIENT_CODE_GUARD_BODY,public:false},
 {name:'ue_check_external_recipient_code_audit_v1',args:'',returns:'trigger',body:EXTERNAL_RECIPIENT_CODE_AUDIT_BODY,public:false},
].map(f=>({...f,schema:'public',owner:EXTERNAL_PACKET_OWNER,securityDefiner:f.name!=='ue_guard_external_recipient_code_v1',volatility:'v',searchPath:['pg_catalog'],
 callers:f.public?['union_eyes_runtime']:['ue_external_recipient_terminal_id_v1','ue_external_recipient_code_source_v1'].includes(f.name)?[CASE_AUTHORITY_READER_ROLE]:[]}))
export const EXTERNAL_RECIPIENT_CODE_POLICIES=[
 {name:'ue_packet_recipient_code_audit_read',table:'audit_logs',command:'SELECT',restrictive:false,predicate:`
  organization_id::text=NULLIF(current_setting('app.current_org_id',true),'')
  AND user_id=NULLIF(current_setting('app.current_user_id',true),'') AND resource_type='external_recipient_code'
  AND action IN('external_recipient_code.created','external_recipient_code.revoked','external_recipient_code.consumed')
  AND resource_id::text = ANY(ARRAY[NULLIF(current_setting('ue.external_recipient_code',true),'')::text,
   public.ue_external_recipient_terminal_id_v1(NULLIF(current_setting('ue.external_recipient_code',true),'')::uuid)::text])`},
 {name:'ue_packet_recipient_code_select',table:'ue_authority_requests',command:'SELECT',restrictive:false,predicate:`operation='${operation}'
  AND id IN(NULLIF(current_setting('ue.external_recipient_code',true),'')::uuid,
   public.ue_external_recipient_terminal_id_v1(NULLIF(current_setting('ue.external_recipient_code',true),'')::uuid))`},
 {name:'ue_packet_recipient_code_select_boundary',table:'ue_authority_requests',command:'SELECT',restrictive:true,predicate:`operation='${operation}'
  AND (id IN(NULLIF(current_setting('ue.external_recipient_code',true),'')::uuid,
   public.ue_external_recipient_terminal_id_v1(NULLIF(current_setting('ue.external_recipient_code',true),'')::uuid))
   OR (${EXTERNAL_RECIPIENT_OPERATION_READ_PREDICATE}) OR (${ownList}))`},
 {name:'ue_packet_recipient_code_own_list',table:'ue_authority_requests',command:'SELECT',restrictive:false,predicate:ownList},
 {name:'ue_packet_recipient_code_own_receipt',table:'ue_authority_requests',command:'SELECT',restrictive:false,predicate:EXTERNAL_RECIPIENT_OPERATION_READ_PREDICATE},
 {name:'ue_packet_recipient_code_insert',table:'ue_authority_requests',command:'INSERT',restrictive:false,predicate:`operation='${operation}'
  AND result->>'codeId'=NULLIF(current_setting('ue.external_recipient_code',true),'')`},
 {name:'ue_packet_recipient_code_insert_boundary',table:'ue_authority_requests',command:'INSERT',restrictive:true,predicate:`operation='${operation}'
  AND result->>'codeId'=NULLIF(current_setting('ue.external_recipient_code',true),'')`},
] as const
/** Installer creates/attaches while it owns the functions, then transfers and
 * revokes. No permanent installer EXECUTE or old helper ACL change. Full role,
 * source-table grants and existing policy geometry are external constructor
 * prerequisites, not silently manufactured by this component compiler. */
export function compileExternalRecipientCodeSql(){
 const signature=(f:typeof EXTERNAL_RECIPIENT_CODE_FUNCTIONS[number])=>`public.${f.name}(${f.args.split(',').filter(Boolean).map(a=>a.trim().split(/\s+/).slice(1).join(' ')).join(',')})`
 return EXTERNAL_RECIPIENT_CODE_FUNCTIONS.map(f=>`CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns}
  LANGUAGE plpgsql VOLATILE SECURITY ${f.securityDefiner?'DEFINER':'INVOKER'} SET search_path=pg_catalog AS $recipient_code$${f.body}$recipient_code$;`).join('\n')+'\n'
  +`GRANT SELECT(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at),
   INSERT(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at) ON public.ue_authority_requests TO ${EXTERNAL_PACKET_OWNER};
   GRANT SELECT(organization_id,user_id,resource_type,resource_id,action,details) ON public.audit_logs TO ${EXTERNAL_PACKET_OWNER};\n`
  +EXTERNAL_RECIPIENT_CODE_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.${p.table} AS ${p.restrictive?'RESTRICTIVE':'PERMISSIVE'}
   FOR ${p.command} TO ${EXTERNAL_PACKET_OWNER} ${p.command==='SELECT'?'USING':'WITH CHECK'}(${p.predicate});`).join('\n')+`
 CREATE TRIGGER ue_external_recipient_code_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_authority_requests
  FOR EACH ROW EXECUTE FUNCTION public.ue_guard_external_recipient_code_v1();
 CREATE CONSTRAINT TRIGGER ue_external_recipient_code_audit AFTER INSERT ON public.ue_authority_requests
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_check_external_recipient_code_audit_v1();\n`
  +EXTERNAL_RECIPIENT_CODE_FUNCTIONS.map(f=>`ALTER FUNCTION ${signature(f)} OWNER TO ${EXTERNAL_PACKET_OWNER};
   REVOKE ALL ON FUNCTION ${signature(f)} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
   ${f.callers.length?`GRANT EXECUTE ON FUNCTION ${signature(f)} TO ${f.callers.join(',')};`:''}`).join('\n')
}
