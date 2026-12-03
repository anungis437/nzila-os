import {withApi,ApiError} from '@/lib/api/framework'
import {assertIncidentOrganization} from '@/lib/health-safety/incident-authority'
import {listCommitteeContexts,proposeCommitteeContext} from '@/lib/health-safety/workflows'
export const dynamic='force-dynamic'
export const GET=withApi({auth:{required:true},openapi:{tags:['Health-safety'],summary:'Source-reviewed committee filters for a currently entitled typed case'}},async({request,organizationId,userId})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 const query=new URL(request.url).searchParams
 return listCommitteeContexts({organizationId,userId},{kind:query.get('caseKind'),id:query.get('caseId')})
})
export const POST=withApi({auth:{required:true},successStatus:201,openapi:{tags:['Health-safety'],summary:'Propose a source reference as a committee context filter; grants no clinical authority'}},async({request,organizationId,userId,body})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Organization context required')
 assertIncidentOrganization(request,organizationId)
 return proposeCommitteeContext({organizationId,userId},body)
})
