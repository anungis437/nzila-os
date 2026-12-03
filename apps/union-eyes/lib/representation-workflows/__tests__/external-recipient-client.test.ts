/** Controlled HTTP transport/recovery only; no real server authority claim. */
import {randomUUID} from 'node:crypto'
import {expect,it,vi} from 'vitest'
import {submitRecipientCode,submitRecipientLink,readRecipientCode,readRecipientContext,type PendingRecipientCode,type PendingRecipientLink} from '../external-recipient-client'
const response=(data:unknown)=>new Response(JSON.stringify({success:true,data}),{headers:{'content-type':'application/json'}})
const codeFixture=()=>{
 const intent:PendingRecipientCode={organizationId:randomUUID(),actorUserId:'canonical:recipient',operationId:randomUUID(),kind:'create',attempted:false,accepted:false}
 const view={codeId:intent.operationId,organizationId:intent.organizationId,recipientUserId:intent.actorUserId,phase:'available',
  createdAt:'2026-11-30T12:00:00.000Z',expiresAt:'2026-11-30T12:15:00.000Z',token:'uep1.'+intent.operationId+'.'+'a'.repeat(43)}
 return{intent,view}
}
const linkFixture=()=>{
 const code=codeFixture(),operationId=randomUUID(),receiptId=randomUUID()
 const intent:PendingRecipientLink={organizationId:randomUUID(),caseId:randomUUID(),attempted:false,accepted:false,
  command:{operationId,token:code.view.token,source:'Actual controlled source reference',effectiveAt:'2026-11-30T12:00:00Z',expiresAt:'2026-12-01T12:00:00Z'}}
 const view={receiptId,representationAuthorityId:receiptId,operationId,codeId:code.intent.operationId,organizationId:intent.organizationId,caseId:intent.caseId,
  recipient:{userId:code.intent.actorUserId,organizationId:code.intent.organizationId},representedMemberUserId:'canonical:represented',source:intent.command.source,
  effectiveAt:intent.command.effectiveAt,expiresAt:intent.command.expiresAt,status:'pending',accessGrantedByThisIntent:false}
 return{intent,view}
}
it('recovers a lost code acknowledgement by own identity-bound GET without minting another operation',async()=>{
 const f=codeFixture(),fetcher=vi.fn().mockRejectedValueOnce(Error('lost acknowledgement')).mockResolvedValueOnce(response(f.view))
 const result=await submitRecipientCode(f.intent,undefined,fetcher)
 expect(result).toMatchObject({verified:true,view:f.view});expect(fetcher).toHaveBeenCalledTimes(2)
 expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({operationId:f.intent.operationId})
 expect(fetcher.mock.calls[1][0]).not.toContain(f.view.token);expect(fetcher.mock.calls[1][1].cache).toBe('no-store')
})
it('retains an accepted code after failed readback and retries only GET on the same code ID',async()=>{
 const f=codeFixture(),fetcher=vi.fn().mockResolvedValueOnce(response({accepted:true,codeId:f.intent.operationId,createdAt:f.view.createdAt,expiresAt:f.view.expiresAt,replay:false}))
  .mockRejectedValueOnce(Error('readback unavailable')).mockResolvedValueOnce(response(f.view))
 const first=await submitRecipientCode(f.intent,undefined,fetcher);expect(first.verified).toBe(false);expect(first.pending.accepted).toBe(true)
 const retry=await submitRecipientCode(first.pending,undefined,fetcher);expect(retry.verified).toBe(true)
 expect(fetcher.mock.calls.map(c=>c[1].method??'GET')).toEqual(['POST','GET','GET'])
})
it('refuses switched canonical identity/org and malformed or premature code view without returning another user secret',async()=>{
 const f=codeFixture()
 for(const bad of[{...f.view,recipientUserId:'different:canonical'},{...f.view,organizationId:randomUUID()},{...f.view,codeId:randomUUID()},
  {...f.view,phase:'revoked'},{...f.view,expiresAt:'2026-12-01T12:00:00Z'}])
  await expect(readRecipientCode(f.intent,undefined,vi.fn().mockResolvedValue(response(bad)))).rejects.toThrow()
})
it('recovers one source intent through exact receipt readback after lost or invalid acknowledgements',async()=>{
 const f=linkFixture(),fetcher=vi.fn().mockResolvedValueOnce(new Response('invalid success')).mockResolvedValueOnce(response(f.view))
 const result=await submitRecipientLink(f.intent,undefined,fetcher);expect(result).toMatchObject({verified:true,view:f.view})
 expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual(f.intent.command)
 expect(fetcher.mock.calls[1][0]).toContain(f.intent.command.operationId);expect(fetcher.mock.calls[1][0]).not.toContain(f.intent.command.token)
})
it('keeps an accepted source receipt pending until independent readback matches exact code/case/org/operation/term and receipt ID',async()=>{
 const f=linkFixture(),fetcher=vi.fn().mockResolvedValueOnce(response({accepted:true,receiptId:f.view.receiptId,operationId:f.intent.command.operationId,replay:false}))
  .mockResolvedValueOnce(response({...f.view,codeId:randomUUID()})).mockResolvedValueOnce(response({...f.view,receiptId:randomUUID(),representationAuthorityId:randomUUID()})).mockResolvedValueOnce(response(f.view))
 const first=await submitRecipientLink(f.intent,undefined,fetcher);expect(first.verified).toBe(false)
 const second=await submitRecipientLink(first.pending,undefined,fetcher);expect(second.verified).toBe(false)
 const third=await submitRecipientLink(second.pending,undefined,fetcher);expect(third.verified).toBe(true)
 expect(fetcher.mock.calls.map(c=>c[1].method??'GET')).toEqual(['POST','GET','GET','GET'])
})
it('does not turn permission refusal, throttling, abort or invalid context into an empty successful workspace',async()=>{
 const f=linkFixture()
 await expect(readRecipientContext(f.intent.organizationId,f.intent.caseId,undefined,vi.fn().mockResolvedValue(new Response('{}',{status:403})))).rejects.toMatchObject({status:403})
 await expect(readRecipientContext(f.intent.organizationId,f.intent.caseId,undefined,vi.fn().mockResolvedValue(new Response(JSON.stringify({success:false,
  data:{canNameRecipient:true,organizationId:f.intent.organizationId,caseId:f.intent.caseId}}))))).rejects.toMatchObject({code:'invalid'})
 const throttled=vi.fn().mockResolvedValue(new Response('{}',{status:429})),result=await submitRecipientLink(f.intent,undefined,throttled)
 expect(result.verified).toBe(false);expect(result.pending.command).toEqual(f.intent.command);expect(throttled).toHaveBeenCalledTimes(1)
 const task=new AbortController();task.abort();const aborted=await submitRecipientLink(f.intent,task.signal,vi.fn().mockRejectedValue(Error('aborted')))
 expect(aborted.verified).toBe(false);expect(aborted.pending.command).toEqual(f.intent.command)
})
