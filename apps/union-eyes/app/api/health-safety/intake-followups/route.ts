import {withApi,ApiError} from '@/lib/api/framework'
import {assertIncidentOrganization} from '@/lib/health-safety/incident-authority'
import {listIntakeFollowups,intakeFollowupEntry} from '@/lib/health-safety/workflows'
export const dynamic='force-dynamic'
export const GET=withApi({auth:{required:true},openapi:{tags:['Health-safety'],summary:'Operational receipt metadata only; no incident content or clinical resolution'}},async({request,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 if(new URL(request.url).searchParams.get('view')==='entry')return intakeFollowupEntry({organizationId,userId})
 return listIntakeFollowups({organizationId,userId})
})
