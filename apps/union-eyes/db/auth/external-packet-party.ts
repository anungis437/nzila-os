/** Private packet-purpose admission of the ACTUAL session participant.
 * A party label is never a file/classification grant. Fixed source eligibility,
 * exact consent, institutional authority, source integrity and seals remain
 * mandatory at construction/release; no alternate-principal session is issued.
 */
import {EXTERNAL_RECIPIENT_ACTOR_FUNCTIONS} from './external-recipient-actor'
export {EXTERNAL_RECIPIENT_ACTUAL_EXPORT_BODY as EXTERNAL_PACKET_ACTUAL_EXPORT_BODY} from './external-recipient-actor'
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {readStructuralCasePersonSql} from './formal-person-source-interface'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
import {ACTIVE_RECUSAL_SQL,ACTIVE_CASE_RESPONDENT_SQL} from '../../lib/authority/common'

export const EXTERNAL_PACKET_CURRENT_PARTY_BODY=`
#variable_conflict use_variable
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');
 actual_org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
 source_org uuid; case_id uuid; q jsonb; person jsonb; party text;
 prior_org text:=current_setting('ue.case_domain_org',true);
 prior_case text:=current_setting('ue.case_domain_case',true);
 prior_people text:=current_setting('ue.case_domain_people',true);
BEGIN
 IF actor IS NULL OR actual_org IS NULL OR requested_request_id IS NULL
  OR user_management.auth_business_org_authorized(actual_org,NULL::text[]) IS NOT TRUE THEN RETURN NULL; END IF;
 -- The tuple callback is owner-only and exposes no content/contact/storage data.
 q:=public.ue_external_packet_bound_parties_v1(requested_request_id);
 IF q IS NULL OR (q->>'requestId') IS DISTINCT FROM requested_request_id::text
  OR (q->>'purpose') IS DISTINCT FROM 'national_lro_handoff' THEN RETURN NULL; END IF;
 source_org:=(q->>'organizationId')::uuid;case_id:=(q->>'caseId')::uuid;
 IF NOT ((actual_org=source_org AND (actor=ANY(ARRAY[(q->>'issuerUserId'),(q->>'representedMemberUserId')])
   OR (q->'approverUserIds') ? actor))
  OR (actual_org=(q->>'representativeOrganizationId')::uuid AND actor=(q->>'representativeUserId')))
  THEN RETURN NULL; END IF;
 IF source_org IS NULL OR case_id IS NULL OR source_org=(q->>'representativeOrganizationId')::uuid
  OR NOT isfinite((q->>'createdAt')::timestamptz) OR NOT isfinite((q->>'expiresAt')::timestamptz)
  OR (q->>'createdAt')::timestamptz>clock_timestamp() OR (q->>'expiresAt')::timestamptz<=clock_timestamp()
  THEN RETURN NULL; END IF;
 -- Complete canonical principal set precedes the complete case/packet/document
 -- resource set. The callback derives resource IDs from real source links.
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||candidate,0))
  FROM (SELECT DISTINCT candidate FROM unnest(ARRAY[actor,(q->>'issuerUserId'),(q->>'representedMemberUserId'),
   (q->>'representativeUserId'),(q->>'originalRecipientUserId')]||ARRAY(SELECT jsonb_array_elements_text(q->'approverUserIds'))) candidate
   WHERE candidate IS NOT NULL ORDER BY candidate) people;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource::text,0))
  FROM (SELECT DISTINCT resource FROM unnest(ARRAY[case_id,(q->>'packetId')::uuid,requested_request_id]
   ||ARRAY(SELECT jsonb_array_elements_text(q->'resourceIds')::uuid)) resource ORDER BY resource) resources;
 -- Re-read after locks: a concurrently replaced tuple cannot become authority.
 IF public.ue_external_packet_bound_parties_v1(requested_request_id) IS DISTINCT FROM q THEN RETURN NULL; END IF;
 PERFORM set_config('ue.case_domain_org',source_org::text,true);
 PERFORM set_config('ue.case_domain_case',case_id::text,true);
 PERFORM set_config('ue.case_domain_people',ARRAY[actor,(q->>'issuerUserId'),(q->>'representedMemberUserId'),
  (q->>'representativeUserId'),(q->>'originalRecipientUserId')]::text,true);
 IF EXISTS(SELECT FROM public.ue_authority_recusals rc WHERE rc.organization_id=source_org
  AND rc.principal_user_id=actor AND rc.resource_type='case' AND rc.resource_id=case_id AND ${ACTIVE_RECUSAL_SQL})
  OR EXISTS(SELECT FROM public.case_respondents respondent JOIN public.case_authority_scopes scoped
   ON scoped.id=respondent.scope_id AND scoped.organization_id=respondent.organization_id
   WHERE respondent.organization_id=source_org AND scoped.case_id=case_id AND respondent.respondent_user_id=actor
    AND ${ACTIVE_CASE_RESPONDENT_SQL}) THEN party:=NULL;
 ELSIF actual_org=source_org AND actor=(q->>'issuerUserId')
  AND public.ue_external_packet_actual_export_v1(source_org,case_id) IS TRUE THEN party:='issuer';
 ELSIF actual_org=source_org AND actor=(q->>'representedMemberUserId') THEN
  ${readStructuralCasePersonSql('source_org','case_id','person')}
  IF (person->>'consistent')='true' AND (person->>'canonicalUserId')=actor THEN party:='member'; END IF;
 ELSIF actual_org=(q->>'representativeOrganizationId')::uuid AND actor=(q->>'representativeUserId') THEN
  party:='recipient';
 ELSIF actual_org=source_org AND (q->'approverUserIds') ? actor
  AND public.ue_case_person_projection_read_v1(source_org,case_id) IS TRUE THEN
  party:='approver';
 END IF;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);
 PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);
 PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 RETURN party;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);
 PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);
 PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);
 RAISE;
END;
`
export const EXTERNAL_PACKET_PARTY_FUNCTIONS=[
 ...EXTERNAL_RECIPIENT_ACTOR_FUNCTIONS,
 {name:'ue_external_packet_current_party_v1',args:'requested_request_id uuid',returns:'text',body:EXTERNAL_PACKET_CURRENT_PARTY_BODY},
].map(f=>({...f,schema:'public',owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',
 searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER]}))
