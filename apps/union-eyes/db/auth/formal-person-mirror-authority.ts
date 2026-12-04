/** Boolean-only admission for the transient primary-to-formal binding stage.
 * Ordinary case reads retain their completed-mirror requirements. This purpose
 * accepts no alternate actor/action and grants no access to structural facts. */
import { CASE_DOMAIN_AUTHORIZED_BODY } from './case-primary-domain-guards'
import { readStructuralCasePersonSql } from './formal-person-source-interface'
export const FORMAL_PERSON_MIRROR_FUNCTION='public.ue_case_primary_mirror_authorized_v1'
export const FORMAL_PERSON_MIRROR_SIGNATURE=FORMAL_PERSON_MIRROR_FUNCTION+'(uuid,uuid)'
function replaceOnce(source:string,before:string,after:string):string {
 if(source.split(before).length!==2)throw Error('Exact primary mirror authority seam changed: '+before)
 return source.replace(before,()=>after)
}
let body=CASE_DOMAIN_AUTHORIZED_BODY
body=replaceOnce(body,'DECLARE actor text',"DECLARE requested_action CONSTANT text:='case:transition'; actor text")
body=replaceOnce(body,'SELECT id,claim_id,member_id INTO c','SELECT id,claim_id,member_id,status,metadata,created_at INTO c')
body=replaceOnce(body,'SELECT id,created_by,grievant_id,represented_member_user_id,has_legal_implications,is_confidential INTO g',
 'SELECT id,created_by,grievant_id,represented_member_user_id,created_at,source_system,external_case_id,has_legal_implications,is_confidential INTO g')
body=replaceOnce(body,'  IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;',`  IF NOT has_claim OR NOT has_grievance OR s.id IS NULL OR s.claim_id IS DISTINCT FROM target_case_id OR s.grievance_id IS NOT NULL
    OR s.grievance_mirror_id IS NOT NULL OR s.mirror_recorded_at IS NOT NULL OR s.mirror_recorded_by IS NOT NULL
    OR c.status::text IN ('resolved','closed') OR c.status IS NULL OR c.metadata IS NULL OR jsonb_typeof(c.metadata)<>'object'
    OR c.metadata->>'escalatedGrievanceId' IS NOT NULL OR c.metadata->>'escalationKernelIdentity' IS NOT NULL
    OR c.created_at IS NULL OR NOT isfinite(c.created_at) OR c.created_at>checked_at
    OR NULLIF(current_setting('app.authority_delegation_id',true),'') IS NOT NULL THEN EXIT decision; END IF;
  IF has_grievance AND (g.created_by IS DISTINCT FROM actor OR g.represented_member_user_id IS DISTINCT FROM c.member_id
    OR g.source_system IS NOT NULL OR g.external_case_id IS NOT NULL
    OR g.created_at IS NULL OR NOT isfinite(g.created_at) OR g.created_at>checked_at) THEN EXIT decision; END IF;`)
const structural=`  IF has_grievance THEN
    ${readStructuralCasePersonSql('row_org','target_case_id','person_identity')}
    IF person_identity IS NULL THEN EXIT decision; END IF;
  END IF;`
body=replaceOnce(body,structural,`  ${readStructuralCasePersonSql('row_org','target_case_id','person_identity')}
  IF person_identity IS NULL OR person_identity->>'consistent' IS DISTINCT FROM 'true'
    OR person_identity->>'canonicalUserId' IS DISTINCT FROM c.member_id THEN EXIT decision; END IF;`)
// The completed-parent geometry is the sole replaced source block. Every actor,
// standing, relationship, mandate, delegation and restriction branch is retained.
body=replaceOnce(body,`  IF has_claim AND has_grievance THEN
    IF s.id IS NULL OR s.claim_id IS DISTINCT FROM target_case_id OR s.grievance_id IS NOT NULL
      OR s.grievance_mirror_id IS DISTINCT FROM target_case_id OR s.mirror_recorded_at IS NULL OR NOT isfinite(s.mirror_recorded_at)
      OR s.mirror_recorded_at>checked_at OR s.mirror_recorded_by IS NULL OR length(s.mirror_recorded_by) NOT BETWEEN 1 AND 255 OR s.mirror_recorded_by<>btrim(s.mirror_recorded_by) OR s.mirror_recorded_by ~ '[[:cntrl:]]'
      OR g.represented_member_user_id IS DISTINCT FROM c.member_id THEN EXIT decision; END IF;
  ELSIF s.id IS NOT NULL AND ((has_claim AND s.claim_id IS DISTINCT FROM target_case_id) OR (has_grievance AND s.grievance_id IS DISTINCT FROM target_case_id)) THEN EXIT decision; END IF;
`,'')
export const FORMAL_PERSON_MIRROR_BODY=body
