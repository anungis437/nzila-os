import {withApi,ApiError} from '@/lib/api/framework'
import {assertIncidentOrganization} from '@/lib/health-safety/incident-authority'
import {readCommitteeContextIncidents} from '@/lib/health-safety/workflows'
export const dynamic='force-dynamic'
export const GET=withApi({auth:{required:true},openapi:{tags:['Health-safety'],summary:'Intersect a reviewed active committee context with current restricted case handling'}},async({request,params,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return readCommitteeContextIncidents({organizationId,userId},params.id)
})
