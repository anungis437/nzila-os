import {z} from 'zod'
import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {withRLSContext} from '@/lib/db/with-rls-context'
import {readCasePersonReceiptIn} from '@/lib/authority/store/case-person-review'
import {casePersonReviewApiError} from '@/lib/authority/case-person-review-api'
export const dynamic='force-dynamic'
const phase=z.enum(['proposed','verified','finalized','rejected','withdrawn'])
export const GET=withApi({auth:{required:true}},async({userId,organizationId,params,request})=>{
 if(!userId||!organizationId)throw ApiError.forbidden('Organization context required')
 if(!zUUID.safeParse(params.id).success||!zUUID.safeParse(params.proposalId).success)throw ApiError.notFound('Identity receipt')
 const parsed=phase.safeParse(new URL(request.url).searchParams.get('phase'))
 if(!parsed.success)throw ApiError.badRequest('Invalid identity phase')
 try{return await withRLSContext({organizationId},tx=>readCasePersonReceiptIn(tx,{userId,organizationId},params.id,params.proposalId,parsed.data))}catch(e){return casePersonReviewApiError(e)}
})
