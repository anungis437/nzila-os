import {CASE_PERSON_REVIEW_OPERATION,casePersonSourceSql,casePersonSourceDigestSql} from '../../lib/authority/case-person-review-contract'
import {FORMAL_PERSON_READ_FUNCTION} from './formal-person-read-authority'
import {FORMAL_PERSON_IDENTITY_OWNER,FORMAL_PERSON_IDENTITY_CATALOG_QUERY,boundedCaseIdentityFunctionViolations} from './formal-person-identity'

export const CASE_PERSON_REVIEW_CONTEXT_FUNCTION='public.ue_case_person_review_context_v1'
export const CASE_PERSON_REVIEW_CONTEXT_ARGUMENTS='row_org uuid, target_case uuid, parent_receipt uuid'
export const CASE_PERSON_REVIEW_CONTEXT_SIGNATURE='public.ue_case_person_review_context_v1(uuid,uuid,uuid)'
const restore=`
 PERFORM set_config('ue.person_identity_org',coalesce(prior_org,''),true);
 PERFORM set_config('ue.person_identity_case',coalesce(prior_case,''),true);
 PERFORM set_config('ue.person_identity_request',coalesce(prior_request,''),true);
 PERFORM set_config('ue.person_identity_canonical',coalesce(prior_canonical,''),true);
 PERFORM set_config('ue.person_identity_legacy',coalesce(prior_legacy,''),true);
 PERFORM set_config('ue.case_domain_org',coalesce(prior_domain_org,''),true);
 PERFORM set_config('ue.case_domain_case',coalesce(prior_domain_case,''),true);
 PERFORM set_config('ue.case_domain_people',coalesce(prior_people,''),true);`
