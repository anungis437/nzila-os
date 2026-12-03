// @vitest-environment jsdom
/** Controlled server transport/permission ports, not provider or native authority proof. */
import {beforeEach,describe,expect,it,vi} from 'vitest'
const m=vi.hoisted(()=>({inside:false,context:vi.fn(),requireUser:vi.fn(),hasMinRole:vi.fn(),canManage:vi.fn(),memberAdmin:vi.fn(),redirect:vi.fn()}))
vi.mock('@/lib/auth/canonical-context',()=>({withCanonicalApiContext:async(fn:()=>Promise<unknown>)=>{m.context();m.inside=true;try{return await fn()}finally{m.inside=false}}}))
vi.mock('@/lib/api-auth-guard',()=>({requireUser:m.requireUser,hasMinRole:m.hasMinRole}))
vi.mock('@nzila/platform-auth/invites',()=>({canManageOrganizationInvites:m.canManage}))
vi.mock('@/lib/db/with-rls-context',()=>({withRLSContext:async(_scope:unknown,fn:(tx:unknown)=>Promise<unknown>)=>fn({kind:'controlled-tx'})}))
vi.mock('@/lib/membership/lifecycle/service',()=>({organizationMemberAdminIn:m.memberAdmin}))
vi.mock('next/navigation',()=>({redirect:m.redirect}))
vi.mock('next-intl/server',()=>({getTranslations:vi.fn()}))
vi.mock('@/components/admin/members-console',()=>({default:()=>null}))
vi.mock('@/components/admin/organization-invitations',()=>({default:()=>null}))
vi.mock('@/components/members/member-lifecycle-console',()=>({MembershipTransferConsole:()=>null}))
vi.mock('@/i18n/navigation',()=>({Link:()=>null}))
import Page from './page'
import Invites from '@/components/admin/organization-invitations'
import PlatformMembers from '@/components/admin/members-console'
import {MemberLifecycleError} from '@/lib/membership/lifecycle/errors'
const props={params:Promise.resolve({locale:'en'})}
beforeEach(()=>{vi.clearAllMocks();m.inside=false;m.requireUser.mockImplementation(async()=>{expect(m.inside).toBe(true);return{userId:'canonical-admin',organizationId:'org-a'}});m.canManage.mockResolvedValue(false);m.hasMinRole.mockResolvedValue(false);m.memberAdmin.mockResolvedValue({});m.redirect.mockImplementation(()=>{throw Error('REDIRECT')})})
describe('organization member administration entry',()=>{
 it('binds the canonical context before user/tenant decisions and exposes only the independently admitted verification entry',async()=>{
  m.canManage.mockResolvedValue(true)
  const result=await Page(props),children=result.props.children
  expect(m.context).toHaveBeenCalledOnce();expect(children[0].type).toBe(Invites)
  expect(children[2].props.href).toBe('/dashboard/admin/member-identity-reviews')
  expect(m.memberAdmin).toHaveBeenCalledWith({kind:'controlled-tx'},{organizationId:'org-a',actorUserId:'canonical-admin'})
  expect(m.canManage).toHaveBeenCalledWith('canonical-admin','org-a');expect(m.hasMinRole).not.toHaveBeenCalled()
 })
 it('preserves invitations when the separate member verification purpose is denied',async()=>{
  m.canManage.mockResolvedValue(true);m.memberAdmin.mockRejectedValue(new MemberLifecycleError(403,'No member administration'))
  const result=await Page(props);expect(result.props.children[0].type).toBe(Invites);expect(result.props.children[2]).toBe(false)
 })
 it('retains independently guarded platform support without granting invitation or identity administration',async()=>{
  m.hasMinRole.mockResolvedValue(true);expect((await Page(props)).type).toBe(PlatformMembers)
  expect(m.memberAdmin).not.toHaveBeenCalled();expect(m.hasMinRole).toHaveBeenCalledWith('support_manager')
 })
 it('refuses an actor with neither direct invitation nor platform-support authority',async()=>{
  await expect(Page(props)).rejects.toThrow('REDIRECT');expect(m.redirect).toHaveBeenCalledWith('/dashboard')
 })
})
