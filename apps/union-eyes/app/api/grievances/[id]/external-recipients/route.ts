import {NextResponse} from 'next/server'
import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {ExternalRecipientLinkCommandSchema} from '@/lib/representation-workflows/external-recipient-link-contract'
import {readExternalRecipientContext,readExternalRecipientLink,listExternalRecipientLinks,recordExternalRecipientLink} from '@/lib/representation-workflows/external-recipient-link-service'
export const dynamic='force-dynamic'
const reply=(data:unknown)=>NextResponse.json({success:true,data},{headers:{'Cache-Control':'private, no-store'}})
export const POST=withApi({auth:{required:true},entitlement:'grievance_case_suite',body:ExternalRecipientLinkCommandSchema,
 openapi:{tags:['Grievances'],summary:'Record a named external recipient as pending; no access grant'}},async({organizationId,userId,params,body})=>{
 if(!organizationId||!userId||!zUUID.safeParse(params.id).success)throw ApiError.notFound('Formal case')
 return reply(await recordExternalRecipientLink({organizationId,userId},params.id,body))
})
export const GET=withApi({auth:{required:true},entitlement:'grievance_case_suite',openapi:{tags:['Grievances'],summary:'Read back own immutable external-recipient intent'}},
 async({organizationId,userId,params,request})=>{
 if(!organizationId||!userId||!zUUID.safeParse(params.id).success)throw ApiError.notFound('Formal case')
 const query=new URL(request.url).searchParams,operationId=query.get('operationId')
 if(query.get('list')==='1')return reply(await listExternalRecipientLinks({organizationId,userId},params.id))
 if(!operationId)return reply(await readExternalRecipientContext({organizationId,userId},params.id))
 if(!zUUID.safeParse(operationId).success)throw ApiError.notFound('Recipient intent')
 return reply(await readExternalRecipientLink({organizationId,userId},params.id,operationId))
})
