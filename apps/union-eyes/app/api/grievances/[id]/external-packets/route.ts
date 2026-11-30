import {NextResponse} from 'next/server'
import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {ExternalPacketPrepareCommandSchema,ExternalPacketChoiceQuerySchema} from '@/lib/representation-workflows/external-packet-contract'
import {prepareExternalPacket,externalPacketChoices} from '@/lib/representation-workflows/external-packet-prepare-service'
export const dynamic='force-dynamic'
export const POST=withApi({auth:{required:true},entitlement:'grievance_case_suite',body:ExternalPacketPrepareCommandSchema,
 openapi:{tags:['Representation'],summary:'Prepare an exact signed packet for real member consent and governed approval'}},
 async({organizationId,userId,params,body})=>{
  if(!organizationId||!userId||!zUUID.safeParse(params.id).success)throw ApiError.notFound('Formal case')
  return NextResponse.json({success:true,data:await prepareExternalPacket({organizationId,userId},params.id,body)},
   {headers:{'Cache-Control':'private, no-store'}})
 })
export const GET=withApi({auth:{required:true},entitlement:'grievance_case_suite',openapi:{tags:['Representation'],summary:'Read actual signed packet, pending recipient and currently adopted office choices'}},
 async({organizationId,userId,params,request})=>{
  if(!organizationId||!userId||!zUUID.safeParse(params.id).success)throw ApiError.notFound('Formal case')
  const q=new URL(request.url).searchParams,input=ExternalPacketChoiceQuerySchema.parse({riskClass:q.get('riskClass'),requiredApprovals:Number(q.get('requiredApprovals')),expiresAt:q.get('expiresAt')})
  return NextResponse.json({success:true,data:await externalPacketChoices({organizationId,userId},params.id,input)},
   {headers:{'Cache-Control':'private, no-store'}})
 })
