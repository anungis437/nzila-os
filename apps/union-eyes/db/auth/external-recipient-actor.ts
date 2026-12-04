/** Fixed ACTUAL session/identity/export bridges shared by the recipient handshake and later packet purpose. No alternate-principal input. */
import {CASE_DOMAIN_AUTHORIZED_BODY} from './case-primary-domain-guards'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
const actionGate="requested_action NOT IN ('case:transition','case:close','case:disclose_to_member','case:comment','case:write_notes','case:assign')"
const declaration="DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');"
if(CASE_DOMAIN_AUTHORIZED_BODY.split(actionGate).length!==2||CASE_DOMAIN_AUTHORIZED_BODY.split(declaration).length!==2)
 throw Error('Fixed external packet export needs exact current case-source reconciliation')
export const EXTERNAL_RECIPIENT_ACTUAL_EXPORT_BODY=CASE_DOMAIN_AUTHORIZED_BODY
 .replace(declaration,()=>"DECLARE requested_action CONSTANT text:='case:export_sealed_evidence'; actor text:=NULLIF(current_setting('app.current_user_id',true),'');")
 .replace(actionGate,()=>"requested_action<>'case:export_sealed_evidence'")

export const EXTERNAL_RECIPIENT_ACTOR_FUNCTIONS=[
 {name:'ue_external_packet_verified_self_v1',args:'',returns:'boolean',body:`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid; allowed boolean:=false;
 prior_org text:=current_setting('ue.case_domain_org',true);prior_people text:=current_setting('ue.case_domain_people',true);
BEGIN
 IF actor IS NULL OR org IS NULL OR user_management.auth_business_org_authorized(org,NULL::text[]) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||actor,0));
 PERFORM set_config('ue.case_domain_org',org::text,true);PERFORM set_config('ue.case_domain_people',ARRAY[actor]::text,true);
 SELECT count(*)=1 AND coalesce(bool_and(m.is_active AND u.is_active AND u.lifecycle_state='active' AND u.email_verified),false)
 INTO allowed FROM user_management.users u JOIN user_management.organization_users m ON m.user_id=u.user_id
 WHERE u.user_id=actor AND m.organization_id=org;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 RETURN allowed IS TRUE;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);RAISE;
END;`},
 {name:'ue_external_packet_current_actor_v1',args:'',returns:'boolean',body:`
BEGIN
 RETURN NULLIF(current_setting('app.current_user_id',true),'') IS NOT NULL
  AND NULLIF(current_setting('app.current_org_id',true),'') IS NOT NULL
  AND user_management.auth_business_org_authorized(NULLIF(current_setting('app.current_org_id',true),'')::uuid,NULL::text[]) IS TRUE;
END;`},
 {name:'ue_external_packet_actual_export_v1',args:'row_org uuid, target_case_id uuid',returns:'boolean',body:EXTERNAL_RECIPIENT_ACTUAL_EXPORT_BODY},
].map(f=>({...f,schema:'public',owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',
 searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER]}))
