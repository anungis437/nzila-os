import { withApi, ApiError } from '@/lib/api/framework'
import { assertIncidentOrganization } from '@/lib/health-safety/incident-authority'
import { handleIncident } from '@/lib/health-safety/incident-records'
export const dynamic='force-dynamic'
export const POST=withApi({auth:{required:true},openapi:{tags:['Health-safety'],summary:'Close an incident under current case handling and transition authority'}},async({request,params,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return handleIncident({organizationId,userId},params.id,'close')
})
