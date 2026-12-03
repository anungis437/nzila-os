/** Request transport and recovery error mapping only. Controlled service ports do not prove authority. */
import {randomUUID} from 'node:crypto'
import {beforeEach,expect,it,vi} from 'vitest'
import {NextRequest} from 'next/server'
import {caller,resetCaller} from './support/with-api-stub'
import {AuthorityStoreError} from '@/lib/authority/store/executor'
const m=vi.hoisted(()=>({read:vi.fn(),targets:vi.fn(),append:vi.fn(),queue:vi.fn(),transaction:vi.fn()}))
vi.mock('@/lib/api/framework',async()=>({...await import('@/lib/api/errors'),zUUID:(await import('zod')).z.string().uuid(),withApi:(await import('./support/with-api-stub')).withApiStub}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:m.transaction}))
vi.mock('@/lib/authority/store/case-person-review',()=>({readCasePersonReviewsIn:m.read,findCasePersonReviewTargetsIn:m.targets,appendCasePersonReviewIn:m.append,readMemberIdentityReviewQueueIn:m.queue}))
import {GET,POST} from '../grievances/[id]/person-identity-reviews/route'
import {GET as queue} from '../admin/member-identity-reviews/route'
const org=randomUUID(),caseId=randomUUID(),tx={marker:'same-transaction'}
const req=(body?:unknown,query='')=>new NextRequest('http://localhost/api/controlled'+query,body===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})
beforeEach(()=>{vi.clearAllMocks();resetCaller();caller.userId='actual-session-actor';caller.organizationId=org;caller.params={id:caseId};caller.role='member';m.transaction.mockImplementation(async(_s:unknown,fn:(v:typeof tx)=>unknown)=>fn(tx));for(const fn of[m.read,m.targets,m.append,m.queue])fn.mockResolvedValue({proof:'controlled-port'})})
it('binds the formal namespace to the actual actor, tenant and SAME transaction rather than claimed body identities',async()=>{
 await GET(req())
 expect(m.read).toHaveBeenCalledWith(tx,{userId:'actual-session-actor',organizationId:org},caseId)
 await GET(req(undefined,'?search=Linked%20person'))
 expect(m.targets).toHaveBeenCalledWith(tx,{userId:'actual-session-actor',organizationId:org},caseId,'Linked person')
 const body={phase:'proposed',proposalId:randomUUID(),targetDirectoryId:randomUUID(),expectedSourceFingerprint:'a'.repeat(64),expectedPersonVersion:0,evidenceRef:'Directory evidence',note:'Recorded correction'}
 await POST(req(body))
 expect(m.append).toHaveBeenCalledWith(tx,{userId:'actual-session-actor',organizationId:org},caseId,body)
 const bad=await POST(req({...body,actorUserId:'forged',organizationId:randomUUID()}))
 expect(bad.status).toBe(400);expect(m.append).toHaveBeenCalledTimes(1)
})
it('does not turn access denial, unavailable source or failed readback into empty success',async()=>{
 m.read.mockRejectedValueOnce(new AuthorityStoreError('DENIED','Actual kernel denial'))
 expect((await GET(req())).status).toBe(403)
 m.read.mockRejectedValueOnce(new Error('Actual database unavailable'))
 expect((await GET(req())).status).toBe(500)
 m.append.mockRejectedValueOnce(new AuthorityStoreError('IDEMPOTENCY_CONFLICT','Different recorded payload'))
 const body={phase:'verified',proposalId:randomUUID(),proposalReceiptId:randomUUID(),evidenceRef:'Verified profile',note:'Review'}
 expect((await POST(req(body))).status).toBe(409)
})
it('keeps membership administration separate and refuses malformed or absent context before service calls',async()=>{
 await queue(req(undefined,'?page=2'))
 expect(m.queue).toHaveBeenCalledWith(tx,{userId:'actual-session-actor',organizationId:org},2)
 expect((await queue(req(undefined,'?page=0'))).status).toBe(400)
 caller.organizationId=null
 expect((await GET(req())).status).toBe(403)
 expect((await queue(req())).status).toBe(403)
 expect(m.read).not.toHaveBeenCalled()
})