export const CASE_PERSON_REVIEW_CONTEXT_BODY=`
#variable_conflict use_variable
DECLARE actor text:=nullif(current_setting('app.current_user_id',true),'');target_user text;directory_id uuid;delegator text;person text;resource text;answer jsonb;source_snapshot jsonb;source_fingerprint text;target_current boolean;primary_compatible boolean;current_version integer;parent_actor text;parent_phase text;can_read boolean;member_admin boolean;
 prior_org text:=current_setting('ue.person_identity_org',true);prior_case text:=current_setting('ue.person_identity_case',true);
 prior_canonical text:=current_setting('ue.person_identity_canonical',true);prior_legacy text:=current_setting('ue.person_identity_legacy',true);
 prior_request text:=current_setting('ue.person_identity_request',true);prior_domain_org text:=current_setting('ue.case_domain_org',true);
 prior_domain_case text:=current_setting('ue.case_domain_case',true);prior_people text:=current_setting('ue.case_domain_people',true);
BEGIN
 <<admission>> BEGIN
  IF actor IS NULL OR row_org IS NULL OR target_case IS NULL OR parent_receipt IS NULL
   OR user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN EXIT admission; END IF;
  PERFORM set_config('ue.person_identity_org',row_org::text,true);
  PERFORM set_config('ue.person_identity_case',target_case::text,true);
  PERFORM set_config('ue.person_identity_request',parent_receipt::text,true);
  SELECT (r.result->>'targetUserId'),((r.result->>'targetDirectoryId'))::uuid,r.actor,(r.result->>'phase') INTO target_user,directory_id,parent_actor,parent_phase
   FROM public.ue_authority_requests r WHERE r.organization_id=row_org AND r.id=parent_receipt
    AND r.operation='${CASE_PERSON_REVIEW_OPERATION}' AND (r.result->>'caseKind')='grievance' AND (r.result->>'caseId')=target_case::text;
  IF NOT FOUND OR directory_id IS NULL OR target_user IS NULL OR length(target_user) NOT BETWEEN 1 AND 255 OR target_user<>btrim(target_user)
   OR target_user~'[[:cntrl:]]' THEN EXIT admission; END IF;
  PERFORM set_config('ue.case_domain_org',row_org::text,true);
  PERFORM set_config('ue.case_domain_case',target_case::text,true);
  PERFORM set_config('ue.case_domain_people',ARRAY[actor]::text,true);
  IF nullif(current_setting('app.authority_delegation_id',true),'') IS NOT NULL THEN
   SELECT d.delegator_user_id INTO delegator FROM public.ue_authority_delegations d WHERE d.organization_id=row_org
    AND d.id=current_setting('app.authority_delegation_id',true)::uuid AND d.delegate_user_id=actor;
  END IF;
  FOR person IN SELECT DISTINCT principal FROM unnest(array_remove(ARRAY[actor,target_user,delegator],NULL)) principal ORDER BY principal LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0)); END LOOP;
  FOR resource IN SELECT DISTINCT id::text FROM unnest(ARRAY[target_case,directory_id]) id ORDER BY id::text LOOP
   PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource,0)); END LOOP;
  IF user_management.auth_business_org_authorized(row_org,NULL::text[]) IS NOT TRUE THEN EXIT admission; END IF;
  member_admin:=user_management.auth_business_org_authorized(row_org,ARRAY['admin']::text[]);
  IF member_admin IS NOT TRUE AND public.ue_case_domain_authorized(row_org,target_case,'case:assign') IS NOT TRUE THEN EXIT admission; END IF;
  can_read:=${FORMAL_PERSON_READ_FUNCTION}(row_org,target_case);
  IF member_admin IS NOT TRUE AND can_read IS NOT TRUE THEN
   -- A proposer may recover/withdraw only their own recorded immutable tuple.
   -- No current source, person state, eligibility or version is disclosed here.
   IF parent_actor IS DISTINCT FROM actor OR parent_phase<>'proposed' THEN EXIT admission; END IF;
   answer:=jsonb_build_object('targetDirectoryId',directory_id,'targetUserId',target_user,'sourceSnapshot',NULL,
    'sourceFingerprint',NULL,'targetCurrent',false,'primaryCompatible',false,'currentVersion',NULL);
   EXIT admission;
  END IF;
  SELECT ${casePersonSourceSql('g')},${casePersonSourceDigestSql('g')} INTO source_snapshot,source_fingerprint
   FROM public.grievances g WHERE g.organization_id=row_org AND g.id=target_case;
  PERFORM set_config('ue.person_identity_canonical',target_user,true);
  PERFORM set_config('ue.person_identity_legacy',directory_id::text,true);
  SELECT (SELECT count(*) FROM public.organization_members d WHERE d.organization_id=row_org AND d.id=directory_id
    AND d.user_id=target_user AND d.status='active' AND d.deleted_at IS NULL)=1
   AND (SELECT count(*) FROM public.organization_members d WHERE d.organization_id=row_org AND d.user_id=target_user)=1
   AND (SELECT count(*) FROM user_management.ue_authority_membership_rows(row_org,ARRAY[target_user]) m
    WHERE m.user_id=target_user AND m.organization_id=row_org AND m.member_active AND m.user_active AND m.lifecycle_state='active')=1 INTO target_current;
  SELECT NOT EXISTS(SELECT FROM public.claims c WHERE c.organization_id=row_org AND c.claim_id=target_case AND c.member_id IS DISTINCT FROM target_user) INTO primary_compatible;
  SELECT coalesce(max(((r.result->>'effectivePersonVersion'))::integer),0) INTO current_version FROM public.ue_authority_requests r
   WHERE r.organization_id=row_org AND r.operation='${CASE_PERSON_REVIEW_OPERATION}' AND (r.result->>'caseKind')='grievance'
    AND (r.result->>'caseId')=target_case::text AND (r.result->>'phase')='finalized';
  answer:=jsonb_build_object('targetDirectoryId',directory_id,'targetUserId',target_user,'sourceSnapshot',source_snapshot,
   'sourceFingerprint',source_fingerprint,'targetCurrent',target_current,'primaryCompatible',primary_compatible,'currentVersion',current_version);
 END admission;
 ${restore}
 RETURN answer;
EXCEPTION WHEN OTHERS THEN ${restore} RAISE;
END;`

