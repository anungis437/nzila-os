/** Actual installed SDK -> HTTP -> active socket abort. The controlled receiver is not Resend delivery evidence. */
// @vitest-environment node
import { createServer,type Server } from 'node:http'
import { randomUUID } from 'node:crypto'
import { beforeAll,afterAll,expect,it,vi } from 'vitest'
vi.mock('@/lib/communications/address-suppression',()=>({extractAddress:(value:string)=>value,suppressedAddressHashes:async()=>new Set<string>(),isAddressSuppressed:()=>false}))
let server:Server,base:string,accepted=0,closed=0,mode:'hold'|'respond'='hold'
beforeAll(async()=>{
  server=createServer((request,response)=>{let body='';request.on('data',chunk=>{body+=chunk});request.on('end',()=>{expect(JSON.parse(body).subject).toBe('Controlled reminder');accepted++;if(mode==='respond'){response.writeHead(200,{'content-type':'application/json'});response.end(JSON.stringify({id:randomUUID()}))}else {response.on('close',()=>{if(!response.writableEnded)closed++});setTimeout(()=>{if(!response.destroyed)response.end('{}')},2000).unref()}})})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const address=server.address();if(!address||typeof address==='string')throw new Error('Owned receiver missing');base=`http://127.0.0.1:${address.port}`
  vi.stubEnv('RESEND_BASE_URL',base);vi.stubEnv('RESEND_API_KEY','re_owned_controlled_receiver_only')
})
afterAll(async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));vi.unstubAllEnvs()})
it('aborts the actual active provider request after receipt and treats acceptance as uncertain',async()=>{
  const {submitDeadlineIntent}=await import('../email-adapter');const {sealDeadlineDeliveryIntent}=await import('../delivery-intent')
  const first=new Date();const intent=sealDeadlineDeliveryIntent({purpose:'deadline_reminder_email_v1',version:1,reminderId:randomUUID(),organizationId:randomUUID(),sourceTable:'claim_deadlines',sourceDeadlineId:randomUUID(),caseId:randomUUID(),dueAt:first.toISOString(),recipientUserId:'controlled-user',recipientRole:'grievor',recipientEmailHash:'a'.repeat(64),authorityCapabilityHash:'b'.repeat(64),createdAt:first.toISOString(),expiresAt:new Date(first.getTime()+23*3600000).toISOString(),provider:'resend',mail:{from:'sender@example.test',to:'controlled@example.test',subject:'Controlled reminder',html:'<p>Controlled reminder</p>',text:'Controlled reminder'}},'controlled-signing-key-at-least-thirty-two-bytes')
  const result=await submitDeadlineIntent(intent,{timeoutMs:250});expect(result.kind).toBe('uncertain');expect(accepted).toBe(1)
  await vi.waitFor(()=>expect(closed).toBe(1));expect(accepted).toBe(1)
},10000)
it('keeps ordinary callers working without an AbortSignal',async()=>{
  mode='respond';const {sendResendEmail}=await import('@/lib/email-service');const result=await sendResendEmail({from:'sender@example.test',to:'controlled@example.test',subject:'Controlled reminder',text:'Controlled reminder'},{disableRetry:true});expect(result.success).toBe(true);expect(accepted).toBe(2)
})
