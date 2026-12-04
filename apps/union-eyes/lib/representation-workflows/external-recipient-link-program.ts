/** One-use code consumption records a PENDING documentary recipient. No matter
 * grant, document grant, active representation or packet release is created. */
import {EXTERNAL_PACKET_OWNER} from './external-packet-owner'
import {CASE_AUTHORITY_READER_ROLE} from '@/db/auth/case-authority-reader-schema'
import {EXTERNAL_RECIPIENT_CODE_OPERATION} from './external-recipient-code'
const op=EXTERNAL_RECIPIENT_CODE_OPERATION
const iso=(value:string)=>`to_char((${value}) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const save=`prior_code text:=current_setting('ue.external_recipient_code',true);
 prior_org text:=current_setting('ue.external_packet_org',true);prior_case text:=current_setting('ue.external_packet_case',true);`
const restore=`PERFORM set_config('ue.external_recipient_code',coalesce(prior_code,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_case,''),true);`
export const EXTERNAL_RECIPIENT_OPERATION_READ_PREDICATE=`operation='${op}'
 AND organization_id::text=NULLIF(current_setting('app.current_org_id',true),'')
 AND actor=NULLIF(current_setting('app.current_user_id',true),'') AND result->>'phase'='consumed'
 AND (result->>'caseId')=NULLIF(current_setting('ue.external_packet_case',true),'')
 AND (idempotency_key=('external-recipient-code:claim:'||NULLIF(current_setting('ue.external_recipient_operation',true),''))
  OR current_setting('ue.external_recipient_list',true)='1')`
export const EXTERNAL_RECIPIENT_LINK_LIST_BODY=`
DECLARE ${save} prior_list text:=current_setting('ue.external_recipient_list',true);result jsonb;
BEGIN
 IF public.ue_external_recipient_context_allowed_v1(requested_case_id) IS NOT TRUE THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_org',current_setting('app.current_org_id',true),true);
 PERFORM set_config('ue.external_packet_case',requested_case_id::text,true);PERFORM set_config('ue.external_recipient_list','1',true);
 WITH rows AS(SELECT r.id,r.result->>'operationId' operation_id,r.created_at FROM public.ue_authority_requests r
  WHERE r.organization_id::text=current_setting('app.current_org_id',true) AND r.actor=current_setting('app.current_user_id',true)
   AND r.operation='${op}' AND r.result->>'phase'='consumed' AND r.result->>'caseId'=requested_case_id::text
  ORDER BY r.created_at DESC,r.id DESC LIMIT 101)
 SELECT jsonb_build_object('organizationId',current_setting('app.current_org_id',true),'caseId',requested_case_id,
  'intents',(SELECT coalesce(jsonb_agg(jsonb_build_object('receiptId',p.id,'operationId',p.operation_id,'recordedAt',${iso('p.created_at')})
   ORDER BY p.created_at DESC,p.id DESC),'[]'::jsonb) FROM(SELECT * FROM rows ORDER BY created_at DESC,id DESC LIMIT 100)p),
  'hasMore',(SELECT count(*)>100 FROM rows)) INTO result;
 ${restore}PERFORM set_config('ue.external_recipient_list',coalesce(prior_list,''),true);RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}PERFORM set_config('ue.external_recipient_list',coalesce(prior_list,''),true);RAISE;END;`
export const EXTERNAL_RECIPIENT_LINK_RECEIPT_SOURCE_BODY=`
#variable_conflict use_variable
DECLARE ${save} prior_operation text:=current_setting('ue.external_recipient_operation',true);result jsonb;
BEGIN
 IF requested_case_id IS NULL OR requested_operation_id IS NULL THEN RETURN NULL;END IF;
 PERFORM set_config('ue.external_packet_org',coalesce(current_setting('app.current_org_id',true),''),true);
 PERFORM set_config('ue.external_packet_case',requested_case_id::text,true);
 PERFORM set_config('ue.external_recipient_operation',requested_operation_id::text,true);
 SELECT jsonb_build_object('receiptId',r.id,'organizationId',r.organization_id,'actorUserId',r.actor,'source',r.result)
 INTO result FROM public.ue_authority_requests r WHERE r.operation='${op}'
  AND r.organization_id::text=NULLIF(current_setting('app.current_org_id',true),'')
  AND r.actor=NULLIF(current_setting('app.current_user_id',true),'') AND r.result->>'phase'='consumed'
  AND r.result->>'caseId'=requested_case_id::text AND r.result->>'operationId'=requested_operation_id::text
  AND r.idempotency_key=('external-recipient-code:claim:'||requested_operation_id::text);
 ${restore}PERFORM set_config('ue.external_recipient_operation',coalesce(prior_operation,''),true);RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}PERFORM set_config('ue.external_recipient_operation',coalesce(prior_operation,''),true);RAISE;END;`
export const EXTERNAL_RECIPIENT_LINK_READ_BODY=`
DECLARE ${save} receipt jsonb;status text;result jsonb;
BEGIN
 IF public.ue_external_recipient_link_receipt_allowed_v1(requested_case_id,requested_operation_id) IS NOT TRUE THEN RETURN NULL;END IF;
 receipt:=public.ue_external_recipient_link_receipt_source_v1(requested_case_id,requested_operation_id);
 IF receipt IS NOT NULL THEN
  PERFORM set_config('ue.external_packet_org',receipt->>'organizationId',true);PERFORM set_config('ue.external_packet_case',requested_case_id::text,true);
  SELECT r.status::text INTO status FROM public.representation_authorities r
   WHERE r.organization_id=(receipt->>'organizationId')::uuid AND r.id=(receipt->>'receiptId')::uuid AND r.matter_id=requested_case_id
    AND r.created_by=(receipt->>'actorUserId') AND (r.metadata->'externalPacketRecipientClaim') IS NOT DISTINCT FROM (receipt->'source');
  IF NOT FOUND THEN RAISE EXCEPTION 'RECIPIENT_LINK_READBACK_SOURCE_MISMATCH' USING ERRCODE='23514';END IF;
  result:=jsonb_build_object('receiptId',receipt->>'receiptId','source',receipt->'source','status',status);
 END IF;
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`
export const EXTERNAL_RECIPIENT_LINK_PREVIEW_BODY=`
DECLARE context jsonb;
BEGIN
 context:=public.ue_external_recipient_source_v1(requested_case_id,requested_code_id,token_sha256,
  public.ue_external_recipient_terminal_id_v1(requested_code_id));
 RETURN context;
