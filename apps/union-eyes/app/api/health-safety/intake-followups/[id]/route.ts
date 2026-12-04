import {withApi,ApiError} from '@/lib/api/framework'
import {assertIncidentOrganization} from '@/lib/health-safety/incident-authority'
import {handleIntakeFollowup} from '@/lib/health-safety/workflows'
export const dynamic='force-dynamic'
export const PATCH=withApi({auth:{required:true},openapi:{tags:['Health-safety'],summary:'Take accountable ownership or acknowledge receipt while clinical authority remains pending'}},async({request,params,organizationId,userId,body})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return handleIntakeFollowup({organizationId,userId},params.id,body)
})
