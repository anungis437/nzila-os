import {effectiveCasePersonRecordSql} from './case-person-effective-source'
import {casePersonSourceDigestSql} from '../../lib/authority/case-person-review-contract'
/** Source-rendered identity predicates, never a client-supplied SQL or alternate-principal API.
 * Callers must retain their own exact-case, session, purpose and classification boundaries.
 * Canonical membership/lifecycle is a separate current fact; matching a directory row grants nothing.
 */
export function canonicalBusinessPersonSql(org:string,canonical:string,person:string,allowLegacyCanonical:string):string{
 return `(${canonical} IS NOT NULL AND ${person} IS NOT NULL
  AND length(${canonical}) BETWEEN 1 AND 255 AND ${canonical}=btrim(${canonical}) AND ${canonical}!~'[[:cntrl:]]'
  AND (SELECT count(*) FROM public.organization_members person_count WHERE person_count.organization_id=${org} AND person_count.user_id=${canonical})<=1
  AND NOT EXISTS(SELECT FROM public.organization_members person_collision WHERE person_collision.id=${person}
   AND (person_collision.organization_id<>${org} OR person_collision.user_id<>${canonical}))
  AND (EXISTS(SELECT FROM public.organization_members person_link WHERE person_link.organization_id=${org} AND person_link.id=${person}
    AND person_link.user_id=${canonical} AND person_link.status='active' AND person_link.deleted_at IS NULL)
   OR (${allowLegacyCanonical} AND ${person}::text=${canonical})))`
}

export function formalPersonCompatibleSql(org:string,canonical:string,legacy:string,imported:string):string{
 return `(${canonical} IS NOT NULL AND length(${canonical}) BETWEEN 1 AND 255 AND ${canonical}=btrim(${canonical}) AND ${canonical}!~'[[:cntrl:]]'
  AND (SELECT count(*) FROM public.organization_members person_count WHERE person_count.organization_id=${org} AND person_count.user_id=${canonical})<=1
  AND (${legacy} IS NULL OR ${canonicalBusinessPersonSql(org,canonical,legacy,`NOT (${imported})`)}))`
}

/** Exact existing formal-source subject binding. A finalized reconciliation replaces only
 * derived person facts; stale receipts never fall back to the old person. Consumers retain
 * their current consent, institution, issuer, class and canonical standing checks. */
export function effectiveFormalSubjectSql(org:string,caseId:string,sourceAlias:string,expectedPrincipal:string,businessPerson?:string):string{
 const finals=effectiveCasePersonRecordSql(org,caseId),canonical=`${sourceAlias}.represented_member_user_id`,legacy=`${sourceAlias}.grievant_id`
 const imported=`(${sourceAlias}.source_system IS NOT NULL OR ${sourceAlias}.external_case_id IS NOT NULL)`
 const finalCanonical="person_final.result->>'targetUserId'",finalDirectory="(person_final.result->>'targetDirectoryId')::uuid"
 return `(CASE WHEN EXISTS(SELECT FROM (${finals}) person_final) THEN
  EXISTS(SELECT FROM (${finals}) person_final WHERE person_final.result->>'sourceFingerprint'=${casePersonSourceDigestSql(sourceAlias)}
   AND ${finalCanonical}=${expectedPrincipal} AND ${canonicalBusinessPersonSql(org,finalCanonical,finalDirectory,'false')}
   ${businessPerson?`AND ${canonicalBusinessPersonSql(org,finalCanonical,businessPerson,'false')}`:''})
 ELSE ${canonical}=${expectedPrincipal} AND ${formalPersonCompatibleSql(org,canonical,legacy,imported)}
  ${businessPerson?`AND ${canonicalBusinessPersonSql(org,canonical,businessPerson,`NOT ${imported}`)}`:''} END)`
}
