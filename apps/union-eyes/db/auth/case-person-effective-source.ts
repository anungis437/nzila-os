import {CASE_PERSON_REVIEW_OPERATION} from '../../lib/authority/case-person-review-contract'

/** A source fragment, not a public lookup API. Every consumer retains its exact tenant/case
 * session or approved external-purpose admission. New facts are trustworthy only after the
 * reserved-operation adoption refusal and append/audit guards have been installed. */
export function effectiveCasePersonRecordSql(organization:string,caseId:string){
 return `SELECT person_receipt.result,${effectiveCasePersonLineageSql('person_receipt')} AS lineage_sha256 FROM public.ue_authority_requests person_receipt
  WHERE person_receipt.organization_id=${organization} AND person_receipt.operation='${CASE_PERSON_REVIEW_OPERATION}'
   AND (person_receipt.result->>'caseKind')='grievance' AND (person_receipt.result->>'caseId')=${caseId}::text
   AND (person_receipt.result->>'phase')='finalized'
  ORDER BY ((person_receipt.result->>'effectivePersonVersion'))::integer DESC,person_receipt.created_at DESC,person_receipt.id DESC LIMIT 1`
}

/** Opaque provenance for the exact immutable final receipt, never a directory/person lookup. */
export function effectiveCasePersonLineageSql(alias:string){
 return `encode(sha256(convert_to(jsonb_build_object('id',${alias}.id,'actor',${alias}.actor,'requestHash',${alias}.request_hash,
  'createdAt',to_char(${alias}.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),'result',${alias}.result)::text,'UTF8')),'hex')`
}
