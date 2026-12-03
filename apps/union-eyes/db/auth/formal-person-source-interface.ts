/** Fixed identity-purpose names and private source-call geometry. No actor override. */
export const FORMAL_PERSON_IDENTITY_FUNCTION='public.ue_case_represented_identity_v1'
export const FORMAL_PERSON_IDENTITY_ARGUMENTS='row_org uuid, target_case uuid, proposed_legacy uuid DEFAULT NULL'
export const FORMAL_PERSON_IDENTITY_SIGNATURE='public.ue_case_represented_identity_v1(uuid,uuid,uuid)'
export const FORMAL_PERSON_IDENTITY_OWNER='nzila_auth_org_authority_reader'
export const FORMAL_PERSON_SOURCE_FUNCTION='public.ue_case_person_source_v1'
export const FORMAL_PERSON_SOURCE_SIGNATURE='public.ue_case_person_source_v1(uuid,uuid,uuid)'
/** Insert only after the caller admits its exact stored case/source purpose. Restore
 * temporary bounds on success and every SQL failure; no human session is manufactured. */
export function readStructuralCasePersonSql(org:string,caseId:string,into:string):string{
 return `DECLARE prior_person_org text:=current_setting('ue.person_identity_org',true);
 prior_person_case text:=current_setting('ue.person_identity_case',true);
 BEGIN
  PERFORM set_config('ue.person_identity_org',${org}::text,true);
  PERFORM set_config('ue.person_identity_case',${caseId}::text,true);
  ${into}:=${FORMAL_PERSON_SOURCE_FUNCTION}(${org},${caseId},NULL::uuid);
  PERFORM set_config('ue.person_identity_org',coalesce(prior_person_org,''),true);
  PERFORM set_config('ue.person_identity_case',coalesce(prior_person_case,''),true);
 EXCEPTION WHEN OTHERS THEN
  PERFORM set_config('ue.person_identity_org',coalesce(prior_person_org,''),true);
  PERFORM set_config('ue.person_identity_case',coalesce(prior_person_case,''),true);
  RAISE;
 END;`
}
