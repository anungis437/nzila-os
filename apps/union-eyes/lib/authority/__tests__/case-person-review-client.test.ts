/** Controlled HTTP acknowledgement/readback tests, no authority or served browser claim. */
import {randomUUID} from 'node:crypto'
import {afterEach,expect,it,vi} from 'vitest'
import {submitCasePersonCommand,readCasePersonView,readCasePersonQueue,type PendingCasePersonCommand} from '../case-person-review-client'
const org=randomUUID(),id=randomUUID(),proposal=randomUUID(),receiptId=randomUUID(),target=randomUUID()
const pending:PendingCasePersonCommand={organizationId:org,caseId:id,input:{phase:'verified',proposalId:proposal,proposalReceiptId:proposal,evidenceRef:'Profile record',note:'Verified mapping'}}
const saved={id:receiptId,actorUserId:'actual-admin',recordedAt:'2026-11-30T10:00:00.000000Z',receipt:{version:1,proposalId:proposal,phase:'verified',caseId:id,caseKind:'grievance',sourceFingerprint:'a'.repeat(64),sourceSnapshot:{caseKind:'grievance',caseId:id,organizationId:org,canonicalUserId:null,legacyPersonId:randomUUID(),sourceSystem:'controlled',externalCaseId:'source-1',createdBy:'source-actor',createdAt:'2026-11-30T09:00:00.000000Z'},targetDirectoryId:target,targetUserId:'canonical-target',expectedPersonVersion:0,effectivePersonVersion:null,parentReceiptId:proposal,request:pending.input}}
const ok=(data:unknown)=>new Response(JSON.stringify({success:true,data}),{status:200,headers:{'content-type':'application/json'}})
afterEach(()=>vi.unstubAllGlobals())
it('retains one exact intent across lost acknowledgement and verifies the SAME server receipt on retry',async()=>{
 const fetch=vi.fn().mockRejectedValueOnce(new Error('connection lost')).mockResolvedValueOnce(new Response('read unavailable',{status:503})).mockResolvedValueOnce(ok({record:saved,replay:true})).mockResolvedValueOnce(ok({record:saved}))
 vi.stubGlobal('fetch',fetch)
 const first=await submitCasePersonCommand(pending)
 expect(first).toEqual({pending,record:null,verified:false})
 const second=await submitCasePersonCommand(first.pending)
 expect(second.verified).toBe(true);expect(second.record?.id).toBe(receiptId)
 expect(fetch.mock.calls[0][1].body).toBe(fetch.mock.calls[2][1].body)
 expect(fetch.mock.calls[3][0]).toContain('/receipts/'+proposal+'?phase=verified')
})
it('keeps the accepted receipt when independent readback fails, without claiming a complete result',async()=>{
 const fetch=vi.fn().mockResolvedValueOnce(ok({record:saved,replay:false})).mockResolvedValueOnce(new Response('unavailable',{status:503}))
 vi.stubGlobal('fetch',fetch)
 const result=await submitCasePersonCommand(pending)
 expect(result.verified).toBe(false);expect(result.pending.acceptedRecordId).toBe(receiptId);expect(result.record).toBeNull()
})
it('does not verify a different proposal/body, an invalid acknowledgement or a current access refusal',async()=>{
 const fetch=vi.fn().mockResolvedValueOnce(ok({record:{...saved,receipt:{...saved.receipt,request:{...pending.input,note:'Changed'}}},replay:false})).mockResolvedValueOnce(ok({record:{...saved,receipt:{...saved.receipt,request:{...pending.input,note:'Changed'}}}}))
 vi.stubGlobal('fetch',fetch)
 expect((await submitCasePersonCommand(pending)).verified).toBe(false)
 fetch.mockResolvedValueOnce(new Response('denied',{status:403}))
 await expect(submitCasePersonCommand(pending)).rejects.toMatchObject({status:403})
})

it('recovers a lost acknowledgement by independently reading the exact committed receipt before reposting',async()=>{
 const fetch=vi.fn().mockRejectedValueOnce(new Error('lost acknowledgement')).mockResolvedValueOnce(ok({record:saved}))
 vi.stubGlobal('fetch',fetch)
 const result=await submitCasePersonCommand(pending)
 expect(result.verified).toBe(true);expect(result.pending.acceptedRecordId).toBe(receiptId)
 expect(fetch.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1)
})

it('refuses a valid-shaped foreign-tenant receipt in both acknowledgement and independent readback',async()=>{
 const foreign={...saved,receipt:{...saved.receipt,sourceSnapshot:{...saved.receipt.sourceSnapshot,organizationId:randomUUID()}}}
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(ok({record:foreign,replay:false})).mockResolvedValueOnce(ok({record:foreign})))
 const result=await submitCasePersonCommand(pending);expect(result.verified).toBe(false);expect(result.pending.acceptedRecordId).toBeUndefined()
})
it('rejects wrong-case views and cross-tenant or wrong-page verification queue transport',async()=>{
 const fetch=vi.fn().mockResolvedValueOnce(ok({caseId:randomUUID(),caseKind:'grievance',actorUserId:'actual-admin',sourceFingerprint:'a'.repeat(64),personVersion:0,canPropose:true,records:[]}))
  .mockResolvedValueOnce(ok({page:1,hasNext:false,records:[{...saved,progress:'verified',profile:null,receipt:{...saved.receipt,sourceSnapshot:{...saved.receipt.sourceSnapshot,organizationId:randomUUID()}}}]}))
  .mockResolvedValueOnce(ok({page:2,hasNext:false,records:[]}))
 vi.stubGlobal('fetch',fetch)
 await expect(readCasePersonView(org,id)).rejects.toMatchObject({status:502})
 await expect(readCasePersonQueue(org,1)).rejects.toMatchObject({status:502})
 await expect(readCasePersonQueue(org,1)).rejects.toMatchObject({status:502})
})
it('does not verify mismatched receipt phase even when its request matches the attempted action',async()=>{
 const wrong={...saved,receipt:{...saved.receipt,phase:'finalized'}}
 vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(ok({record:wrong,replay:false})).mockResolvedValueOnce(ok({record:wrong})))
 expect((await submitCasePersonCommand(pending)).verified).toBe(false)
})
