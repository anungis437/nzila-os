/** Browser transport and current receipt controls with an explicit HTTP port.
 * These are not institutional authority, native SQL or real provider proof. */
import {createHash,randomUUID} from 'node:crypto'
import {it,expect,vi} from 'vitest'
import {externalArchiveFixture} from './external-packet-fixtures'
import {externalPacketBindingHash} from '../external-packet-seal'
import {retryExternalPacketDownload,type PendingExternalPacketDownload} from '../client/external-packet'
const digest=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex')
function fixture(){
 const f=externalArchiveFixture(),b=f.binding,bytes=new Uint8Array([0x50,0x4b,0x03,0x04,1,2,3,4]),hash=externalPacketBindingHash(b)
 const intent:PendingExternalPacketDownload={organizationId:b.representativeOrganizationId,actorUserId:b.representativeUserId,
  requestId:b.requestId,command:{operationId:randomUUID(),bindingSha256:hash},attempted:false}
 const release={purpose:'ue-external-packet-release/1',requestId:b.requestId,organizationId:b.organizationId,caseId:b.caseId,packetId:b.packetId,
  packetSha256:b.packetSha256,bindingSha256:hash,representativeUserId:b.representativeUserId,representativeOrganizationId:b.representativeOrganizationId,
  attestationRecordId:b.attestationRecordId,attestationSeal:b.attestationSeal,operationId:intent.command.operationId,releaseId:randomUUID(),
  grantRecordId:f.grantRecordId,grantSeal:f.grant.seal,releasedBy:b.representativeUserId,releasedAt:'2026-11-30T06:12:00.000Z',archiveSha256:digest(bytes),sizeBytes:bytes.length,seal:'1'.repeat(64)}
 const state={requestId:b.requestId,organizationId:b.organizationId,caseId:b.caseId,party:'recipient',binding:b,bindingSha256:hash,
  events:[{id:release.releaseId,kind:'archive_released',operationId:intent.command.operationId,recordedBy:b.representativeUserId,
   recordedAt:release.releasedAt,payload:{bindingSha256:hash,release}}],
  permissions:{requestId:b.requestId,party:'recipient',canConsent:false,canWithdraw:false,canApprove:false,canIssue:false,canRevoke:false,canDownload:true,canAcknowledge:true},delivery:'not_asserted'}
 const headers={'Content-Type':'application/zip','Content-Length':String(bytes.length),'x-handoff-organization':b.representativeOrganizationId,
  'x-handoff-case':b.caseId,'x-handoff-packet':b.packetId,'x-handoff-actor':encodeURIComponent(b.representativeUserId),
  'x-handoff-source-sha256':b.packetSha256,'x-handoff-seal-verified':'true','x-handoff-sha256':digest(bytes),
  'X-UE-Packet-Release-Id':release.releaseId,'X-UE-Packet-Archive-Sha256':release.archiveSha256,'X-UE-Packet-Release-Seal':release.seal,
  'X-UE-Packet-Request-Id':b.requestId,'X-UE-Packet-Purpose':'national_lro_handoff','X-UE-Packet-Binding-Sha256':hash,
  'X-UE-Packet-Source-Organization':b.organizationId}
 let returned=bytes,readCount=0
 const fetcher=vi.fn(async(_url:string,init?:RequestInit)=>{
  if(init?.method==='POST')return new Response(returned,{headers})
  readCount++;return Response.json({success:true,data:state})
 })
 return{b,intent,release,state,headers,fetcher,bytes,replaceBytes:(value:Uint8Array)=>{returned=new Uint8Array(value)},reads:()=>readCount,
  cached:():PendingExternalPacketDownload=>({...intent,attempted:true,bytes:bytes.slice(),releaseId:release.releaseId,archiveSha256:release.archiveSha256,releaseSeal:release.seal})}
}
it('returns actual verified bytes only after independently reading the current exact recipient receipt',async()=>{
 const f=fixture(),r=await retryExternalPacketDownload(f.intent,f.fetcher)
 expect(r.verified).toBe(true);if(r.verified)expect(r.bytes).toEqual(f.bytes)
 expect(f.reads()).toBe(2);expect(f.fetcher.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1)
})
it('rejects bytes whose transport digest is self-consistent but differs from the authoritative release digest',async()=>{
 const f=fixture(),different=f.bytes.slice();different[7]=9;f.replaceBytes(different);f.headers['x-handoff-sha256']=digest(different)
 expect((await retryExternalPacketDownload(f.intent,f.fetcher)).verified).toBe(false)
})
it('rehashes retained bytes on retry instead of trusting their unchanged length and old receipt metadata',async()=>{
 const f=fixture(),cached=f.cached();cached.bytes![7]=9
 expect((await retryExternalPacketDownload(cached,f.fetcher)).verified).toBe(false)
 expect(f.fetcher.mock.calls.every(c=>c[1]?.method!=='POST')).toBe(true)
})
it('can verify exact retained bytes without creating another release',async()=>{
 const f=fixture();expect((await retryExternalPacketDownload(f.cached(),f.fetcher)).verified).toBe(true)
 expect(f.reads()).toBe(1);expect(f.fetcher.mock.calls.every(c=>c[1]?.method!=='POST')).toBe(true)
})
it('does not return retained bytes after current authorization is withdrawn',async()=>{
 const f=fixture();f.state.permissions.canDownload=false
 expect((await retryExternalPacketDownload(f.cached(),f.fetcher)).verified).toBe(false)
})
it('refuses recipient organization and actor substitution before requesting archive bytes',async()=>{
 for(const change of [{organizationId:randomUUID()},{actorUserId:'unrelated-principal'}]){
  const f=fixture();expect((await retryExternalPacketDownload({...f.intent,...change},f.fetcher)).verified).toBe(false)
  expect(f.fetcher.mock.calls.every(c=>c[1]?.method!=='POST')).toBe(true)
 }
})
it('does not substitute a recorded release for bytes lost in transport, and retries the original operation',async()=>{
 const f=fixture(),r=await retryExternalPacketDownload({...f.intent,attempted:true},f.fetcher)
 expect(r.verified).toBe(true)
 const posts=f.fetcher.mock.calls.filter(c=>c[1]?.method==='POST');expect(posts).toHaveLength(1)
 expect(JSON.parse(String(posts[0][1]?.body))).toEqual(f.intent.command)
})
it('refuses another request header even when its byte digest is valid',async()=>{
 const f=fixture();f.headers['X-UE-Packet-Request-Id']=randomUUID()
 expect((await retryExternalPacketDownload(f.intent,f.fetcher)).verified).toBe(false)
})

it('withholds retained bytes if the operation is cancelled during current readback',async()=>{
 const f=fixture(),controller=new AbortController()
 const fetcher=async(url:string,init?:RequestInit)=>{const response=await f.fetcher(url,init);controller.abort();return response}
 expect((await retryExternalPacketDownload(f.cached(),fetcher,controller.signal)).verified).toBe(false)
})

it('discards unverified cached bytes and can recover by retrieving the same immutable operation again',async()=>{
 const f=fixture(),cached=f.cached();cached.bytes![7]=9
 const first=await retryExternalPacketDownload(cached,f.fetcher)
 expect(first.verified).toBe(false);expect(first.pending.bytes).toBeUndefined()
 const retry=await retryExternalPacketDownload(first.pending,f.fetcher)
 expect(retry.verified).toBe(true)
 const posts=f.fetcher.mock.calls.filter(c=>c[1]?.method==='POST');expect(posts).toHaveLength(1)
 expect(JSON.parse(String(posts[0][1]?.body))).toEqual(f.intent.command)
})
