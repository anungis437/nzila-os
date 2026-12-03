import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {withRLSContext} from '@/lib/db/with-rls-context'
import {casePersonReviewInput} from '@/lib/authority/case-person-review-contract'
import {readCasePersonReviewsIn,appendCasePersonReviewIn,findCasePersonReviewTargetsIn} from '@/lib/authority/store/case-person-review'
import {casePersonReviewApiError} from '@/lib/authority/case-person-review-api'
export const dynamic='force-dynamic'
/** Fixed formal namespace. Actual current kernel assignment authority decides every action;
 * membership-verification phases independently require the existing canonical admin boundary. */
export const GET=withApi({auth:{required:true}},async({userId,organizationId,params,request})=>{
 if(!userId||!organizationId)throw ApiError.forbidden('Organization context required')
 if(!zUUID.safeParse(params.id).success)throw ApiError.notFound('Formal case')
 const search=new URL(request.url).searchParams.get('search')
 try{
  if(search===null)return await withRLSContext({organizationId},tx=>readCasePersonReviewsIn(tx,{userId,organizationId},params.id))
  return await withRLSContext({organizationId},tx=>findCasePersonReviewTargetsIn(tx,{userId,organizationId},params.id,search))
 }catch(e){return casePersonReviewApiError(e)}
})
export const POST=withApi({auth:{required:true},body:casePersonReviewInput},async({userId,organizationId,params,body})=>{
 if(!userId||!organizationId)throw ApiError.forbidden('Organization context required')
 if(!zUUID.safeParse(params.id).success)throw ApiError.notFound('Formal case')
 try{return await withRLSContext({organizationId},tx=>appendCasePersonReviewIn(tx,{userId,organizationId},params.id,body))}catch(e){return casePersonReviewApiError(e)}
})
