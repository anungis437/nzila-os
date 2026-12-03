import {NextResponse} from 'next/server'
import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {ExternalPacketActionCommandSchema} from '@/lib/representation-workflows/external-packet-contract'
import {consentExternalPacket,approveExternalPacket,issueExternalPacket,revokeExternalPacket,acknowledgeExternalPacket} from '@/lib/representation-workflows/external-packet-lifecycle-service'
export const dynamic='force-dynamic'
export const POST=withApi({auth:{required:true},body:ExternalPacketActionCommandSchema,openapi:{tags:['Representation'],summary:'Record an own exact-purpose packet action; no case or document grant'}},
 async({organizationId,userId,params,body})=>{
  if(!organizationId||!userId||!zUUID.safeParse(params.id).success)throw ApiError.notFound('Packet receipt')
  const actor={organizationId,userId},id=params.id
  const result=body.action==='consent'?await consentExternalPacket(actor,id,body.input)
   :body.action==='approve'?await approveExternalPacket(actor,id,body.input)
   :body.action==='issue'?await issueExternalPacket(actor,id,body.input)
   :body.action==='withdraw'?await revokeExternalPacket(actor,id,body.input,'member')
   :body.action==='revoke'?await revokeExternalPacket(actor,id,body.input,'issuer')
   :await acknowledgeExternalPacket(actor,id,body.input)
  return NextResponse.json({success:true,data:result},{headers:{'Cache-Control':'private, no-store'}})
 })
