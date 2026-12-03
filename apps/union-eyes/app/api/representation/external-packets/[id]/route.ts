import {NextResponse} from 'next/server'
import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {readExternalPacket} from '@/lib/representation-workflows/external-packet-lifecycle-service'
export const dynamic='force-dynamic'
export const GET=withApi({auth:{required:true},openapi:{tags:['Representation'],summary:'Independently verify an own packet purpose and recorded actions'}},
 async({organizationId,userId,params})=>{
  if(!organizationId||!userId||!zUUID.safeParse(params.id).success)throw ApiError.notFound('Packet receipt')
  return NextResponse.json({success:true,data:await readExternalPacket({organizationId,userId},params.id)},
   {headers:{'Cache-Control':'private, no-store'}})
 })
