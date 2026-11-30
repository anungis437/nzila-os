import {NextResponse} from 'next/server'
import {withApi,ApiError} from '@/lib/api/framework'
import {ExternalRecipientCodeCommandSchema} from '@/lib/representation-workflows/external-recipient-code'
import {createExternalRecipientCode,readExternalRecipientCode,listExternalRecipientCodes,revokeExternalRecipientCode} from '@/lib/representation-workflows/external-recipient-service'
export const dynamic='force-dynamic'
const reply=(data:unknown)=>NextResponse.json({success:true,data},{headers:{'Cache-Control':'private, no-store','Pragma':'no-cache'}})
export const POST=withApi({auth:{required:true},body:ExternalRecipientCodeCommandSchema,
 openapi:{tags:['Representation'],summary:'Create an own expiring identity sharing code; no access grant'}},async({organizationId,userId,body})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Current organization required')
 return reply(await createExternalRecipientCode({organizationId,userId},body))
})
export const GET=withApi({auth:{required:true},openapi:{tags:['Representation'],summary:'Read back own identity sharing code'}},async({organizationId,userId,request})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Current organization required')
 const codeId=new URL(request.url).searchParams.get('codeId')
 if(!codeId)return reply(await listExternalRecipientCodes({organizationId,userId}))
 return reply(await readExternalRecipientCode({organizationId,userId},codeId))
})
export const DELETE=withApi({auth:{required:true},body:ExternalRecipientCodeCommandSchema,
 openapi:{tags:['Representation'],summary:'Revoke own unused identity sharing code'}},async({organizationId,userId,body})=>{
 if(!organizationId||!userId)throw ApiError.forbidden('Current organization required')
 return reply(await revokeExternalRecipientCode({organizationId,userId},body))
})
