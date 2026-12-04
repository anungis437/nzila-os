import {ApiError} from '@/lib/api/framework'
import {AuthorityStoreError} from './store/executor'
import {MemberLifecycleError} from '@/lib/membership/lifecycle/errors'
/** Only reviewed domain denials become client-actionable. Genuine ACL/catalog/SQL faults
 * remain infrastructure failures; arbitrary 42501 is never normalized to a business refusal. */
export function casePersonReviewApiError(error:unknown):never{
 if(error instanceof MemberLifecycleError){if(error.status===403)throw ApiError.forbidden(error.message);throw error}
 if(error instanceof AuthorityStoreError){
  if(error.code==='DENIED')throw ApiError.forbidden(error.message)
  if(error.code==='NOT_FOUND')throw ApiError.notFound('Identity review')
  if(error.code==='PRECONDITION'||error.code==='IDEMPOTENCY_CONFLICT')throw ApiError.conflict(error.message)
  throw error
 }
 const conflicts=new Set(['CASE_PERSON_REVIEW_SOURCE_CHANGED','CASE_PERSON_REVIEW_PERSON_VERSION_CHANGED','CASE_PERSON_REVIEW_TERMINAL','CASE_PERSON_REVIEW_VERIFIED_CANONICAL_PROFILE_REQUIRED','CASE_PERSON_REVIEW_PRIMARY_SUBJECT_IMMUTABLE'])
 for(let cause=error as {message?:string;cause?:unknown}|null,depth=0;cause&&depth<8;cause=cause.cause as typeof cause,depth++){
  const code=String(cause.message??'').match(/^CASE_PERSON_REVIEW_[A-Z_]+$/)?.[0]
  if(code&&conflicts.has(code))throw ApiError.conflict('The recorded identity or proposal changed; reload before continuing.')
 }
 throw error
}
