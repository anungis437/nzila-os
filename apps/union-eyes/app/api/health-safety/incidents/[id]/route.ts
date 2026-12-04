import { withApi, ApiError } from '@/lib/api/framework'
import { assertIncidentOrganization } from '@/lib/health-safety/incident-authority'
import { readIncident,handleIncident } from '@/lib/health-safety/incident-records'
export const dynamic='force-dynamic'
const options={auth:{required:true},openapi:{tags:['Health-safety'],summary:'Handle an incident under current restricted case authority'}}
export const GET=withApi(options,async({request,params,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return readIncident({organizationId,userId},params.id)
})
export const PATCH=withApi(options,async({request,params,body,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return handleIncident({organizationId,userId},params.id,'correct',body)
})
export const DELETE=withApi(options,async({request,params,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return handleIncident({organizationId,userId},params.id,'archive')
})
