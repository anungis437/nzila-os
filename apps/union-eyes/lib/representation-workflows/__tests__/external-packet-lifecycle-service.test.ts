/** Production service+MAC+recovery controls with an explicit purpose-RPC and
 * transaction transport. No real session, governance vote or SQL authority
 * qualification is inferred; the separate SQL family tests actual writes. */
import {randomUUID} from 'node:crypto'
import {beforeEach,afterEach,it,expect,vi} from 'vitest'
import type {RLSTx} from '@/lib/db/with-rls-context'
const m=vi.hoisted(()=>({user:'',org:'',party:'member',permissions:{} as Record<string,boolean>,events:[] as Record<string,unknown>[],
 binding:{} as Record<string,unknown>,hash:'',now:'2026-11-30T06:10:00.000Z',profile:null as null|Record<string,unknown>,failAudit:false}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:()=>{throw Error('Use the explicit controlled transaction port')}}))
vi.mock('@/lib/authority/store/route-adapter',()=>({drizzleExecutor:(tx:unknown)=>tx,kernelDeps:{}}))
import {externalArchiveFixture,externalArchiveFixtureKey} from './external-packet-fixtures'
import {externalPacketBindingHash,verifiedExternalPacketGrant,sealExternalPacketRelease,verifiedExternalPacketReceipt} from '../external-packet-seal'
import {readExternalPacketIn,consentExternalPacketIn,issueExternalPacketIn,approveExternalPacketIn,acknowledgeExternalPacketIn} from '../external-packet-lifecycle-service'
let key:string|undefined
beforeEach(()=>{key=process.env.EVIDENCE_SEAL_KEY;process.env.EVIDENCE_SEAL_KEY=externalArchiveFixtureKey;m.events=[];m.profile=null;m.failAudit=false})
afterEach(()=>{if(key===undefined)delete process.env.EVIDENCE_SEAL_KEY;else process.env.EVIDENCE_SEAL_KEY=key})
function fixture(){
 const f=externalArchiveFixture(),b=f.binding;m.binding=b;m.hash=externalPacketBindingHash(b);m.user=b.representedMemberUserId;m.org=b.organizationId;m.party='member'
 m.permissions={canConsent:true,canWithdraw:true,canApprove:false,canIssue:false,canRevoke:false,canDownload:false,canAcknowledge:false}
 const query=vi.fn(async(text:string,args:unknown[]=[]):Promise<{rows:unknown[]} >=>{
  if(text.includes("current_setting('app.current_user_id'"))return{rows:[{u:m.user}]}
  if(text.includes("current_setting('app.current_org_id'"))return{rows:[{org:m.org}]}
  if(text.includes('ue_external_packet_read_v1'))return{rows:[{value:{requestId:b.requestId,organizationId:b.organizationId,caseId:b.caseId,
   party:m.party,binding:b,bindingSha256:m.hash,events:m.events.map(e=>{
    let payload=e.payload
    if(e.recordedBy!==m.user){const p=e.payload as Record<string,unknown>
     payload=m.party==='recipient'&&e.kind==='grant_issued'?{bindingSha256:p.bindingSha256,grant:p.grant}
      :m.party==='issuer'&&e.kind==='member_consented'?p:null}
    return{...e,payload}
   })}}]}
  if(text.includes('ue_external_packet_permissions_v1'))return{rows:[{value:{requestId:b.requestId,party:m.party,...m.permissions}}]}
  if(text.includes("date_trunc('milliseconds'"))return{rows:[{at:m.now}]}
  if(text.includes('FROM public.user_signatures'))return{rows:m.profile?[m.profile]:[]}
  if(text.includes('ue_external_packet_append_v1')){
   if(m.failAudit)throw Error('controlled atomic SQL audit refusal')
   const [requestId,kind,eventId,operationId,recordedAt,encoded]=args
   expect(requestId).toBe(b.requestId)
   m.events.push({id:eventId,kind,operationId,recordedBy:m.user,recordedAt,payload:JSON.parse(String(encoded))})
   return{rows:[{value:{eventId,recordedAt,recordedNow:true}}]}
  }
  throw Error('Unexpected controlled SQL transport: '+text.slice(0,120))
 })
 return{f,b,query,tx:{query} as unknown as RLSTx,actor:()=>({userId:m.user,organizationId:m.org}),asIssuer:()=>{
  m.user=b.issuerUserId;m.party='issuer';m.permissions.canConsent=false;m.permissions.canIssue=true
  m.profile={id:f.grant.signatureId,image_hash:f.grant.imageHash,display_name:f.grant.displayName,display_title:f.grant.displayTitle}
 }}
}
const consent=(hash:string,operationId=randomUUID())=>({operationId,bindingSha256:hash,agreeExactPurpose:true,
 acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false})
