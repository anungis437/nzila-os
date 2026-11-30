import {withApi,ApiError} from '@/lib/api/framework'
import {assertIncidentOrganization} from '@/lib/health-safety/incident-authority'
import {handleCommitteeContext} from '@/lib/health-safety/workflows'
export const dynamic='force-dynamic'
export const PATCH=withApi({auth:{required:true},openapi:{tags:['Health-safety'],summary:'Record actual source-context review or revocation under current case authority'}},async({request,params,organizationId,userId,body})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return handleCommitteeContext({organizationId,userId},params.id,body)
})
