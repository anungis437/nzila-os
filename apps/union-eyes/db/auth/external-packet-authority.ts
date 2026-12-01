/** Fixed packet source eligibility, after a purpose-owned scope constructor admits the ACTUAL caller.
 * This never authenticates as a source person, accepts an action/principal argument, or changes app actor/org/bearer.
 */
import {CASE_DOMAIN_AUTHORIZED_BODY} from './case-primary-domain-guards'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {ROLE_CAPACITIES} from '../../lib/authority/capacity'
import {PACKET_RECEIPT_AUTHORITY_BODY} from './packet-lifecycle-authority'
import {EXTERNAL_PACKET_PARTY_FUNCTIONS} from './external-packet-party'
import {EXTERNAL_RECIPIENT_SOURCE_FUNCTION,EXTERNAL_RECIPIENT_CONTEXT_FUNCTION} from './external-recipient-source'
import {EXTERNAL_RECIPIENT_RECEIPT_AUTHORITY_FUNCTION} from './external-recipient-receipt'
import {EXTERNAL_PACKET_PREPARE_IDENTITY_FUNCTION} from './external-packet-prepare-identity'
import {readStructuralCasePersonSql} from './formal-person-source-interface'
import {ExternalPacketEventKindSchema} from '../../lib/representation-workflows/external-packet-contract'
import {ACTIVE_RECUSAL_SQL,ACTIVE_CASE_RESPONDENT_SQL} from '../../lib/authority/common'
const oldActor="DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');"
const oldGate="requested_action NOT IN ('case:transition','case:close','case:disclose_to_member','case:comment','case:write_notes','case:assign')"
const oldOrgProof='user_management.auth_business_org_authorized(row_org,NULL::text[])'
const delegationStart="  IF NOT primary_only AND NULLIF(current_setting('app.authority_delegation_id',true),'') IS NOT NULL THEN"
const delegationEnd="  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0))"
const emergencyStart=PACKET_RECEIPT_AUTHORITY_BODY.lastIndexOf('\n  IF NOT privileged AND member_role IN (')
const emergencyEnd=PACKET_RECEIPT_AUTHORITY_BODY.indexOf('  END decision;',emergencyStart)
if(!CASE_DOMAIN_AUTHORIZED_BODY.includes(oldActor)||!CASE_DOMAIN_AUTHORIZED_BODY.includes(oldGate)||emergencyStart<0||emergencyEnd<emergencyStart)
  throw new Error('Exact packet source eligibility needs reconciliation with the canonical constructors')
/** No source standing read is opened until the private scope has checked the real current caller and exact packet purpose.
 * A source issuer must still hold current primary disclosure authority. An external reader must already have an exact
 * active grant, own canonical recipient/organization, actual consent and no withdrawal/revocation. The scope function is
 * callable only by this canonical owner and the distinct NOLOGIN packet constructor; runtime/system never call it.
 */
