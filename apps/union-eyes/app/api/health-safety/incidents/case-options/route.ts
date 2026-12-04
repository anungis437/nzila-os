import { withApi,ApiError } from '@/lib/api/framework'
import { assertIncidentOrganization } from '@/lib/health-safety/incident-authority'
import { eligibleIncidentCases,incidentCaseHandlingEligibility } from '@/lib/health-safety/incident-intake'
export const dynamic='force-dynamic'
export const GET=withApi({auth:{required:true},openapi:{tags:['Health-safety'],summary:'Case references currently eligible for attributed incident handling'}},async({request,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 const params=new URL(request.url).searchParams
 if(params.has('caseId')||params.has('caseKind'))return incidentCaseHandlingEligibility({organizationId,userId},{kind:params.get('caseKind'),id:params.get('caseId')})
 return eligibleIncidentCases({organizationId,userId},params.get('search')??'')
})
