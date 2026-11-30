import type {PhysicalGuardContract} from './physical-guard-catalog'
import {CASE_PERSON_REVIEW_OPERATION,casePersonSourceSql,casePersonSourceDigestSql} from '../../lib/authority/case-person-review-contract'

/** The same checks run before the reserved append and at deferred audit settlement. They do not
 * grant a case action: the existing live canonical predicate remains the authority for staff. */
const reviewChecks=`
 actor:=nullif(current_setting('app.current_user_id',true),'');
 IF TG_OP<>'INSERT' OR NEW.actor IS DISTINCT FROM actor OR NEW.organization_id IS DISTINCT FROM nullif(current_setting('app.current_org_id',true),'')::uuid
  OR NEW.created_at IS DISTINCT FROM transaction_timestamp() OR actor IS NULL
  OR user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_APPEND_ONLY_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 p:=NEW.result;r:=p->'request';phase:=(p->>'phase');
 IF jsonb_typeof(p) IS DISTINCT FROM 'object' OR NOT p ?& ARRAY['version','proposalId','phase','caseId','caseKind','sourceFingerprint','sourceSnapshot','targetDirectoryId','targetUserId','expectedPersonVersion','effectivePersonVersion','parentReceiptId','request']
  OR p-ARRAY['version','proposalId','phase','caseId','caseKind','sourceFingerprint','sourceSnapshot','targetDirectoryId','targetUserId','expectedPersonVersion','effectivePersonVersion','parentReceiptId','request']<>'{}'::jsonb
  OR p->'version' IS DISTINCT FROM '1'::jsonb OR phase IS NULL OR phase NOT IN('proposed','verified','finalized','rejected','withdrawn') OR (p->>'caseKind') IS DISTINCT FROM 'grievance'
  OR jsonb_typeof(r) IS DISTINCT FROM 'object' OR (r->>'phase') IS DISTINCT FROM phase OR (r->>'proposalId') IS DISTINCT FROM (p->>'proposalId')
  OR jsonb_typeof(p->'sourceFingerprint') IS DISTINCT FROM 'string' OR (p->>'sourceFingerprint') !~ '^[a-f0-9]{64}$'
  OR jsonb_typeof(p->'caseId') IS DISTINCT FROM 'string' OR jsonb_typeof(p->'targetDirectoryId') IS DISTINCT FROM 'string' OR jsonb_typeof(p->'proposalId') IS DISTINCT FROM 'string'
  OR (p->>'expectedPersonVersion') !~ '^(0|[1-9][0-9]{0,9})$' OR jsonb_typeof(p->'expectedPersonVersion')<>'number'
  OR ((p->>'expectedPersonVersion'))::numeric<>trunc(((p->>'expectedPersonVersion'))::numeric)
  OR ((p->>'expectedPersonVersion'))::numeric NOT BETWEEN 0 AND 2147483646
  OR jsonb_typeof(p->'targetUserId') IS DISTINCT FROM 'string' OR jsonb_typeof(r->'evidenceRef') IS DISTINCT FROM 'string' OR jsonb_typeof(r->'note') IS DISTINCT FROM 'string'
  OR length((p->>'targetUserId')) NOT BETWEEN 1 AND 255 OR (p->>'targetUserId')<>btrim((p->>'targetUserId')) OR (p->>'targetUserId')~'[[:cntrl:]]'
  OR length(btrim((r->>'evidenceRef'))) NOT BETWEEN 1 AND 2000 OR (r->>'evidenceRef')<>btrim((r->>'evidenceRef')) OR (r->>'evidenceRef')~'[[:cntrl:]]'
  OR length(btrim((r->>'note'))) NOT BETWEEN 1 AND 2000 OR (r->>'note')<>btrim((r->>'note')) OR (r->>'note')~'[[:cntrl:]]'
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_INVALID_RECEIPT' USING ERRCODE='23514'; END IF;
 case_id:=((p->>'caseId'))::uuid;directory_id:=((p->>'targetDirectoryId'))::uuid;proposal_id:=((p->>'proposalId'))::uuid;
 IF (p->>'caseId')<>case_id::text OR (p->>'targetDirectoryId')<>directory_id::text OR (p->>'proposalId')<>proposal_id::text
  OR NEW.idempotency_key IS DISTINCT FROM 'case-person:'||proposal_id::text||':'||phase
  OR NEW.request_hash IS DISTINCT FROM encode(sha256(convert_to(jsonb_build_object('operation','${CASE_PERSON_REVIEW_OPERATION}','payload',r)::text,'UTF8')),'hex')
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_BINDING_REQUIRED' USING ERRCODE='23514'; END IF;
 -- Complete canonical principal set first, then the actual typed case; no recipient impersonation.
 IF nullif(current_setting('app.authority_delegation_id',true),'') IS NOT NULL THEN
  SELECT d.delegator_user_id INTO delegator FROM public.ue_authority_delegations d WHERE d.organization_id=NEW.organization_id
   AND d.id=current_setting('app.authority_delegation_id',true)::uuid AND d.delegate_user_id=actor;
 END IF;
 FOR person IN SELECT DISTINCT principal FROM unnest(array_remove(ARRAY[actor,(p->>'targetUserId'),delegator],NULL)) principal ORDER BY principal LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.principal:'||person,0)); END LOOP;
 FOR resource IN SELECT DISTINCT id::text FROM unnest(ARRAY[case_id,directory_id]) id ORDER BY id::text LOOP
  PERFORM pg_advisory_xact_lock(hashtextextended('ue.case-mail.resource:'||resource,0)); END LOOP;
 IF (phase IN('proposed','finalized','withdrawn') AND public.ue_case_domain_authorized(NEW.organization_id,case_id,'case:assign') IS NOT TRUE)
  OR (phase IN('proposed','finalized') AND public.ue_case_represented_identity_v1(NEW.organization_id,case_id) IS NULL)
  OR (phase IN('verified','rejected') AND user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]) IS NOT TRUE)
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_CURRENT_PROPOSAL_AUTHORITY_REQUIRED' USING ERRCODE='42501'; END IF;
 IF phase='proposed' THEN
  SELECT ${casePersonSourceSql('g')},${casePersonSourceDigestSql('g')} INTO source_snapshot,source_fingerprint
   FROM public.grievances g WHERE g.organization_id=NEW.organization_id AND g.id=case_id;
 ELSE
  review_context:=public.ue_case_person_review_context_v1(NEW.organization_id,case_id,((p->>'parentReceiptId'))::uuid);
  IF review_context IS NULL OR (review_context->>'targetDirectoryId') IS DISTINCT FROM directory_id::text
   OR (review_context->>'targetUserId') IS DISTINCT FROM (p->>'targetUserId')
   THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_EXACT_PARENT_SOURCE_REQUIRED' USING ERRCODE='42501'; END IF;
  source_snapshot:=review_context->'sourceSnapshot';source_fingerprint:=(review_context->>'sourceFingerprint');
 END IF;
 IF phase NOT IN('rejected','withdrawn') AND (source_snapshot IS NULL OR source_snapshot='null'::jsonb OR p->'sourceSnapshot' IS DISTINCT FROM source_snapshot OR (p->>'sourceFingerprint') IS DISTINCT FROM source_fingerprint)
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_SOURCE_CHANGED' USING ERRCODE='23514'; END IF;
 IF user_management.auth_business_org_authorized(NEW.organization_id,NULL::text[]) IS NOT TRUE
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_CURRENT_ACTOR_REQUIRED' USING ERRCODE='42501'; END IF;
 IF phase NOT IN('rejected','withdrawn') AND ((phase<>'proposed' AND ((review_context->>'primaryCompatible'))::boolean IS NOT TRUE)
  OR (phase='proposed' AND EXISTS(SELECT FROM public.claims primary_case
  WHERE primary_case.organization_id=NEW.organization_id AND primary_case.claim_id=case_id
   AND primary_case.member_id IS DISTINCT FROM (p->>'targetUserId'))))
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_PRIMARY_SUBJECT_IMMUTABLE' USING ERRCODE='42501'; END IF;
 IF phase NOT IN('rejected','withdrawn') AND ((phase<>'proposed' AND ((review_context->>'targetCurrent'))::boolean IS NOT TRUE)
  OR (phase='proposed' AND ((SELECT count(*) FROM public.organization_members d WHERE d.organization_id=NEW.organization_id AND d.id=directory_id
   AND d.user_id=(p->>'targetUserId') AND d.status='active' AND d.deleted_at IS NULL)<>1
  OR (SELECT count(*) FROM public.organization_members d WHERE d.organization_id=NEW.organization_id AND d.user_id=(p->>'targetUserId'))<>1
  OR (SELECT count(*) FROM user_management.ue_authority_membership_rows(NEW.organization_id,ARRAY[(p->>'targetUserId')]) m
   WHERE m.user_id=(p->>'targetUserId') AND m.organization_id=NEW.organization_id AND m.member_active AND m.user_active AND m.lifecycle_state='active')<>1)))
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_VERIFIED_CANONICAL_PROFILE_REQUIRED' USING ERRCODE='42501'; END IF;
 SELECT coalesce(max(((h.result->>'effectivePersonVersion'))::integer),0) INTO head FROM public.ue_authority_requests h
  WHERE h.organization_id=NEW.organization_id AND h.operation='${CASE_PERSON_REVIEW_OPERATION}'
   AND (h.result->>'caseKind')='grievance' AND (h.result->>'caseId')=case_id::text AND (h.result->>'phase')='finalized' AND h.id<>NEW.id;
 IF phase NOT IN('rejected','withdrawn') AND ((p->>'expectedPersonVersion'))::integer<>head THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_PERSON_VERSION_CHANGED' USING ERRCODE='23514'; END IF;
 IF EXISTS(SELECT FROM public.ue_authority_requests terminal WHERE terminal.organization_id=NEW.organization_id
  AND terminal.operation='${CASE_PERSON_REVIEW_OPERATION}' AND (terminal.result->>'proposalId')=proposal_id::text
  AND (terminal.result->>'phase') IN('rejected','withdrawn','finalized') AND terminal.id<>NEW.id)
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_TERMINAL' USING ERRCODE='23514'; END IF;
 IF phase IN('rejected','withdrawn') THEN source_fingerprint:=(p->>'sourceFingerprint'); END IF;
 IF phase='proposed' THEN
  IF NEW.id IS DISTINCT FROM proposal_id OR NOT r ?& ARRAY['phase','proposalId','targetDirectoryId','expectedSourceFingerprint','expectedPersonVersion','evidenceRef','note']
   OR r-ARRAY['phase','proposalId','targetDirectoryId','expectedSourceFingerprint','expectedPersonVersion','evidenceRef','note']<>'{}'::jsonb
   OR (r->>'targetDirectoryId') IS DISTINCT FROM directory_id::text OR (r->>'expectedSourceFingerprint') IS DISTINCT FROM source_fingerprint
   OR r->'expectedPersonVersion' IS DISTINCT FROM p->'expectedPersonVersion' OR p->'parentReceiptId'<>'null'::jsonb OR p->'effectivePersonVersion'<>'null'::jsonb
   OR public.ue_case_domain_authorized(NEW.organization_id,case_id,'case:assign') IS NOT TRUE
   THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_CURRENT_PROPOSAL_AUTHORITY_REQUIRED' USING ERRCODE='42501'; END IF;
 ELSE
  IF phase='verified' THEN
   IF user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]) IS NOT TRUE
    OR NOT r ?& ARRAY['phase','proposalId','proposalReceiptId','evidenceRef','note']
    OR r-ARRAY['phase','proposalId','proposalReceiptId','evidenceRef','note']<>'{}'::jsonb
    OR (r->>'proposalReceiptId') IS DISTINCT FROM (p->>'parentReceiptId') OR p->'effectivePersonVersion'<>'null'::jsonb
    THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_MEMBERSHIP_VERIFICATION_REQUIRED' USING ERRCODE='42501'; END IF;
   required_phase:='proposed';
  ELSIF phase='finalized' THEN
   IF public.ue_case_domain_authorized(NEW.organization_id,case_id,'case:assign') IS NOT TRUE
    OR NOT r ?& ARRAY['phase','proposalId','verificationReceiptId','evidenceRef','note']
    OR r-ARRAY['phase','proposalId','verificationReceiptId','evidenceRef','note']<>'{}'::jsonb
    OR (r->>'verificationReceiptId') IS DISTINCT FROM (p->>'parentReceiptId')
    OR p->'effectivePersonVersion' IS DISTINCT FROM to_jsonb(head+1)
    THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_CURRENT_FINALIZATION_AUTHORITY_REQUIRED' USING ERRCODE='42501'; END IF;
   required_phase:='verified';
  ELSE
   IF NOT r ?& ARRAY['phase','proposalId','proposalReceiptId','evidenceRef','note']
    OR r-ARRAY['phase','proposalId','proposalReceiptId','evidenceRef','note']<>'{}'::jsonb
    OR (r->>'proposalReceiptId') IS DISTINCT FROM (p->>'parentReceiptId') OR p->'effectivePersonVersion'<>'null'::jsonb
    OR (phase='rejected' AND user_management.auth_business_org_authorized(NEW.organization_id,ARRAY['admin']::text[]) IS NOT TRUE)
    OR (phase='withdrawn' AND public.ue_case_domain_authorized(NEW.organization_id,case_id,'case:assign') IS NOT TRUE)
    THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_TERMINAL_AUTHORITY_REQUIRED' USING ERRCODE='42501'; END IF;
   required_phase:='proposed';
  END IF;
  SELECT parent.result,parent.actor INTO previous,previous_actor FROM public.ue_authority_requests parent WHERE parent.organization_id=NEW.organization_id
   AND parent.id=((p->>'parentReceiptId'))::uuid AND parent.operation='${CASE_PERSON_REVIEW_OPERATION}'
   AND parent.idempotency_key='case-person:'||proposal_id::text||':'||required_phase;
  IF NOT FOUND OR (phase='withdrawn' AND previous_actor IS DISTINCT FROM actor) OR (previous->>'phase')<>required_phase
   OR (previous-ARRAY['phase','parentReceiptId','request','effectivePersonVersion']) IS DISTINCT FROM (p-ARRAY['phase','parentReceiptId','request','effectivePersonVersion'])
   THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_EXACT_PARENT_RECEIPT_REQUIRED' USING ERRCODE='23514'; END IF;
 END IF;
`
const declarations=`
DECLARE actor text;p jsonb;r jsonb;phase text;required_phase text;case_id uuid;directory_id uuid;proposal_id uuid;
 review_context jsonb;source_snapshot jsonb;source_fingerprint text;previous jsonb;previous_actor text;head integer;person text;delegator text;resource text;
`
const filter=`
 IF TG_OP<>'INSERT' THEN
  IF OLD.operation='${CASE_PERSON_REVIEW_OPERATION}' OR OLD.idempotency_key LIKE 'case-person:%'
   OR (TG_OP='UPDATE' AND (NEW.operation='${CASE_PERSON_REVIEW_OPERATION}' OR NEW.idempotency_key LIKE 'case-person:%'))
   THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_APPEND_ONLY' USING ERRCODE='42501'; END IF;
  RETURN NEW;
 END IF;
 IF NEW.operation<>'${CASE_PERSON_REVIEW_OPERATION}' AND NEW.idempotency_key NOT LIKE 'case-person:%' THEN RETURN NEW; END IF;
 IF NEW.operation<>'${CASE_PERSON_REVIEW_OPERATION}' THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_RESERVED_KEY' USING ERRCODE='42501'; END IF;
`
export const CASE_PERSON_REVIEW_GUARD_BODY=`${declarations}BEGIN${filter}${reviewChecks}RETURN NEW;END;`
export const CASE_PERSON_REVIEW_AUDIT_BODY=`${declarations}BEGIN
 IF NEW.operation<>'${CASE_PERSON_REVIEW_OPERATION}' THEN RETURN NULL; END IF;
 ${reviewChecks}
 IF phase='finalized' AND NOT EXISTS(SELECT FROM public.deadline_reassignment_convergence c
  WHERE c.organization_id=NEW.organization_id AND c.case_kind='grievance' AND c.grievance_id=case_id AND c.claim_id IS NULL
   AND c.correlation_id='case-person:'||NEW.id::text AND c.status='pending' AND public.ue_case_domain_row_current(c.xmin))
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_DURABLE_RECIPIENT_REFRESH_REQUIRED' USING ERRCODE='23514'; END IF;
 IF NOT EXISTS(SELECT FROM public.audit_logs a WHERE a.organization_id=NEW.organization_id AND a.user_id=NEW.actor
  AND a.resource_type='case_person_reconciliation' AND a.resource_id=NEW.id::text AND a.action='case.person_identity.'||phase
  AND (a.details->>'requestHash')=NEW.request_hash AND (a.details->>'proposalId')=proposal_id::text
  AND (a.details->>'caseId')=case_id::text AND (a.details->>'sourceFingerprint')=source_fingerprint
  AND public.ue_case_domain_row_current(a.xmin))
  THEN RAISE EXCEPTION 'CASE_PERSON_REVIEW_MANDATORY_AUDIT_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NULL;END;`
