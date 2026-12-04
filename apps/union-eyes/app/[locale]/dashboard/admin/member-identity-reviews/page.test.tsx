// @vitest-environment jsdom
/** Server-page caller seam only; actual member-admin authority has independent native proof. */
import {beforeEach,expect,it,vi} from 'vitest'
const m=vi.hoisted(()=>({inside:false,user:vi.fn(),scope:vi.fn(),admin:vi.fn(),redirect:vi.fn()}))
vi.mock('@/lib/auth/canonical-context',()=>({withCanonicalApiContext:async(fn:()=>Promise<unknown>)=>{m.inside=true;try{return await fn()}finally{m.inside=false}}}))
vi.mock('@/lib/api-auth-guard',()=>({requireUser:m.user}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:async(scope:unknown,fn:(tx:unknown)=>Promise<unknown>)=>{m.scope(scope);return fn({kind:'actual-page-tx-port'})}}))
vi.mock('@/lib/membership/lifecycle/service',()=>({organizationMemberAdminIn:m.admin}))
vi.mock('@/components/authority/case-person-review-console',()=>({MemberCaseIdentityReviewQueue:()=>null}))
vi.mock('next/navigation',()=>({redirect:m.redirect}))
import Page from './page'
import {MemberCaseIdentityReviewQueue} from '@/components/authority/case-person-review-console'
import {MemberLifecycleError} from '@/lib/membership/lifecycle/errors'
beforeEach(()=>{vi.clearAllMocks();m.inside=false;m.user.mockImplementation(async()=>{expect(m.inside).toBe(true);return{userId:'canonical-admin',organizationId:'canonical-org'}});m.admin.mockResolvedValue({});m.redirect.mockImplementation(()=>{throw Error('REDIRECT')})})
it('binds canonical actor and exact tenant before independently authorizing the private queue',async()=>{
 const result=await Page()
 expect(result.type).toBe(MemberCaseIdentityReviewQueue)
 expect(result.props).toEqual({organizationId:'canonical-org',actorUserId:'canonical-admin'})
 expect(m.scope).toHaveBeenCalledWith({organizationId:'canonical-org'})
 expect(m.admin).toHaveBeenCalledWith({kind:'actual-page-tx-port'},{organizationId:'canonical-org',actorUserId:'canonical-admin'})
})
it('does not expose the queue after an actual member-admin purpose refusal',async()=>{
 m.admin.mockRejectedValue(new MemberLifecycleError(403,'No member administration'))
 await expect(Page()).rejects.toThrow('REDIRECT');expect(m.redirect).toHaveBeenCalledWith('/dashboard')
})
it('requires a selected organization without inventing a target membership',async()=>{
 m.user.mockResolvedValue({userId:'canonical-admin',organizationId:null})
 await expect(Page()).rejects.toThrow('REDIRECT');expect(m.admin).not.toHaveBeenCalled()
})
it('keeps database/guard failures visible instead of turning them into a permission or empty-success result',async()=>{
 m.admin.mockRejectedValue(new Error('Controlled infrastructure refusal'))
 await expect(Page()).rejects.toThrow('Controlled infrastructure refusal');expect(m.redirect).not.toHaveBeenCalled()
})
