import { withApi, ApiError } from '@/lib/api/framework'
import { assertIncidentOrganization } from '@/lib/health-safety/incident-authority'
import { listIncidents } from '@/lib/health-safety/incident-records'
import { submitIncident } from '@/lib/health-safety/incident-intake'
export { INCIDENT_TYPE_MAP, SEVERITY_MAP, resolveIncidentDate, preprocessIncidentCreateBody, buildIncidentCreateValues } from '@/lib/health-safety/incident-input'
export const dynamic='force-dynamic'
const options={auth:{required:true},openapi:{tags:['Health-safety'],summary:'Case-governed workplace incident records'}}
export const GET=withApi(options,async({request,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return listIncidents({organizationId,userId},new URL(request.url).searchParams)
})
export const POST=withApi(options,async({request,body,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return submitIncident({organizationId,userId},body)
})
