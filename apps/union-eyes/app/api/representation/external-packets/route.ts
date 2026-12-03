import {NextResponse} from 'next/server'
import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {listExternalPackets} from '@/lib/representation-workflows/external-packet-lifecycle-service'
export const dynamic='force-dynamic'
export const GET=withApi({auth:{required:true},openapi:{tags:['Representation'],summary:'Discover only own opaque external packet receipt IDs'}},
 async({organizationId,userId,request})=>{
  if(!organizationId||!userId)throw ApiError.forbidden('Current organization required')
  const query=new URL(request.url).searchParams,at=query.get('afterAt'),id=query.get('afterId')
  if((at===null)!==(id===null)||(id!==null&&!zUUID.safeParse(id).success))throw ApiError.badRequest('Invalid packet receipt cursor')
  return NextResponse.json({success:true,data:await listExternalPackets({organizationId,userId},at&&id?{createdAt:at,requestId:id}:null)},
   {headers:{'Cache-Control':'private, no-store'}})
 })
