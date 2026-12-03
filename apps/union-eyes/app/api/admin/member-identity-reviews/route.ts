import {withApi,ApiError} from '@/lib/api/framework'
import {withRLSContext} from '@/lib/db/with-rls-context'
import {readMemberIdentityReviewQueueIn} from '@/lib/authority/store/case-person-review'
import {casePersonReviewApiError} from '@/lib/authority/case-person-review-api'
export const dynamic='force-dynamic'
export const GET=withApi({auth:{required:true}},async({userId,organizationId,request})=>{
 if(!userId||!organizationId)throw ApiError.forbidden('Organization context required')
 const raw=new URL(request.url).searchParams.get('page')??'1'
 if(!/^[1-9][0-9]{0,3}$/.test(raw))throw ApiError.badRequest('Invalid review page')
 try{return await withRLSContext({organizationId},tx=>readMemberIdentityReviewQueueIn(tx,{userId,organizationId},Number(raw)))}catch(e){return casePersonReviewApiError(e)}
})