it('recovers a committed consent through independent GET and reuses the exact original operation after a lost ACK',async()=>{
 const f=fixture(),c=consent(m.hash)
 await consentExternalPacketIn(f.tx,f.actor(),f.b.requestId,c)
 m.permissions.canConsent=false
 const read=await readExternalPacketIn(f.tx,f.actor(),f.b.requestId)
 expect(read.events).toHaveLength(1);expect(read.delivery).toBe('not_asserted')
 const replay=await consentExternalPacketIn(f.tx,f.actor(),f.b.requestId,c)
 expect(replay).toMatchObject({eventId:read.events[0].id,replay:true});expect(m.events).toHaveLength(1)
 await expect(consentExternalPacketIn(f.tx,f.actor(),f.b.requestId,{...c,acknowledgePrivilegedContent:true})).rejects.toThrow('different immutable')
})
it('refuses claimed actor/tenant substitution and a wrong immutable source hash before any mutation',async()=>{
 const f=fixture()
 await expect(consentExternalPacketIn(f.tx,{...f.actor(),userId:'claimed:other'},f.b.requestId,consent(m.hash))).rejects.toThrow('ACTOR_NOT_SESSION')
 await expect(consentExternalPacketIn(f.tx,{...f.actor(),organizationId:randomUUID()},f.b.requestId,consent(m.hash))).rejects.toThrow('unavailable')
 await expect(consentExternalPacketIn(f.tx,f.actor(),f.b.requestId,consent('0'.repeat(64)))).rejects.toThrow('different immutable')
 expect(m.events).toEqual([])
})
it('requires the real current permission and own active signature, then signs the exact consent/packet/recipient binding',async()=>{
 const f=fixture();await consentExternalPacketIn(f.tx,f.actor(),f.b.requestId,consent(m.hash));f.asIssuer()
 const c={operationId:randomUUID(),bindingSha256:m.hash,signatureId:f.f.grant.signatureId,approveExactExternalRelease:true}
 m.permissions.canIssue=false;await expect(issueExternalPacketIn(f.tx,f.actor(),f.b.requestId,c)).rejects.toThrow('unavailable')
 m.permissions.canIssue=true;m.profile=null;await expect(issueExternalPacketIn(f.tx,f.actor(),f.b.requestId,c)).rejects.toThrow('own current saved signature')
 f.asIssuer();const result=await issueExternalPacketIn(f.tx,f.actor(),f.b.requestId,c),e=m.events.find(e=>e.kind==='grant_issued')!
 const grant=verifiedExternalPacketGrant((e.payload as {grant:unknown}).grant,f.b,externalArchiveFixtureKey)
 expect(grant).toMatchObject({operationId:c.operationId,representativeUserId:f.b.representativeUserId,
  consentRecordId:m.events[0].id,attestationRecordId:f.b.attestationRecordId,signatureId:c.signatureId})
 expect((await issueExternalPacketIn(f.tx,f.actor(),f.b.requestId,c)).eventId).toBe(result.eventId)
})
it('does not treat plausible grant hashes or generic recorded metadata as a genuine server signature',async()=>{
 const f=fixture();m.user=f.b.representativeUserId;m.org=f.b.representativeOrganizationId;m.party='recipient';m.permissions.canDownload=true
 m.events=[{id:f.f.grantRecordId,kind:'grant_issued',operationId:f.f.grant.operationId,recordedBy:f.b.issuerUserId,
  recordedAt:f.f.grant.issuedAt,payload:{bindingSha256:m.hash,grant:{...f.f.grant,seal:'0'.repeat(64)}}}]
 await expect(readExternalPacketIn(f.tx,f.actor(),f.b.requestId)).rejects.toThrow('seal mismatch')
 expect(f.query.mock.calls.some(c=>c[0].includes('append_v1'))).toBe(false)
})
it('accepts only the named recipient and an exact verified release when recording acknowledgement',async()=>{
 const f=fixture(),releaseId=randomUUID(),release=sealExternalPacketRelease({purpose:'ue-external-packet-release/1',
  requestId:f.b.requestId,organizationId:f.b.organizationId,caseId:f.b.caseId,packetId:f.b.packetId,packetSha256:f.b.packetSha256,
  bindingSha256:m.hash,representativeUserId:f.b.representativeUserId,representativeOrganizationId:f.b.representativeOrganizationId,
  attestationRecordId:f.b.attestationRecordId,attestationSeal:f.b.attestationSeal,operationId:randomUUID(),releaseId,
  grantRecordId:f.f.grantRecordId,grantSeal:f.f.grant.seal,releasedBy:f.b.representativeUserId,releasedAt:m.now,
  archiveSha256:'d'.repeat(64),sizeBytes:123},f.b,f.f.grantRecordId,f.f.grant,externalArchiveFixtureKey)
 m.user=f.b.representativeUserId;m.org=f.b.representativeOrganizationId;m.party='recipient'
 m.permissions.canConsent=false;m.permissions.canDownload=true;m.permissions.canAcknowledge=true
 m.events=[{id:f.f.grantRecordId,kind:'grant_issued',operationId:f.f.grant.operationId,recordedBy:f.b.issuerUserId,
  recordedAt:f.f.grant.issuedAt,payload:{bindingSha256:m.hash,grant:f.f.grant}},
  {id:releaseId,kind:'archive_released',operationId:release.operationId,recordedBy:m.user,recordedAt:release.releasedAt,payload:{bindingSha256:m.hash,release}}]
 const command={operationId:randomUUID(),bindingSha256:m.hash,releaseId,archiveSha256:release.archiveSha256,
  releaseSeal:release.seal,acknowledgeExactPacket:true}
 await expect(acknowledgeExternalPacketIn(f.tx,f.actor(),f.b.requestId,{...command,releaseSeal:'0'.repeat(64)})).rejects.toThrow('different immutable')
 const result=await acknowledgeExternalPacketIn(f.tx,f.actor(),f.b.requestId,command),record=m.events.find(e=>e.kind==='recipient_acknowledged')!
 const receipt=verifiedExternalPacketReceipt((record.payload as {receipt:unknown}).receipt,f.b,f.f.grantRecordId,f.f.grant,release,externalArchiveFixtureKey)
 expect(receipt).toMatchObject({receiptId:result.eventId,releaseId,acknowledgedBy:f.b.representativeUserId,archiveSha256:release.archiveSha256})
 expect((await acknowledgeExternalPacketIn(f.tx,f.actor(),f.b.requestId,command)).replay).toBe(true)
})
it('propagates mandatory SQL audit failure and refuses unpermitted approval instead of inventing an authority line',async()=>{
 const f=fixture();m.failAudit=true
 await expect(consentExternalPacketIn(f.tx,f.actor(),f.b.requestId,consent(m.hash))).rejects.toThrow('atomic SQL audit refusal')
 expect(m.events).toEqual([])
 await expect(approveExternalPacketIn(f.tx,f.actor(),f.b.requestId,{operationId:randomUUID(),bindingSha256:m.hash,
  decision:'approved',rationale:'Controlled recorded rationale'})).rejects.toThrow('unavailable')
 expect(m.events).toEqual([])
})