function body(person:'issuerUserId'|'originalRecipientUserId',action:'case:export_sealed_evidence'|'case:read_internal'|'case:read_third_party_restricted'|'case:read_privileged'){
  let source=CASE_DOMAIN_AUTHORIZED_BODY
  const from=source.indexOf(delegationStart),to=source.indexOf(delegationEnd,from)
  if(from<0||to<from)throw new Error('Exact undelegated packet eligibility source drift')
  source=source.slice(0,from)+source.slice(to)
  source=source.replace(oldActor,()=>`DECLARE scoped jsonb; row_org uuid; target_case_id uuid;
    requested_action CONSTANT text:='${action}'; actor text;`)
    .replace(oldGate,()=>`requested_action<>'${action}'`)
    .replaceAll(oldOrgProof,'(public.ue_external_packet_scope_v1(requested_request_id) IS NOT NULL)')
    .replace('  <<decision>>',()=>`  IF user_management.auth_business_org_authorized(NULLIF(current_setting('app.current_org_id',true),'')::uuid,NULL::text[]) IS NOT TRUE THEN RETURN false; END IF;
  scoped:=public.ue_external_packet_scope_v1(requested_request_id);
  IF scoped IS NULL THEN RETURN false;END IF;
  row_org:=(scoped->>'organizationId')::uuid;target_case_id:=(scoped->>'caseId')::uuid;actor:=scoped->>'${person}';
  IF actor IS NULL THEN RETURN false;END IF;
  <<decision>>`)
    .replace('SELECT id,claim_id,member_id INTO c','SELECT id,claim_id,member_id,metadata INTO c')
    .replace('IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;',()=>`IF NOT has_grievance THEN EXIT decision;END IF;
  IF has_claim AND (c.metadata->>'escalatedGrievanceId' IS DISTINCT FROM target_case_id::text
    OR c.metadata->>'escalationKernelIdentity' IS DISTINCT FROM target_case_id::text) THEN EXIT decision;END IF;`)
  if(action==='case:read_privileged')source=source.replace('privileged:=has_grievance AND COALESCE(g.has_legal_implications,false);',
    'privileged:=true;')
  if(action==='case:read_internal')source=source.replace('  END decision;',()=>PACKET_RECEIPT_AUTHORITY_BODY.slice(emergencyStart,emergencyEnd)+'  END decision;')
  return source
}
export const EXTERNAL_PACKET_ELIGIBILITY_FUNCTIONS=[
  {name:'ue_external_packet_issuer_eligible_v1',body:body('issuerUserId','case:export_sealed_evidence')},
  {name:'ue_external_packet_issuer_internal_v1',body:body('issuerUserId','case:read_internal')},
  {name:'ue_external_packet_issuer_third_party_v1',body:body('issuerUserId','case:read_third_party_restricted')},
  {name:'ue_external_packet_issuer_privileged_v1',body:body('issuerUserId','case:read_privileged')},
  {name:'ue_external_packet_original_internal_v1',body:body('originalRecipientUserId','case:read_internal')},
  {name:'ue_external_packet_original_third_party_v1',body:body('originalRecipientUserId','case:read_third_party_restricted')},
  {name:'ue_external_packet_original_privileged_v1',body:body('originalRecipientUserId','case:read_privileged')},
].map(f=>({...f,schema:'public',args:'requested_request_id uuid',returns:'boolean',owner:CASE_AUTHORITY_READER_ROLE,
  securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']}))
const executiveRoles=Object.entries(ROLE_CAPACITIES).filter(([,v])=>v.includes('executive')).map(([r])=>`'${r}'`).join(',')
const memberLiveBody=`
DECLARE scoped jsonb;source_org uuid;person text;allowed boolean:=false;
 prior_org text:=current_setting('ue.case_domain_org',true);prior_people text:=current_setting('ue.case_domain_people',true);
 prior_case text:=current_setting('ue.case_domain_case',true);
BEGIN
 scoped:=public.ue_external_packet_scope_v1(requested_request_id);IF scoped IS NULL THEN RETURN false;END IF;
 source_org:=(scoped->>'organizationId')::uuid;person:=scoped->>'representedMemberUserId';
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0));
 PERFORM set_config('ue.case_domain_org',source_org::text,true);PERFORM set_config('ue.case_domain_people',ARRAY[person]::text,true);
 PERFORM set_config('ue.case_domain_case',scoped->>'caseId',true);
 SELECT count(*)=1 AND coalesce(bool_and(m.is_active AND u.is_active AND u.lifecycle_state='active'),false) INTO allowed
  FROM user_management.organization_users m JOIN user_management.users u ON u.user_id=m.user_id
  WHERE m.organization_id=source_org AND m.user_id=person;
 IF allowed AND (EXISTS(SELECT FROM public.ue_authority_recusals rc WHERE rc.organization_id=source_org
  AND rc.principal_user_id=person AND rc.resource_type='case' AND rc.resource_id=(scoped->>'caseId')::uuid AND ${ACTIVE_RECUSAL_SQL})
  OR EXISTS(SELECT FROM public.case_respondents respondent JOIN public.case_authority_scopes case_scope
   ON case_scope.id=respondent.scope_id AND case_scope.organization_id=respondent.organization_id
   WHERE respondent.organization_id=source_org AND case_scope.case_id=(scoped->>'caseId')::uuid
    AND respondent.respondent_user_id=person AND ${ACTIVE_CASE_RESPONDENT_SQL})) THEN allowed:=false; END IF;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);
 RETURN allowed IS TRUE;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);RAISE;
END;
`
const authorizerLiveBody=`
DECLARE scoped jsonb;source_org uuid;allowed boolean:=false;
 prior_org text:=current_setting('ue.case_domain_org',true);prior_people text:=current_setting('ue.case_domain_people',true);
BEGIN
 scoped:=public.ue_external_packet_scope_v1(requested_request_id);IF scoped IS NULL THEN RETURN false;END IF;
 source_org:=(scoped->>'organizationId')::uuid;
 IF scoped->>'approvalRequestId' IS DISTINCT FROM approved_request_id::text
   OR NOT(scoped->'approverUserIds' ? authorizer_id)
   OR authorizer_id=ANY(ARRAY[scoped->>'issuerUserId',scoped->>'representedMemberUserId',scoped->>'representativeUserId'])
   OR public.ue_external_packet_authorizer_scope_v1(requested_request_id,approved_request_id,authorizer_id) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||authorizer_id,0));
 PERFORM set_config('ue.case_domain_org',source_org::text,true);PERFORM set_config('ue.case_domain_people',ARRAY[authorizer_id]::text,true);
 SELECT count(*)=1 AND coalesce(bool_and(m.is_active AND u.is_active AND u.lifecycle_state='active'
   AND lower(m.role)=ANY(ARRAY[${executiveRoles}]::text[])),false) INTO allowed
  FROM user_management.organization_users m JOIN user_management.users u ON u.user_id=m.user_id
  WHERE m.organization_id=source_org AND m.user_id=authorizer_id;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 RETURN allowed IS TRUE;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);RAISE;
END;
`
if(memberLiveBody.split("scoped->>'representedMemberUserId'").length!==2||memberLiveBody.split("u.lifecycle_state='active'").length!==2)
 throw Error('External packet issuer standing requires exact bounded source reconciliation')
const issuerOfficeLiveBody=memberLiveBody.replace("scoped->>'representedMemberUserId'",()=>"scoped->>'issuerUserId'")
 .replace("u.lifecycle_state='active'",()=>`u.lifecycle_state='active' AND lower(m.role)=ANY(ARRAY[${executiveRoles}]::text[])`)
const prepareAuthorizerBody=issuerOfficeLiveBody.replace(
 'scoped:=public.ue_external_packet_scope_v1(requested_request_id);IF scoped IS NULL THEN RETURN false;END IF;',
 `IF public.ue_external_packet_actual_export_v1(NULLIF(current_setting('app.current_org_id',true),'')::uuid,source_case) IS NOT TRUE THEN RETURN false;END IF;
 scoped:=jsonb_build_object('organizationId',NULLIF(current_setting('app.current_org_id',true),''),'caseId',source_case,'issuerUserId',candidate);`)
if(prepareAuthorizerBody===issuerOfficeLiveBody||prepareAuthorizerBody.includes('requested_request_id'))
 throw Error('Packet preparation candidate standing source needs exact reconciliation')
const currentAuthorizerBody=`
DECLARE scoped jsonb;source_org uuid;actor text:=NULLIF(current_setting('app.current_user_id',true),'');allowed boolean:=false;
 prior_org text:=current_setting('ue.case_domain_org',true);prior_people text:=current_setting('ue.case_domain_people',true);
BEGIN
 scoped:=public.ue_external_packet_scope_v1(requested_request_id);
 IF scoped IS NULL OR actor IS NULL OR (scoped->>'organizationId') IS DISTINCT FROM NULLIF(current_setting('app.current_org_id',true),'')
  OR NOT((scoped->'approverUserIds') ? actor)
  OR actor=ANY(ARRAY[scoped->>'issuerUserId',scoped->>'representedMemberUserId',scoped->>'representativeUserId']) THEN RETURN false;END IF;
 source_org:=(scoped->>'organizationId')::uuid;
 PERFORM set_config('ue.case_domain_org',source_org::text,true);PERFORM set_config('ue.case_domain_people',ARRAY[actor]::text,true);
 SELECT count(*)=1 AND coalesce(bool_and(m.is_active AND u.is_active AND u.lifecycle_state='active'
  AND lower(m.role)=ANY(ARRAY[${executiveRoles}]::text[])),false) INTO allowed
 FROM user_management.organization_users m JOIN user_management.users u ON u.user_id=m.user_id
 WHERE m.organization_id=source_org AND m.user_id=actor;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 RETURN allowed IS TRUE;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);RAISE;
END;
`
const subjectCurrentBody=`
DECLARE scoped jsonb;bound jsonb;person jsonb;source_org uuid;case_id uuid;
BEGIN
 scoped:=public.ue_external_packet_scope_v1(requested_request_id);IF scoped IS NULL THEN RETURN false;END IF;
 bound:=public.ue_external_packet_bound_parties_v1(requested_request_id);
 IF bound IS NULL THEN RETURN false;END IF;
 source_org:=(scoped->>'organizationId')::uuid;case_id:=(scoped->>'caseId')::uuid;
 ${readStructuralCasePersonSql('source_org','case_id','person')}
 RETURN coalesce((person->>'consistent')='true' AND (person->>'canonicalUserId')=(scoped->>'representedMemberUserId')
  AND (person->>'identityLineageSha256') IS NOT DISTINCT FROM (bound->>'originalIdentityLineage'),false);
END;
`
const recipientLiveBody=`
DECLARE scoped jsonb;source_org uuid;recipient_org uuid;person text;allowed boolean:=false;
 prior_org text:=current_setting('ue.case_domain_org',true);prior_people text:=current_setting('ue.case_domain_people',true);
 prior_case text:=current_setting('ue.case_domain_case',true);
BEGIN
 scoped:=public.ue_external_packet_scope_v1(requested_request_id);IF scoped IS NULL THEN RETURN false;END IF;
 source_org:=(scoped->>'organizationId')::uuid;recipient_org:=(scoped->>'representativeOrganizationId')::uuid;person:=scoped->>'representativeUserId';
 IF source_org=recipient_org OR person IS NULL THEN RETURN false;END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0));
 PERFORM set_config('ue.case_domain_org',recipient_org::text,true);PERFORM set_config('ue.case_domain_people',ARRAY[person]::text,true);
 SELECT count(*)=1 AND coalesce(bool_and(m.is_active AND u.is_active AND u.lifecycle_state='active' AND u.email_verified),false)
 INTO allowed FROM user_management.organization_users m JOIN user_management.users u ON u.user_id=m.user_id
 WHERE m.organization_id=recipient_org AND m.user_id=person;
 PERFORM set_config('ue.case_domain_org',source_org::text,true);PERFORM set_config('ue.case_domain_case',scoped->>'caseId',true);
 IF allowed AND (EXISTS(SELECT FROM public.ue_authority_recusals rc WHERE rc.organization_id=source_org
   AND rc.principal_user_id=person AND rc.resource_type='case' AND rc.resource_id=(scoped->>'caseId')::uuid AND ${ACTIVE_RECUSAL_SQL})
  OR EXISTS(SELECT FROM public.case_respondents respondent JOIN public.case_authority_scopes scope
   ON scope.id=respondent.scope_id AND scope.organization_id=respondent.organization_id
   WHERE respondent.organization_id=source_org AND scope.case_id=(scoped->>'caseId')::uuid AND respondent.respondent_user_id=person
    AND ${ACTIVE_CASE_RESPONDENT_SQL})) THEN allowed:=false;END IF;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);RETURN allowed IS TRUE;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);RAISE;
END;
`
/** Current-transaction metadata only. The existing canonical owner already has SELECT(xmin);
 * the packet owner retains its exact named-column grants and never gains raw system-column access.
 * Original deferred guards retain every audit identity/payload predicate around this boolean.
 * App authentication stays in the real caller's org. The private guard supplies the audit org from its matched row;
 * recipient events legitimately keep the issuer's audit org while the recipient belongs to a different org.
 */
const packetAuditCurrentBody=`
DECLARE app_org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
 actor text:=NULLIF(current_setting('app.current_user_id',true),'');valid boolean:=false;
 prior_org text:=current_setting('ue.case_domain_org',true);
BEGIN
 IF requested_audit_id IS NULL OR expected_audit_org IS NULL OR app_org IS NULL OR actor IS NULL
  OR user_management.auth_business_org_authorized(app_org,NULL::text[]) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM set_config('ue.case_domain_org',expected_audit_org::text,true);
 SELECT EXISTS(SELECT FROM public.audit_logs a WHERE a.id=requested_audit_id
  AND a.organization_id=expected_audit_org AND a.user_id=actor
  AND ((a.resource_type='external_recipient_code' AND a.organization_id=app_org AND a.action=ANY(ARRAY[
    'external_recipient_code.created','external_recipient_code.revoked','external_recipient_code.consumed']::text[]))
   OR (a.resource_type='external_packet_request' AND a.organization_id=app_org AND a.action='external_packet.prepared')
   OR (a.resource_type='external_packet_event' AND a.action=ANY(ARRAY[
    ${ExternalPacketEventKindSchema.options.map(kind=>`'external_packet.${kind}'`).join(',')} ]::text[])))
  AND public.ue_case_domain_row_current(a.xmin)) INTO valid;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);RETURN valid;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);RAISE;
END;
`
export const EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS=[
 {schema:'public',name:'ue_external_packet_current_audit_row_v1',args:'requested_audit_id uuid, expected_audit_org uuid',returns:'boolean',body:packetAuditCurrentBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
 ...EXTERNAL_PACKET_PARTY_FUNCTIONS,
 EXTERNAL_RECIPIENT_SOURCE_FUNCTION,
 EXTERNAL_RECIPIENT_CONTEXT_FUNCTION,
 EXTERNAL_RECIPIENT_RECEIPT_AUTHORITY_FUNCTION,
 EXTERNAL_PACKET_PREPARE_IDENTITY_FUNCTION,
 {schema:'public',name:'ue_external_packet_prepare_authorizer_v1',args:'source_case uuid, candidate text',returns:'boolean',body:prepareAuthorizerBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
 ...EXTERNAL_PACKET_ELIGIBILITY_FUNCTIONS,
 {schema:'public',name:'ue_external_packet_member_live_v1',args:'requested_request_id uuid',returns:'boolean',body:memberLiveBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
 {schema:'public',name:'ue_external_packet_issuer_office_live_v1',args:'requested_request_id uuid',returns:'boolean',body:issuerOfficeLiveBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
 {schema:'public',name:'ue_external_packet_authorizer_live_v1',args:'requested_request_id uuid, approved_request_id uuid, authorizer_id text',returns:'boolean',body:authorizerLiveBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
 {schema:'public',name:'ue_external_packet_current_authorizer_v1',args:'requested_request_id uuid',returns:'boolean',body:currentAuthorizerBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
 {schema:'public',name:'ue_external_packet_subject_current_v1',args:'requested_request_id uuid',returns:'boolean',body:subjectCurrentBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
 {schema:'public',name:'ue_external_packet_recipient_live_v1',args:'requested_request_id uuid',returns:'boolean',body:recipientLiveBody,
  owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:['ue_external_packet_reader']},
]
/** Reviewed source is installed only by the canonical attested installer, after roles and scope programme exist.
 * The trusted role preparer supplies bounded CREATE/SET edges in genuine restricted installer mode. */
export function compileExternalPacketEligibilitySql(options:{rolesPreprovisioned?:boolean}={}){
  const identity=(args:string)=>args.split(',').map(a=>a.trim().split(/\s+/).slice(1).join(' ')).join(',')
  const programme=EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS.map(f=>{
   const sig=`public.${f.name}(${identity(f.args)})`
   return `CREATE FUNCTION public.${f.name}(${f.args}) RETURNS ${f.returns}
    LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $ue_packet_eligibility$${f.body}$ue_packet_eligibility$;
    ALTER FUNCTION ${sig} OWNER TO ${f.owner};
    REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
    GRANT EXECUTE ON FUNCTION ${sig} TO ue_external_packet_reader;`
  }).join('\n')
  const names=EXTERNAL_PACKET_AUTH_BRIDGE_FUNCTIONS.map(f=>`'${f.name}'`).join(',')
  const preflight=`DO $ue_packet_eligibility_admit$ BEGIN
    IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN(${names}))
      THEN RAISE EXCEPTION 'EXTERNAL_PACKET_BRIDGE_EXACT_SOURCE_REQUIRED' USING ERRCODE='42501';END IF;
    END $ue_packet_eligibility_admit$;`
  return preflight+(options.rolesPreprovisioned
    ?`SET LOCAL ROLE ${CASE_AUTHORITY_READER_ROLE};\n${programme}\nSET LOCAL ROLE ue_v2_owner;`
    :`GRANT CREATE ON SCHEMA public TO ${CASE_AUTHORITY_READER_ROLE};\n${programme}\nREVOKE CREATE ON SCHEMA public FROM ${CASE_AUTHORITY_READER_ROLE};`)
}