/** Called only after full source-owned predecessor admission and the reserved-purpose absence
 * probe. The owner data probe/forward wrapper remains separate from this fresh programme. */
export function compileCasePersonReviewAuthoritySql(){
 const owner=FORMAL_PERSON_IDENTITY_OWNER
 const scope="organization_id::text=nullif(current_setting('ue.person_identity_org',true),'') AND (result->>'caseKind')='grievance' AND (result->>'caseId')=nullif(current_setting('ue.person_identity_case',true),'')"
 return `DO $case_person$ BEGIN
  IF EXISTS(SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='ue_case_person_review_context_v1')
   THEN RAISE EXCEPTION 'Existing case person review context requires exact reconciliation'; END IF;
  IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='${owner}' AND NOT(rolsuper OR rolbypassrls OR rolcanlogin OR rolinherit OR rolcreatedb OR rolcreaterole))
   OR has_schema_privilege('${owner}','public','CREATE') THEN RAISE EXCEPTION 'Bounded canonical review reader required'; END IF;
 END $case_person$;
 GRANT SELECT(id,organization_id,operation,result,created_at,actor) ON public.ue_authority_requests TO ${owner};
 CREATE POLICY ue_case_person_review_source ON public.ue_authority_requests FOR SELECT TO ${owner}
  USING(operation='${CASE_PERSON_REVIEW_OPERATION}' AND ${scope}
   AND ((result->>'phase')='finalized' OR id::text=nullif(current_setting('ue.person_identity_request',true),'')));
 CREATE POLICY ue_case_person_review_runtime ON public.ue_authority_requests AS RESTRICTIVE FOR SELECT TO union_eyes_runtime
  USING(CASE WHEN operation='${CASE_PERSON_REVIEW_OPERATION}' THEN
   CASE WHEN user_management.auth_business_org_authorized(organization_id,ARRAY['admin']::text[]) THEN true
    ELSE public.ue_case_domain_authorized(organization_id,((result->>'caseId'))::uuid,'case:assign')
     AND (public.ue_case_represented_identity_v1(organization_id,((result->>'caseId'))::uuid) IS NOT NULL
      OR (actor=nullif(current_setting('app.current_user_id',true),'') AND (result->>'phase') IN('proposed','withdrawn'))) END ELSE true END);
 GRANT CREATE ON SCHEMA public TO ${owner};
 CREATE FUNCTION ${CASE_PERSON_REVIEW_CONTEXT_FUNCTION}(${CASE_PERSON_REVIEW_CONTEXT_ARGUMENTS}) RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path=pg_catalog AS $case_person$${CASE_PERSON_REVIEW_CONTEXT_BODY}$case_person$;
 ALTER FUNCTION ${CASE_PERSON_REVIEW_CONTEXT_SIGNATURE} OWNER TO ${owner};
 REVOKE ALL ON FUNCTION ${CASE_PERSON_REVIEW_CONTEXT_SIGNATURE} FROM PUBLIC,union_eyes_runtime,union_eyes_system;
 GRANT EXECUTE ON FUNCTION ${CASE_PERSON_REVIEW_CONTEXT_SIGNATURE} TO union_eyes_runtime,ue_v2_owner;
 REVOKE CREATE ON SCHEMA public FROM ${owner};`
}

export const CASE_PERSON_REVIEW_CONTEXT_CATALOG_QUERY=FORMAL_PERSON_IDENTITY_CATALOG_QUERY.replace("'ue_case_represented_identity_v1'","'ue_case_person_review_context_v1'")
export function casePersonReviewContextViolations(rows:Record<string,unknown>[]){
 return boundedCaseIdentityFunctionViolations(rows,{name:'ue_case_person_review_context_v1',body:CASE_PERSON_REVIEW_CONTEXT_BODY,
  arguments:'row_org uuid, target_case uuid, parent_receipt uuid',argumentNames:['row_org','target_case','parent_receipt'],defaultCount:0,defaults:null})
}