export const CASE_PERSON_REVIEW_GUARDS:PhysicalGuardContract={
 source:'apps/union-eyes/db/auth/case-person-review-guards.ts',references:[],tables:['ue_authority_requests'],constraints:[],
 functions:[['ue_guard_case_person_review',CASE_PERSON_REVIEW_GUARD_BODY],['ue_check_case_person_review_audit',CASE_PERSON_REVIEW_AUDIT_BODY]].map(([name,body])=>({name,body,args:'',returns:'trigger',language:'plpgsql',volatility:'v',path:'pg_catalog',callable:false})),
 triggers:[{table_name:'ue_authority_requests',name:'ue_case_person_review_guard',function_name:'ue_guard_case_person_review',tgtype:31,
  tgdeferrable:false,tginitdeferred:false,args_hex:'',definition:'CREATE TRIGGER ue_case_person_review_guard BEFORE INSERT OR UPDATE OR DELETE ON public.ue_authority_requests FOR EACH ROW EXECUTE FUNCTION public.ue_guard_case_person_review()'},
 {table_name:'ue_authority_requests',name:'ue_case_person_review_audit',function_name:'ue_check_case_person_review_audit',tgtype:5,
  tgdeferrable:true,tginitdeferred:true,args_hex:'',definition:'CREATE CONSTRAINT TRIGGER ue_case_person_review_audit AFTER INSERT ON public.ue_authority_requests DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.ue_check_case_person_review_audit()'}],
}