END;`
export const EXTERNAL_RECIPIENT_LINK_BODY=`
#variable_conflict use_variable
DECLARE ${save} context jsonb;terminal jsonb;source jsonb;value jsonb;authority_id uuid;at timestamptz;
 actor text:=NULLIF(current_setting('app.current_user_id',true),'');org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
BEGIN
 authority_id:=public.ue_external_recipient_terminal_id_v1(requested_code_id);
 context:=public.ue_external_recipient_source_v1(requested_case_id,requested_code_id,token_sha256,authority_id);
 IF context IS NULL THEN RETURN NULL;END IF;
 IF requested_operation_id IS NULL OR source_reference IS NULL OR length(btrim(source_reference)) NOT BETWEEN 1 AND 2000
  OR source_reference<>btrim(source_reference) OR source_reference ~ '[[:cntrl:]]'
  OR isfinite(effective_at) IS NOT TRUE OR isfinite(expires_at) IS NOT TRUE OR effective_at>=expires_at
  OR expires_at<=clock_timestamp() THEN RAISE EXCEPTION 'RECIPIENT_LINK_INPUT_INVALID' USING ERRCODE='22023';END IF;
 terminal:=context->'terminal';source:=context->'code';
 IF terminal IS NOT NULL AND terminal<>'null'::jsonb THEN
  value:=terminal->'payload';
  IF (terminal->>'id') IS DISTINCT FROM authority_id::text OR (terminal->>'recordedBy') IS DISTINCT FROM actor
   OR (value->>'operationId') IS DISTINCT FROM requested_operation_id::text
   OR (value->>'authoritySource') IS DISTINCT FROM source_reference
   OR (value->>'authorityEffectiveAt')::timestamptz IS DISTINCT FROM date_trunc('milliseconds',effective_at)
   OR (value->>'authorityExpiresAt')::timestamptz IS DISTINCT FROM date_trunc('milliseconds',expires_at)
   OR (value->>'representedMemberUserId') IS DISTINCT FROM (context->>'representedMemberUserId')
   OR (value->>'representedDirectoryId') IS DISTINCT FROM (context->>'representedDirectoryId')
   OR (value->>'identityLineageSha256') IS DISTINCT FROM (context->>'identityLineageSha256')
   THEN RAISE EXCEPTION 'RECIPIENT_LINK_OPERATION_CONFLICT' USING ERRCODE='23505';END IF;
  RETURN jsonb_build_object('receiptId',authority_id,'source',value,'recordedNow',false);
 END IF;
 PERFORM set_config('ue.external_recipient_code',requested_code_id::text,true);
 PERFORM set_config('ue.external_packet_org',org::text,true);PERFORM set_config('ue.external_packet_case',requested_case_id::text,true);
 PERFORM pg_advisory_xact_lock(hashtextextended('audit_logs:'||org::text,0));
 at:=date_trunc('milliseconds',clock_timestamp());
 value:=jsonb_build_object('version',1,'phase','consumed','codeId',requested_code_id,'codeOrganizationId',source->>'organizationId',
  'recipientUserId',source->>'recipientUserId','tokenSha256',token_sha256,'recordedAt',${iso('at')},
  'sourceOrganizationId',org,'caseId',requested_case_id,'representationAuthorityId',authority_id,'operationId',requested_operation_id,
  'representedMemberUserId',context->>'representedMemberUserId','representedDirectoryId',context->>'representedDirectoryId',
  'identityLineageSha256',context->'identityLineageSha256','authoritySource',source_reference,
  'authorityEffectiveAt',${iso("date_trunc('milliseconds',effective_at)")},'authorityExpiresAt',${iso("date_trunc('milliseconds',expires_at)")});
 INSERT INTO public.representation_authorities(id,organization_id,matter_type,matter_id,represented_person_id,
  representative_user_id,representative_organization_id,scope,source,status,effective_at,expires_at,created_by,created_at,updated_at,metadata)
 VALUES(authority_id,org,'grievance',requested_case_id,(context->>'representedDirectoryId')::uuid,
  source->>'recipientUserId',(source->>'organizationId')::uuid,ARRAY['national_lro_handoff'],source_reference,'pending',
  date_trunc('milliseconds',effective_at),date_trunc('milliseconds',expires_at),actor,at,at,
  jsonb_build_object('externalPacketRecipientClaim',value));
 INSERT INTO public.ue_authority_requests(id,organization_id,idempotency_key,operation,request_hash,actor,result,created_at)
 VALUES(authority_id,org,'external-recipient-code:claim:'||requested_operation_id::text,'${op}',
  encode(sha256(convert_to(value::text,'UTF8')),'hex'),actor,value,at);
 ${restore}RETURN jsonb_build_object('receiptId',authority_id,'source',value,'recordedNow',true);
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;`
/** Source/recipient/current authority revalidation is repeated at deferred audit
 * settlement, not merely by the HTTP wrapper. Caller holds the full read set. */
export const EXTERNAL_RECIPIENT_CONSUME_CHECKS=`
 DECLARE prior_link_org text:=current_setting('ue.external_packet_org',true);prior_link_case text:=current_setting('ue.external_packet_case',true);
 BEGIN
  PERFORM set_config('ue.external_packet_org',NEW.organization_id::text,true);PERFORM set_config('ue.external_packet_case',NEW.result->>'caseId',true);
  context:=public.ue_external_recipient_source_v1((NEW.result->>'caseId')::uuid,code_id,
   NEW.result->>'tokenSha256',public.ue_external_recipient_terminal_id_v1(code_id));
  IF context IS NULL OR (NEW.result->>'sourceOrganizationId') IS DISTINCT FROM NEW.organization_id::text
   OR (NEW.result->>'codeOrganizationId') IS DISTINCT FROM (context->>'recipientOrganizationId')
   OR (NEW.result->>'recipientUserId') IS DISTINCT FROM (context->>'recipientUserId')
   OR (NEW.result->>'representedMemberUserId') IS DISTINCT FROM (context->>'representedMemberUserId')
   OR (NEW.result->>'representedDirectoryId') IS DISTINCT FROM (context->>'representedDirectoryId')
   OR (NEW.result->>'identityLineageSha256') IS DISTINCT FROM (context->>'identityLineageSha256')
   OR NEW.id IS DISTINCT FROM public.ue_external_recipient_terminal_id_v1(code_id)
   OR (NEW.result->>'representationAuthorityId') IS DISTINCT FROM NEW.id::text
   OR NEW.idempotency_key IS DISTINCT FROM ('external-recipient-code:claim:'||(NEW.result->>'operationId'))
   OR (NEW.result->>'operationId') IS NULL OR ((NEW.result->>'operationId')::uuid)::text IS DISTINCT FROM (NEW.result->>'operationId')
   OR NOT(NEW.result ? 'identityLineageSha256')
   OR (SELECT count(*) FROM jsonb_object_keys(NEW.result))<>17
   OR isfinite((NEW.result->>'recordedAt')::timestamptz) IS NOT TRUE
   OR (NEW.result->>'recordedAt')::timestamptz IS DISTINCT FROM NEW.created_at
   OR NEW.created_at>clock_timestamp()
   THEN RAISE EXCEPTION 'RECIPIENT_CODE_SOURCE_CLAIM_DENIED' USING ERRCODE='42501';END IF;
  SELECT r.id,r.organization_id,r.matter_type,r.matter_id,r.represented_person_id,r.representative_user_id,
   r.representative_organization_id,r.scope,r.source,r.status,r.effective_at,r.expires_at,r.created_by,r.metadata,r.revoked_at
   INTO authority FROM public.representation_authorities r WHERE r.organization_id=NEW.organization_id AND r.id=NEW.id;
  IF NOT FOUND OR authority.matter_type::text<>'grievance' OR authority.matter_id IS DISTINCT FROM (NEW.result->>'caseId')::uuid
   OR authority.represented_person_id IS DISTINCT FROM (context->>'representedDirectoryId')::uuid
   OR authority.representative_user_id IS DISTINCT FROM (context->>'recipientUserId')
   OR authority.representative_organization_id IS DISTINCT FROM (context->>'recipientOrganizationId')::uuid
   OR authority.status::text<>'pending' OR authority.revoked_at IS NOT NULL OR authority.created_by IS DISTINCT FROM NEW.actor
   OR authority.scope IS DISTINCT FROM ARRAY['national_lro_handoff']::text[]
   OR authority.source IS DISTINCT FROM (NEW.result->>'authoritySource')
   OR authority.effective_at IS DISTINCT FROM (NEW.result->>'authorityEffectiveAt')::timestamptz
   OR authority.expires_at IS DISTINCT FROM (NEW.result->>'authorityExpiresAt')::timestamptz
   OR authority.metadata IS DISTINCT FROM jsonb_build_object('externalPacketRecipientClaim',NEW.result)
   THEN RAISE EXCEPTION 'RECIPIENT_CODE_PENDING_RECORD_REQUIRED' USING ERRCODE='23514';END IF;
  PERFORM set_config('ue.external_packet_org',coalesce(prior_link_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_link_case,''),true);
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('ue.external_packet_org',coalesce(prior_link_org,''),true);PERFORM set_config('ue.external_packet_case',coalesce(prior_link_case,''),true);RAISE;END;
`
export const EXTERNAL_RECIPIENT_PENDING_GUARD_BODY=`
DECLARE value jsonb;context jsonb;
BEGIN
 IF TG_OP<>'INSERT' THEN
  IF OLD.metadata ? 'externalPacketRecipientClaim' OR (TG_OP='UPDATE' AND NEW.metadata ? 'externalPacketRecipientClaim')
   THEN RAISE EXCEPTION 'RECIPIENT_PENDING_RECORD_REQUIRES_GOVERNED_LIFECYCLE' USING ERRCODE='42501';END IF;RETURN NEW;
 END IF;
 IF NOT coalesce(NEW.metadata ? 'externalPacketRecipientClaim',false) THEN RETURN NEW;END IF;
 IF current_user<>'${EXTERNAL_PACKET_OWNER}' OR NEW.created_by IS DISTINCT FROM NULLIF(current_setting('app.current_user_id',true),'')
  OR NEW.organization_id::text IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
  THEN RAISE EXCEPTION 'RECIPIENT_PENDING_SOURCE_ACTOR_REQUIRED' USING ERRCODE='42501';END IF;
 value:=NEW.metadata->'externalPacketRecipientClaim';
 context:=public.ue_external_recipient_source_v1(NEW.matter_id,(value->>'codeId')::uuid,value->>'tokenSha256',NEW.id);
 IF context IS NULL OR NEW.status::text<>'pending' OR NEW.revoked_at IS NOT NULL OR NEW.revoked_by IS NOT NULL
  OR NEW.superseded_by_authority_id IS NOT NULL OR NEW.evidence_document_id IS NOT NULL
  OR NEW.matter_type::text<>'grievance' OR NEW.scope IS DISTINCT FROM ARRAY['national_lro_handoff']::text[]
  OR NEW.representative_user_id IS DISTINCT FROM (context->>'recipientUserId')
  OR NEW.representative_organization_id IS DISTINCT FROM (context->>'recipientOrganizationId')::uuid
  OR NEW.represented_person_id IS DISTINCT FROM (context->>'representedDirectoryId')::uuid
  OR NEW.metadata IS DISTINCT FROM jsonb_build_object('externalPacketRecipientClaim',value)
  OR NEW.source IS DISTINCT FROM (value->>'authoritySource')
  OR NEW.effective_at IS DISTINCT FROM (value->>'authorityEffectiveAt')::timestamptz
  OR NEW.expires_at IS DISTINCT FROM (value->>'authorityExpiresAt')::timestamptz
  OR NEW.created_at IS DISTINCT FROM (value->>'recordedAt')::timestamptz OR NEW.updated_at IS DISTINCT FROM NEW.created_at
  THEN RAISE EXCEPTION 'RECIPIENT_PENDING_TUPLE_DENIED' USING ERRCODE='23514';END IF;
 RETURN NEW;END;`
export const EXTERNAL_RECIPIENT_LINK_COLUMNS=['id','organization_id','matter_type','matter_id','represented_person_id','representative_user_id',
 'representative_organization_id','scope','source','status','effective_at','expires_at','created_by','created_at','updated_at','metadata',
 'revoked_at','revoked_by','superseded_by_authority_id','evidence_document_id'] as const
export const EXTERNAL_RECIPIENT_LINK_POLICIES=[
 {name:'ue_packet_recipient_link_read',command:'SELECT'},
 {name:'ue_packet_recipient_link_insert',command:'INSERT'},
] as const
export const EXTERNAL_RECIPIENT_LINK_FUNCTIONS=[
 {name:'ue_external_recipient_link_list_v1',args:'requested_case_id uuid',returns:'jsonb',body:EXTERNAL_RECIPIENT_LINK_LIST_BODY,public:true},
 {name:'ue_external_recipient_context_v1',args:'requested_case_id uuid',returns:'boolean',body:`BEGIN RETURN public.ue_external_recipient_context_allowed_v1(requested_case_id) IS TRUE;END;`,public:true},
 {name:'ue_external_recipient_link_receipt_source_v1',args:'requested_case_id uuid, requested_operation_id uuid',returns:'jsonb',body:EXTERNAL_RECIPIENT_LINK_RECEIPT_SOURCE_BODY,public:false},
 {name:'ue_external_recipient_link_read_v1',args:'requested_case_id uuid, requested_operation_id uuid',returns:'jsonb',body:EXTERNAL_RECIPIENT_LINK_READ_BODY,public:true},
 {name:'ue_external_recipient_preview_v1',args:'requested_case_id uuid, requested_code_id uuid, token_sha256 text',returns:'jsonb',body:EXTERNAL_RECIPIENT_LINK_PREVIEW_BODY,public:true},
 {name:'ue_external_recipient_link_v1',args:'requested_case_id uuid, requested_code_id uuid, token_sha256 text, requested_operation_id uuid, source_reference text, effective_at timestamptz, expires_at timestamptz',returns:'jsonb',body:EXTERNAL_RECIPIENT_LINK_BODY,public:true},
 {name:'ue_guard_external_recipient_pending_v1',args:'',returns:'trigger',body:EXTERNAL_RECIPIENT_PENDING_GUARD_BODY,public:false},
].map(f=>({...f,schema:'public',owner:EXTERNAL_PACKET_OWNER,securityDefiner:f.name!=='ue_guard_external_recipient_pending_v1',volatility:'v',searchPath:['pg_catalog'],
 callers:f.public?['union_eyes_runtime']:f.name==='ue_external_recipient_link_receipt_source_v1'?[CASE_AUTHORITY_READER_ROLE]:[]}))
export function compileExternalRecipientLinkSql(){
 const signature=(f:typeof EXTERNAL_RECIPIENT_LINK_FUNCTIONS[number])=>`public.${f.name}(${f.args.split(',').filter(Boolean).map(v=>v.trim().split(/\s+/).slice(1).join(' ')).join(',')})`
 const create=EXTERNAL_RECIPIENT_LINK_FUNCTIONS.map(f=>{
  return `CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns} LANGUAGE plpgsql VOLATILE SECURITY ${f.securityDefiner?'DEFINER':'INVOKER'}
   SET search_path=pg_catalog AS $recipient_link$${f.body}$recipient_link$;`
 }).join('\n')
 return create+`\nGRANT SELECT(${EXTERNAL_RECIPIENT_LINK_COLUMNS.join(',')}),INSERT(${EXTERNAL_RECIPIENT_LINK_COLUMNS.join(',')})
  ON public.representation_authorities TO ${EXTERNAL_PACKET_OWNER};\n`
  +EXTERNAL_RECIPIENT_LINK_POLICIES.map(p=>`CREATE POLICY ${p.name} ON public.representation_authorities FOR ${p.command}
   TO ${EXTERNAL_PACKET_OWNER} ${p.command==='SELECT'?'USING':'WITH CHECK'}(organization_id::text=NULLIF(current_setting('ue.external_packet_org',true),'')
    AND matter_type::text='grievance' AND matter_id::text=NULLIF(current_setting('ue.external_packet_case',true),''));`).join('\n')
  +`\nCREATE POLICY ue_packet_recipient_pending_runtime_private ON public.representation_authorities AS RESTRICTIVE FOR SELECT
   TO union_eyes_runtime,union_eyes_system USING(NOT coalesce(metadata ? 'externalPacketRecipientClaim',false));\n`
  +`\nCREATE TRIGGER ue_external_recipient_pending_guard BEFORE INSERT OR UPDATE OR DELETE ON public.representation_authorities
   FOR EACH ROW EXECUTE FUNCTION public.ue_guard_external_recipient_pending_v1();\n`
  +EXTERNAL_RECIPIENT_LINK_FUNCTIONS.map(f=>`ALTER FUNCTION ${signature(f)} OWNER TO ${EXTERNAL_PACKET_OWNER};
   REVOKE ALL ON FUNCTION ${signature(f)} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
   ${f.callers.length?`GRANT EXECUTE ON FUNCTION ${signature(f)} TO ${f.callers.join(',')};`:''}`).join('\n')
}
