import {NextResponse} from 'next/server'
import {withApi,ApiError,zUUID} from '@/lib/api/framework'
import {ExternalPacketDownloadCommandSchema} from '@/lib/representation-workflows/external-packet-contract'
import {releaseExternalPacket} from '@/lib/representation-workflows/external-packet-release-service'
export const dynamic='force-dynamic'
export const POST=withApi({auth:{required:true},body:ExternalPacketDownloadCommandSchema,
 openapi:{tags:['Representation'],summary:'Read back, scan and release an exact named-recipient sealed packet archive'}},
 async({organizationId,userId,params,body})=>{
  if(!organizationId||!userId||!zUUID.safeParse(params.id).success)throw ApiError.notFound('Packet receipt')
  // The outer service resolves only after its transaction commits. No stream
  // starts while source authorization/audit settlement is still pending.
  const result=await releaseExternalPacket({organizationId,userId},params.id,body)
  return new NextResponse(new Uint8Array(result.bytes),{headers:{'Content-Type':'application/zip',
   'Content-Disposition':`attachment; filename="external-packet-${result.release.releaseId}.zip"`,
   'Content-Length':String(result.bytes.length),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
   'X-UE-Packet-Release-Id':result.release.releaseId,'X-UE-Packet-Archive-Sha256':result.release.archiveSha256,
   'X-UE-Packet-Release-Seal':result.release.seal,'X-UE-Packet-Request-Id':result.release.requestId,
   'X-UE-Packet-Purpose':'national_lro_handoff','X-UE-Packet-Binding-Sha256':result.release.bindingSha256,
   'X-UE-Packet-Source-Organization':result.release.organizationId,
   'X-Handoff-Organization':organizationId,'X-Handoff-Case':result.release.caseId,
   'X-Handoff-Packet':result.release.packetId,'X-Handoff-Actor':encodeURIComponent(userId),
   'X-Handoff-Source-Sha256':result.release.packetSha256,'X-Handoff-Seal-Verified':'true',
   'X-Handoff-Sha256':result.release.archiveSha256}})
 })
