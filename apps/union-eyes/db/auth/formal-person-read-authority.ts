/** Private fixed-purpose case-read admission for the public identity fact projection.
 * It returns no person data and accepts no action or alternate principal. Two closed read
 * branches reuse the reviewed mutation family's canonical source/standing/restriction geometry,
 * with the actual kernel's member-visible/internal and emergency read semantics added explicitly. */
import {CASE_DOMAIN_AUTHORIZED_BODY} from './case-primary-domain-guards'
import {PACKET_RECEIPT_AUTHORITY_BODY} from './packet-lifecycle-authority'
export const FORMAL_PERSON_READ_FUNCTION='public.ue_case_person_projection_read_v1'
export const FORMAL_PERSON_READ_SIGNATURE='public.ue_case_person_projection_read_v1(uuid,uuid)'
const gate="requested_action NOT IN ('case:transition','case:close','case:disclose_to_member','case:comment','case:write_notes','case:assign')"
const start=PACKET_RECEIPT_AUTHORITY_BODY.indexOf('  IF NOT privileged AND member_role IN ('),ending=' THEN allowed:=true; END IF;'
const finish=PACKET_RECEIPT_AUTHORITY_BODY.indexOf(ending,start)
if(start<0||finish<0||!CASE_DOMAIN_AUTHORIZED_BODY.includes(gate))throw Error('Formal identity read requires explicit current case-policy reconciliation')
const emergency=PACKET_RECEIPT_AUTHORITY_BODY.slice(start,finish+ending.length)
if(!emergency.includes("AND 'read_internal'=ANY(m.powers)"))throw Error('Exact current emergency read power source required')
const emergencyReads=emergency.replace("AND 'read_internal'=ANY(m.powers)",()=>"AND power=ANY(m.powers)")
export function readBlock(action:'case:read'|'case:read_internal'|'case:export_sealed_evidence',result:string){
 const own=action==='case:read'
 // Each source transform is an exact reviewed seam. Source evolution must trigger
 // reconciliation rather than silently omitting a read restriction.
 const anchors=[
  '#variable_conflict use_variable','DECLARE actor text',gate,
  'SELECT id,claim_id,member_id INTO c',
  'SELECT id,created_by,grievant_id,represented_member_user_id,has_legal_implications,is_confidential INTO g',
  '  IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;',
  "IF requested_action='case:comment' AND NOT privileged AND",
  '(has_claim AND c.member_id=actor)',
  "(NOT has_claim AND (g.created_by=actor OR (person_identity->>'canonicalUserId')=actor))",
  '  END decision;','  RETURN allowed;',
 ]
 for(const anchor of anchors)if(CASE_DOMAIN_AUTHORIZED_BODY.split(anchor).length!==2)
  throw Error('Exact formal identity read source seam changed: '+anchor)
 return CASE_DOMAIN_AUTHORIZED_BODY
  .replace('#variable_conflict use_variable','')
  .replace('DECLARE actor text',()=>`DECLARE requested_action CONSTANT text:='${action}'; actor text`)
  .replace(gate,()=>`requested_action<>'${action}'`)
  .replace('SELECT id,claim_id,member_id INTO c',()=> 'SELECT id,claim_id,member_id,metadata,created_at INTO c')
  .replace('SELECT id,created_by,grievant_id,represented_member_user_id,has_legal_implications,is_confidential INTO g',()=> 'SELECT id,created_by,grievant_id,represented_member_user_id,created_at,has_legal_implications,is_confidential INTO g')
  .replace('  IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;',()=>`  IF NOT has_claim AND NOT has_grievance THEN EXIT decision; END IF;
  IF has_claim AND has_grievance AND (c.metadata->>'escalatedGrievanceId' IS DISTINCT FROM target_case_id::text
   OR c.metadata->>'escalationKernelIdentity' IS DISTINCT FROM target_case_id::text) THEN EXIT decision; END IF;
  IF has_claim AND NOT has_grievance AND (c.metadata->>'escalatedGrievanceId' IS NOT NULL OR c.metadata->>'escalationKernelIdentity' IS NOT NULL) THEN EXIT decision; END IF;`)
  .replace("IF requested_action='case:comment' AND NOT privileged AND",()=>`IF ${own?'true':'false'} AND NOT privileged AND`)
  .replace('(has_claim AND c.member_id=actor)',()=>'(has_claim AND c.member_id=actor AND isfinite(c.created_at) AND c.created_at<=checked_at)')
  .replace('(NOT has_claim AND (g.created_by=actor OR (person_identity->>\'canonicalUserId\')=actor))',()=>"(NOT has_claim AND isfinite(g.created_at) AND g.created_at<=checked_at AND (g.created_by=actor OR (person_identity->>'canonicalUserId')=actor))")
  .replace('  END decision;',()=>emergencyReads+'\n  END decision;')
  .replace('  RETURN allowed;',()=>`  ${result}:=allowed;`)
}
export const FORMAL_PERSON_READ_BODY=`
#variable_conflict use_variable
DECLARE member_visible boolean:=false;internal_visible boolean:=false;
BEGIN
 <<member_read>> ${readBlock('case:read','member_visible')}
 IF member_visible THEN RETURN true; END IF;
 <<internal_read>> ${readBlock('case:read_internal','internal_visible')}
 RETURN internal_visible;
END;`
