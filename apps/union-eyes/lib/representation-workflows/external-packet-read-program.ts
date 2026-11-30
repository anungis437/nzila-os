/** Fixed participant receipt discovery/read. No file/classification permission
 * arises from a request ID; actual source release has its separate live gate. */
import {EXTERNAL_PACKET_OWNER} from './external-packet-program'
export const EXTERNAL_PACKET_LIST_BODY=`
#variable_conflict use_variable
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
 prior_actor text:=current_setting('ue.external_packet_list_actor',true);
 prior_org text:=current_setting('ue.external_packet_list_org',true);
 rows jsonb; more boolean; next_cursor jsonb; result jsonb;
BEGIN
 IF public.ue_external_packet_current_actor_v1() IS NOT TRUE THEN RETURN NULL; END IF;
 IF (after_at IS NULL)<>(after_id IS NULL) OR (after_at IS NOT NULL AND NOT isfinite(after_at))
  THEN RAISE EXCEPTION 'EXTERNAL_PACKET_CURSOR_INVALID' USING ERRCODE='22023'; END IF;
 PERFORM set_config('ue.external_packet_list_actor',actor,true);
 PERFORM set_config('ue.external_packet_list_org',org::text,true);
 -- Discovery returns only the requesting party's own immutable receipt IDs.
 -- It deliberately takes no multi-case authority locks or content snapshot.
 WITH candidate AS (
  SELECT id,created_at FROM public.ue_external_packet_requests
  WHERE ((organization_id=org AND (issuer_user_id=actor OR represented_member_user_id=actor
    OR (binding->'approverUserIds') ? actor))
   OR (representative_organization_id=org AND representative_user_id=actor))
   AND (after_at IS NULL OR (created_at,id)<(after_at,after_id))
  ORDER BY created_at DESC,id DESC LIMIT 51
 ), page AS (SELECT * FROM candidate ORDER BY created_at DESC,id DESC LIMIT 50)
 SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('requestId',id,'createdAt',created_at)
   ORDER BY created_at DESC,id DESC) FROM page),'[]'::jsonb),
  (SELECT count(*)>50 FROM candidate),
  (SELECT jsonb_build_object('createdAt',created_at,'requestId',id) FROM page ORDER BY created_at,id LIMIT 1)
 INTO rows,more,next_cursor;
 result:=jsonb_build_object('requests',rows,'hasNext',more,'cursor',CASE WHEN more THEN next_cursor ELSE NULL END);
 PERFORM set_config('ue.external_packet_list_actor',coalesce(prior_actor,''),true);
 PERFORM set_config('ue.external_packet_list_org',coalesce(prior_org,''),true);
 RETURN result;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_list_actor',coalesce(prior_actor,''),true);
 PERFORM set_config('ue.external_packet_list_org',coalesce(prior_org,''),true);RAISE;
END;
`
export const EXTERNAL_PACKET_READ_BODY=`
DECLARE party text; q record; events jsonb;result jsonb;
 prior_request text:=current_setting('ue.external_packet_request',true);
 prior_org text:=current_setting('ue.external_packet_org',true);
BEGIN
 party:=public.ue_external_packet_current_party_v1(requested_request_id);
 IF party IS NULL THEN RETURN NULL; END IF;
 -- Being named is not consent or a grant. An external recipient receives no
 -- source identity/classification metadata until the exact CURRENT release
 -- purpose is admitted by the same gate used by archive construction.
 IF party='recipient' AND public.ue_external_packet_release_eligible_v1(requested_request_id) IS NOT TRUE
  THEN RETURN NULL; END IF;
 PERFORM set_config('ue.external_packet_request',requested_request_id::text,true);
 SELECT id,organization_id,grievance_id,binding,binding_sha256 INTO q
  FROM public.ue_external_packet_requests WHERE id=requested_request_id;
 IF FOUND THEN
  PERFORM set_config('ue.external_packet_org',q.organization_id::text,true);
  -- A participant can recover its own exact command. Other parties see only
  -- the typed fields needed for consent/grant validation, never arbitrary
  -- revocation notes or another participant's release proof.
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'kind',event_kind,'operationId',operation_id,
   'recordedBy',recorded_by,'recordedAt',recorded_at,'payload',CASE
    WHEN recorded_by=NULLIF(current_setting('app.current_user_id',true),'') THEN payload
    WHEN party='recipient' AND event_kind='grant_issued' THEN jsonb_build_object('bindingSha256',payload->'bindingSha256','grant',payload->'grant')
    WHEN party='issuer' AND event_kind='member_consented' THEN jsonb_build_object(
     'bindingSha256',payload->'bindingSha256','agreeExactPurpose',payload->'agreeExactPurpose',
     'acknowledgePrivilegedContent',payload->'acknowledgePrivilegedContent',
     'acknowledgeMedicalOrThirdPartyContent',payload->'acknowledgeMedicalOrThirdPartyContent')
    ELSE NULL END) ORDER BY recorded_at,id),'[]'::jsonb)
  INTO events FROM public.ue_external_packet_events WHERE organization_id=q.organization_id AND request_id=q.id;
  result:=jsonb_build_object('requestId',q.id,'organizationId',q.organization_id,'caseId',q.grievance_id,
   'party',party,'binding',q.binding,'bindingSha256',q.binding_sha256,'events',events);
 END IF;
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);
 RETURN result;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.external_packet_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.external_packet_org',coalesce(prior_org,''),true);RAISE;
END;
`
export const EXTERNAL_PACKET_READ_FUNCTIONS=[
 {name:'ue_external_packet_list_v1',args:'after_at timestamptz DEFAULT NULL, after_id uuid DEFAULT NULL',returns:'jsonb',body:EXTERNAL_PACKET_LIST_BODY},
 {name:'ue_external_packet_read_v1',args:'requested_request_id uuid',returns:'jsonb',body:EXTERNAL_PACKET_READ_BODY},
].map(f=>({...f,schema:'public',owner:EXTERNAL_PACKET_OWNER,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['union_eyes_runtime']}))
/** The attested installer must already be executing as the prepared private
 * owner. No schema privilege, membership edge or helper ACL is changed here. */
export function compileExternalPacketReadSql(){
 return EXTERNAL_PACKET_READ_FUNCTIONS.map(fn=>{
  const args=fn.args.split(',').map(arg=>arg.trim().replace(/\s+DEFAULT NULL$/,'').split(/\s+/).slice(1).join(' ')).join(',')
  const signature=`public.${fn.name}(${args})`
  return `CREATE FUNCTION public.${fn.name}(${fn.args}) RETURNS ${fn.returns} LANGUAGE plpgsql VOLATILE SECURITY DEFINER
   SET search_path=pg_catalog AS $external_packet_read$${fn.body}$external_packet_read$;
   ALTER FUNCTION ${signature} OWNER TO ${EXTERNAL_PACKET_OWNER};
   REVOKE ALL ON FUNCTION ${signature} FROM PUBLIC,union_eyes_system;
   GRANT EXECUTE ON FUNCTION ${signature} TO union_eyes_runtime;`
 }).join('\n')
}
