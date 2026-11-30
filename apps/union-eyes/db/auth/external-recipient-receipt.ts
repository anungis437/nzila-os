/** Historical receipt admission is independent of the CURRENT represented
 * person's derived eligibility. An unresolved/corrected person never erases a
 * real staff actor's immutable pending intent, nor confers new read rights. */
import {CASE_AUTHORITY_READER_ROLE} from './case-authority-reader-schema'
import {readStructuralCasePersonSql} from './formal-person-source-interface'
import {EXTERNAL_PACKET_OWNER} from '../../lib/representation-workflows/external-packet-owner'
export const EXTERNAL_RECIPIENT_RECEIPT_AUTHORITY_BODY=`
#variable_conflict use_variable
DECLARE actor text:=NULLIF(current_setting('app.current_user_id',true),'');org uuid:=NULLIF(current_setting('app.current_org_id',true),'')::uuid;
 q jsonb;person jsonb;again jsonb;allowed boolean:=false;
 prior_org text:=current_setting('ue.case_domain_org',true);prior_case text:=current_setting('ue.case_domain_case',true);
 prior_people text:=current_setting('ue.case_domain_people',true);
BEGIN
 IF org IS NULL OR actor IS NULL OR requested_case_id IS NULL OR requested_operation_id IS NULL
  OR user_management.auth_business_org_authorized(org,NULL::text[]) IS NOT TRUE THEN RETURN false;END IF;
 q:=public.ue_external_recipient_link_receipt_source_v1(requested_case_id,requested_operation_id);
 IF q IS NULL OR (q->>'actorUserId') IS DISTINCT FROM actor OR (q->>'organizationId') IS DISTINCT FROM org::text
  OR (q->'source'->>'caseId') IS DISTINCT FROM requested_case_id::text THEN RETURN false;END IF;
 PERFORM set_config('ue.case_domain_org',org::text,true);PERFORM set_config('ue.case_domain_case',requested_case_id::text,true);
 PERFORM set_config('ue.case_domain_people',ARRAY[actor]::text,true);
 ${readStructuralCasePersonSql('org','requested_case_id','person')}
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||principal,0)) FROM (
  SELECT DISTINCT principal FROM unnest(ARRAY[actor,person->>'canonicalUserId',q->'source'->>'representedMemberUserId',
   q->'source'->>'recipientUserId']) principal WHERE principal IS NOT NULL ORDER BY principal) principals;
 PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource::text,0)) FROM (
  SELECT DISTINCT resource FROM unnest(ARRAY[requested_case_id,(q->'source'->>'codeId')::uuid,(q->>'receiptId')::uuid]) resource ORDER BY resource) resources;
 ${readStructuralCasePersonSql('org','requested_case_id','again')}
 IF again IS NOT DISTINCT FROM person
  AND public.ue_external_recipient_link_receipt_source_v1(requested_case_id,requested_operation_id) IS NOT DISTINCT FROM q
  AND public.ue_external_packet_actual_export_v1(org,requested_case_id) IS TRUE THEN allowed:=true;END IF;
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);
 PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);RETURN allowed;
EXCEPTION WHEN OTHERS THEN
 PERFORM set_config('ue.case_domain_org',coalesce(prior_org,''),true);PERFORM set_config('ue.case_domain_case',coalesce(prior_case,''),true);
 PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);RAISE;END;`
export const EXTERNAL_RECIPIENT_RECEIPT_AUTHORITY_FUNCTION={schema:'public',name:'ue_external_recipient_link_receipt_allowed_v1',
 args:'requested_case_id uuid, requested_operation_id uuid',returns:'boolean',body:EXTERNAL_RECIPIENT_RECEIPT_AUTHORITY_BODY,
 owner:CASE_AUTHORITY_READER_ROLE,securityDefiner:true,volatility:'v',searchPath:['pg_catalog'],callers:[EXTERNAL_PACKET_OWNER]} as const
