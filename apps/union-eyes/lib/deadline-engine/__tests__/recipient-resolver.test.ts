import {beforeEach,describe,expect,it,vi} from 'vitest'
import {PgDialect} from 'drizzle-orm/pg-core'
const h=vi.hoisted(()=>({execute:vi.fn(),directory:vi.fn(),auth:vi.fn(),lookup:vi.fn(),machine:vi.fn(),memberships:vi.fn()}))
vi.mock('@/lib/authority/store/active-membership-source',()=>({activeMembershipSource:h.memberships}))
vi.mock('../recipient-authority',()=>({discoverDeadlineReminderRecipients:h.machine}))
vi.mock('@/db',()=>({db:{execute:h.execute,select:()=>({from:()=>({where:()=>({limit:h.directory})})})}}))
vi.mock('@nzila/platform-auth/auth-execution',()=>({withAuthContext:h.lookup,authDb:{select:()=>({from:()=>({where:()=>({limit:h.auth})})})}}))
vi.mock('@nzila/db/schema',()=>({authUsers:{userId:{},email:{},locale:{},isActive:{},lifecycleState:{},accountLockedUntil:{}}}))
import {systemContextStorage} from '@/db/system-context-storage'
import {resolveGrievanceDeadlineRecipients} from '../recipient-resolver'
const org='11111111-1111-4111-8111-111111111111',parent='22222222-2222-4222-8222-222222222222',deadline='33333333-3333-4333-8333-333333333333'
const input={sourceTable:'claim_deadlines' as const,sourceDeadlineId:deadline,grievanceId:parent,organizationId:org,correlationId:'fixture'}
const dialect=new PgDialect()
const formalIdentity={consistent:true,principalUserId:'member',knownCanonicalUserId:'member',basis:'explicit_canonical',currentCanonicalStanding:true,reason:null,identityLineageSha256:null}
function formalSource(identity:unknown=formalIdentity){
 h.execute.mockReset().mockResolvedValueOnce([{claim_id:parent,organization_id:org,member_id:'UNTRUSTED-DIRECT-PROJECTION'}]).mockResolvedValueOnce([{identity}]).mockResolvedValueOnce([{principal_user_id:'handler'}])
}
beforeEach(()=>{vi.resetAllMocks();h.memberships.mockResolvedValue(['member','handler','first','second'].map(userId=>({userId,organizationId:org,status:'active',capacities:['member','steward']})));h.execute.mockResolvedValueOnce([{claim_id:parent,organization_id:org,member_id:'member'}]).mockResolvedValueOnce([{principal_user_id:'handler'}]);h.directory.mockResolvedValue([{email:'contact@example.test'}]);h.lookup.mockImplementation(async(_context,fn)=>fn());h.auth.mockResolvedValueOnce([{userId:'member',email:'member@example.test',locale:'fr-CA'}]).mockResolvedValueOnce([{userId:'handler',email:'handler@example.test',locale:'en-CA'}])})
describe('trusted case source recipient snapshot',()=>{
  it('resolves represented member and one actual live owner, normalizing locale and binding tenant/public parent/deadline',async()=>{
    expect(await resolveGrievanceDeadlineRecipients(input)).toMatchObject({organizationId:org,recipients:[{userId:'member',role:'grievor',email:'member@example.test',locale:'fr'},{userId:'handler',role:'assigned_officer',locale:'en'}]})
    const query=dialect.sqlToQuery(h.execute.mock.calls[0][0]);expect(query.params).toEqual(expect.arrayContaining([org,parent,deadline]));expect(query.sql).toContain('claim_id');expect(query.sql).toContain('confirmation_status')
    const owner=dialect.sqlToQuery(h.execute.mock.calls[1][0]).sql;expect(owner).toContain('ue_authority_resource_relationships');expect(owner).toContain('ue_authority_recusals');expect(owner).not.toContain('assigned_to');expect(owner).toContain('isfinite(expires_at)');expect(owner).toContain('revoked_at IS NULL')
  })
  it('routes genuine SYSTEM context exclusively through the bounded source projection, with no raw owner/contact reads',async()=>{
    const answer={organizationId:org,recipients:[],skipped:[]};h.machine.mockResolvedValue(answer)
    await expect(systemContextStorage.run({} as never,()=>resolveGrievanceDeadlineRecipients(input))).resolves.toEqual(answer)
    expect(h.machine).toHaveBeenCalledWith(expect.anything(),{organizationId:org,sourceTable:'claim_deadlines',sourceDeadlineId:deadline})
    expect(h.execute).not.toHaveBeenCalled();expect(h.lookup).not.toHaveBeenCalled();expect(h.directory).not.toHaveBeenCalled()
  })
  it('refuses tenantless machine discovery before querying any source',async()=>{
    await expect(systemContextStorage.run({} as never,()=>resolveGrievanceDeadlineRecipients({...input,organizationId:undefined}))).rejects.toThrow('explicit source tenant')
    expect(h.machine).not.toHaveBeenCalled();expect(h.execute).not.toHaveBeenCalled()
  })
  it('requires explicit primary tenant and parent before reading any store',async()=>{
    await expect(resolveGrievanceDeadlineRecipients({...input,organizationId:undefined})).rejects.toThrow('real parent');expect(h.execute).not.toHaveBeenCalled()
    await expect(resolveGrievanceDeadlineRecipients({...input,grievanceId:null})).rejects.toThrow('real parent')
  })
  it('refuses a wrong source/tenant/deadline relationship without reading contacts',async()=>{
    h.execute.mockReset().mockResolvedValue([]);await expect(resolveGrievanceDeadlineRecipients(input)).rejects.toThrow('does not belong');expect(h.lookup).not.toHaveBeenCalled()
  })
  it('formal sources use recorded represented identity and never a free-text email or union-rep projection',async()=>{
    formalSource()
    const answer=await resolveGrievanceDeadlineRecipients({...input,sourceTable:'grievance_deadlines'})
    expect(answer.recipients.map(row=>row.userId)).toEqual(['member','handler'])
    const identityQuery=dialect.sqlToQuery(h.execute.mock.calls[1][0]);expect(identityQuery.sql).toContain('public.ue_case_represented_identity_v1');expect(identityQuery.params).toEqual([org,parent])
    expect(h.memberships).toHaveBeenCalledWith(expect.anything(),org,['member','handler'])
    const query=dialect.sqlToQuery(h.execute.mock.calls[0][0]);expect(query.sql).toContain('represented_member_user_id');expect(query.sql).not.toContain('grievant_email');expect(query.sql).not.toContain('union_rep_id')
  })
  it('a formal identity denial or malformed transport never opens owner or contact reads',async()=>{
    for(const identity of [null,{...formalIdentity,principalUserId:'not-the-known-principal'}]){
      formalSource(identity);h.lookup.mockClear();h.directory.mockClear();h.memberships.mockClear()
      await expect(resolveGrievanceDeadlineRecipients({...input,sourceTable:'grievance_deadlines'})).rejects.toThrow()
      expect(h.execute).toHaveBeenCalledTimes(2);expect(h.lookup).not.toHaveBeenCalled();expect(h.directory).not.toHaveBeenCalled();expect(h.memberships).not.toHaveBeenCalled()
    }
  })
  it('an unresolved formal person never becomes a recipient from the legacy source projection',async()=>{
    formalSource({...formalIdentity,consistent:false,principalUserId:null,knownCanonicalUserId:null,basis:'unresolved',currentCanonicalStanding:false,reason:'person_identity_requires_review'})
    h.auth.mockReset().mockResolvedValue([{userId:'handler',email:'handler@example.test',locale:'en'}])
    const result=await resolveGrievanceDeadlineRecipients({...input,sourceTable:'grievance_deadlines'})
    expect(result.recipients.map(row=>row.userId)).toEqual(['handler']);expect(result.skipped).toContainEqual({role:'grievor',reason:'No current recipient identity recorded'})
    expect(h.memberships).toHaveBeenCalledWith(expect.anything(),org,['handler'])
  })
  it('does not invent handler standing when there is no unique live canonical owner',async()=>{
    h.execute.mockReset().mockResolvedValueOnce([{claim_id:parent,organization_id:org,member_id:'member'}]).mockResolvedValueOnce([{principal_user_id:'first'},{principal_user_id:'second'}]);const result=await resolveGrievanceDeadlineRecipients(input);expect(result.recipients).toHaveLength(1);expect(result.skipped).toContainEqual({role:'assigned_officer',reason:'No single live canonical case owner'});expect(h.lookup).toHaveBeenCalledTimes(1)
  })
  it('skips absent recipient identity and inactive directory contact before opening narrow auth lookup',async()=>{
    h.execute.mockReset().mockResolvedValueOnce([{claim_id:parent,organization_id:org,member_id:null}]).mockResolvedValueOnce([{principal_user_id:'handler'}]);h.directory.mockResolvedValue([]);const result=await resolveGrievanceDeadlineRecipients(input);expect(result.recipients).toEqual([]);expect(h.lookup).not.toHaveBeenCalled()
  })
  it('propagates auth gateway outage rather than accepting an unverified snapshot',async()=>{
    h.lookup.mockRejectedValueOnce(new Error('gateway unavailable'));await expect(resolveGrievanceDeadlineRecipients(input)).rejects.toThrow('gateway unavailable')
  })
  it('deduplicates shared destination without granting another recipient role',async()=>{
    h.auth.mockReset().mockResolvedValue([{userId:'member',email:'shared@example.test'}]);const result=await resolveGrievanceDeadlineRecipients(input);expect(result.recipients.map(r=>r.role)).toEqual(['grievor'])
  })
})
