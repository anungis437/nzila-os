/** Private, exact code-to-case planning purpose. It proves the ACTUAL source
 * caller before returning the code recipient. No alternate-principal session,
 * generic foreign directory lookup or representation/disclosure grant. */
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {readStructuralCasePersonSql} from './formal-person-source-interface'
import {ACTIVE_RECUSAL_SQL,ACTIVE_CASE_RESPONDENT_SQL} from '../../lib/authority/common'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
const settings=['org','case','people'].map(name=>({setting:'ue.case_domain_'+name,var:'prior_'+name}))
const personSettings=['org','case','canonical'].map(name=>({setting:'ue.person_identity_'+name,var:'prior_person_'+name}))
const allSettings=[...settings,...personSettings]
const restore=allSettings.map(v=>`PERFORM set_config('${v.setting}',coalesce(${v.var},''),true);`).join('\n')
const declarations=allSettings.map(v=>`${v.var} text:=current_setting('${v.setting}',true);`).join('\n')
export const EXTERNAL_RECIPIENT_SOURCE_BODY=`
#variable_conflict use_variable
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
 q jsonb;person jsonb;current_person jsonb;recipient text;recipient_org uuid;represented text;directory_id uuid;
 allowed boolean:=false;result jsonb;${declarations}
BEGIN
 IF org IS NULL OR actor IS NULL OR case_id IS NULL OR code_id IS NULL OR authority_id IS NULL
  OR authority_id IS DISTINCT FROM public.ue_external_recipient_terminal_id_v1(code_id)
  OR code_hash IS NULL OR code_hash !~ '^[a-f0-9]{64}$'
  OR user_management.auth_business_org_authorized(org,NULL::text[]) IS NOT TRUE THEN RETURN NULL;END IF;
 -- This callback is private to the two purpose owners. A rejected current
 -- source actor learns nothing about the existence of a foreign recipient.
 q:=public.ue_external_recipient_code_source_v1(code_id,code_hash);
 IF q IS NULL OR (q->'source'->>'codeId') IS DISTINCT FROM code_id::text
  OR (q->'source'->>'tokenSha256') IS DISTINCT FROM code_hash THEN RETURN NULL;END IF;
 recipient:=q->'source'->>'recipientUserId';recipient_org:=(q->'source'->>'organizationId')::uuid;
 IF recipient IS NULL OR recipient_org IS NULL OR recipient_org=org OR recipient=actor THEN RETURN NULL;END IF;
 IF q->'terminal' IS NOT NULL AND q->'terminal'<>'null'::jsonb AND (
  (q->'terminal'->'payload'->>'phase') IS DISTINCT FROM 'consumed'
  OR (q->'terminal'->'payload'->>'sourceOrganizationId') IS DISTINCT FROM org::text
  OR (q->'terminal'->'payload'->>'caseId') IS DISTINCT FROM case_id::text
  OR (q->'terminal'->>'recordedBy') IS DISTINCT FROM actor) THEN RETURN NULL;END IF;
 PERFORM set_config('ue.case_domain_org',org::text,true);PERFORM set_config('ue.case_domain_case',case_id::text,true);
 PERFORM set_config('ue.case_domain_people',ARRAY[actor]::text,true);
 ${readStructuralCasePersonSql('org','case_id','person')}
 represented:=person->>'canonicalUserId';
 IF (person->>'consistent') IS DISTINCT FROM 'true' OR represented IS NULL OR represented=recipient THEN
  ${restore}RETURN NULL;END IF;
 -- Preliminary source/code facts grant no authority. Re-read them after the
 -- COMPLETE principal/resource set, rather than adding principals after case
 -- or queue-row locks when a concurrent reconciliation changes the subject.
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0))
 FROM (SELECT DISTINCT principal FROM unnest(ARRAY[actor,represented,recipient]) principal ORDER BY principal) principals;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource::text,0))
 FROM (SELECT DISTINCT resource FROM unnest(ARRAY[case_id,code_id,authority_id,
  public.ue_external_recipient_terminal_id_v1(code_id)]) resource ORDER BY resource) resources;
 IF public.ue_external_recipient_code_source_v1(code_id,code_hash) IS DISTINCT FROM q THEN ${restore}RETURN NULL;END IF;
 ${readStructuralCasePersonSql('org','case_id','current_person')}
 IF current_person IS DISTINCT FROM person OR public.ue_external_packet_actual_export_v1(org,case_id) IS NOT TRUE
  OR NOT EXISTS(SELECT FROM public.grievances g WHERE g.organization_id=org AND g.id=case_id)
  THEN ${restore}RETURN NULL;END IF;
 -- Live recipient standing is read in a NEW fixed purpose after the exact
 -- own-session + source-case admission. No generic old helper ACL is widened.
 PERFORM set_config('ue.case_domain_org',recipient_org::text,true);
 PERFORM set_config('ue.case_domain_people',ARRAY[recipient]::text,true);
 SELECT count(*)=1 AND coalesce(bool_and(u.is_active AND u.lifecycle_state='active' AND u.email_verified AND m.is_active),false)
 INTO allowed FROM user_management.users u JOIN user_management.organization_users m ON m.user_id=u.user_id
 WHERE u.user_id=recipient AND m.organization_id=recipient_org;
 IF allowed IS NOT TRUE THEN ${restore}RETURN NULL;END IF;
 PERFORM set_config('ue.case_domain_org',org::text,true);
 PERFORM set_config('ue.case_domain_people',ARRAY[actor,represented,recipient]::text,true);
 SELECT count(*)=1 AND coalesce(bool_and(u.is_active AND u.lifecycle_state='active' AND m.is_active),false)
 INTO allowed FROM user_management.users u JOIN user_management.organization_users m ON m.user_id=u.user_id
 WHERE u.user_id=represented AND m.organization_id=org;
 IF allowed IS NOT TRUE THEN ${restore}RETURN NULL;END IF;
 PERFORM set_config('ue.person_identity_org',org::text,true);PERFORM set_config('ue.person_identity_case',case_id::text,true);
 PERFORM set_config('ue.person_identity_canonical',represented,true);
 SELECT min(d.id::text)::uuid INTO directory_id FROM public.organization_members d
 WHERE d.organization_id=org AND d.user_id=represented AND d.deleted_at IS NULL
 HAVING count(*)=1;
 IF directory_id IS NULL OR EXISTS(SELECT FROM public.ue_authority_recusals rc WHERE rc.organization_id=org
  AND rc.principal_user_id=ANY(ARRAY[represented,recipient]) AND rc.resource_type='case' AND rc.resource_id=case_id AND ${ACTIVE_RECUSAL_SQL})
  OR EXISTS(SELECT FROM public.case_respondents respondent JOIN public.case_authority_scopes scope
   ON scope.id=respondent.scope_id AND scope.organization_id=respondent.organization_id
   WHERE respondent.organization_id=org AND scope.case_id=case_id AND respondent.respondent_user_id=ANY(ARRAY[represented,recipient])
   AND ${ACTIVE_CASE_RESPONDENT_SQL}) THEN ${restore}RETURN NULL;END IF;
 result:=jsonb_build_object('code',q->'source','terminal',q->'terminal','organizationId',org,'caseId',case_id,
  'actorUserId',actor,'representedMemberUserId',represented,'representedDirectoryId',directory_id,
  'identityLineageSha256',person->'identityLineageSha256','recipientUserId',recipient,'recipientOrganizationId',recipient_org);
 ${restore}RETURN result;
EXCEPTION WHEN OTHERS THEN ${restore}RAISE;END;
`
export const EXTERNAL_RECIPIENT_SOURCE_FUNCTION={schema:'public',name:'ue_external_recipient_source_v1',
 args:'case_id uuid, code_id uuid, code_hash text, authority_id uuid',returns:'jsonb',body:EXTERNAL_RECIPIENT_SOURCE_BODY,
 owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER]} as const
export const EXTERNAL_RECIPIENT_CONTEXT_FUNCTION={schema:'public',name:'ue_external_recipient_context_allowed_v1',
 args:'requested_case_id uuid',returns:'boolean',body:`
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
 allowed boolean:=false;prior_org text:=current_setting('ue.case_domain_org',true);prior_case text:=current_setting('ue.case_domain_case',true);
BEGIN
 IF org IS NULL OR actor IS NULL OR requested_case_id IS NULL
  OR user_management.auth_business_org_authorized(org,NULL::text[]) IS NOT TRUE THEN RETURN false;END IF;
 PERFORM set_config('ue.case_domain_org',org::text,true);PERFORM set_config('ue.case_domain_case',requested_case_id::text,true);
 IF public.ue_external_packet_actual_export_v1(org,requested_case_id) IS TRUE
  AND EXISTS(SELECT FROM public.grievances g WHERE g.organization_id=org AND g.id=requested_case_id) THEN allowed:=true;END IF;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);RETURN allowed;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);RAISE;END;`,
 owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER]} as const
