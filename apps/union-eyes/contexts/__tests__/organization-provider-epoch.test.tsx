// @vitest-environment jsdom
/** Controlled provider and fetch transport; real context state/lifecycles. No server authority qualification. */
import React,{useState} from 'react'
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
const m=vi.hoisted(()=>({auth:{userId:'provider-before',isSignedIn:true,isLoaded:true},fetch:vi.fn()}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>m.auth}))
import {OrganizationProvider,useOrganization} from '../organization-context'
import {CANONICAL_ORGANIZATION_AUTHORITY} from '../../lib/auth/organization-authority'
globalThis.React=React
const org={id:'owned-org',name:'Owned synthetic organization',slug:'owned-synthetic',type:'local',parentId:null,createdAt:null,updatedAt:null}
const answer=(userId:string)=>({ok:true,status:200,json:async()=>({organizations:[org],memberships:[{id:'membership-'+userId,organizationId:org.id,userId,role:'member',isPrimary:true,joinedAt:null}],activeOrganizationId:org.id,organizationAuthority:CANONICAL_ORGANIZATION_AUTHORITY})})
const pending=<T,>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(done=>{resolve=done});return{promise,resolve}}
function Probe(){const c=useOrganization(),[draft,setDraft]=useState('');return <><output data-testid="org">{c.organizationId??'none'}</output><output data-testid="members">{JSON.stringify(c.userMemberships)}</output><input aria-label="Local case draft" value={draft} onChange={e=>setDraft(e.target.value)}/></>}
const view=()=> <OrganizationProvider><Probe/></OrganizationProvider>
beforeEach(()=>{vi.clearAllMocks();m.auth={userId:'provider-before',isSignedIn:true,isLoaded:true};globalThis.fetch=m.fetch;document.cookie='selected_organization_id=; path=/; max-age=0';m.fetch.mockImplementation(async(url:string)=>url.includes('/path')?{ok:true,json:async()=>({data:[],organizationAuthority:CANONICAL_ORGANIZATION_AUTHORITY})}:answer('canonical-before'))})
afterEach(cleanup)
async function loaded(){const rendered=render(view());await waitFor(()=>expect(screen.getByTestId('members').textContent).toContain('canonical-before'));return rendered}
it('clears organization, canonical memberships and descendant drafts synchronously on provider-only change',async()=>{
 const rendered=await loaded();fireEvent.change(screen.getByLabelText('Local case draft'),{target:{value:'Previous private case draft'}})
 const next=pending<ReturnType<typeof answer>>();m.fetch.mockImplementation((url:string)=>url.includes('/path')?Promise.resolve({ok:true,json:async()=>({data:[],organizationAuthority:CANONICAL_ORGANIZATION_AUTHORITY})}):next.promise)
 m.auth={...m.auth,userId:'provider-after'};rendered.rerender(view())
 expect(screen.getByTestId('org').textContent).toBe('none');expect(screen.getByTestId('members').textContent).toBe('[]');expect((screen.getByLabelText('Local case draft') as HTMLInputElement).value).toBe('')
 await act(async()=>next.resolve(answer('canonical-after')));await waitFor(()=>expect(screen.getByTestId('members').textContent).toContain('canonical-after'));expect(screen.getByTestId('members').textContent).not.toContain('canonical-before')
})
it('clears the entire prior selection and membership list immediately on sign-out',async()=>{
 const rendered=await loaded();m.auth={userId:'',isSignedIn:false,isLoaded:true};rendered.rerender(view());expect(screen.getByTestId('org').textContent).toBe('none');expect(screen.getByTestId('members').textContent).toBe('[]')
})
it('cannot publish an old deferred response into the next account epoch even when transport ignores abort',async()=>{
 const old=pending<ReturnType<typeof answer>>();m.fetch.mockReturnValueOnce(old.promise);const rendered=render(view())
 m.fetch.mockImplementation(async(url:string)=>url.includes('/path')?{ok:true,json:async()=>({data:[],organizationAuthority:CANONICAL_ORGANIZATION_AUTHORITY})}:answer('canonical-after'))
 m.auth={...m.auth,userId:'provider-after'};rendered.rerender(view());await waitFor(()=>expect(screen.getByTestId('members').textContent).toContain('canonical-after'))
 await act(async()=>old.resolve(answer('canonical-before')));expect(screen.getByTestId('members').textContent).toContain('canonical-after');expect(screen.getByTestId('members').textContent).not.toContain('canonical-before')
})
it('withholds the former selection and local drafts while authentication reloads',async()=>{
 const rendered=await loaded();fireEvent.change(screen.getByLabelText('Local case draft'),{target:{value:'Previous private draft'}});m.auth={...m.auth,isLoaded:false};rendered.rerender(view());expect(screen.getByTestId('members').textContent).toBe('[]');expect((screen.getByLabelText('Local case draft') as HTMLInputElement).value).toBe('')
})
it('a failed next-account fetch never resurrects the old canonical membership',async()=>{
 const rendered=await loaded();m.fetch.mockResolvedValue({ok:false,status:403,text:async()=>''});m.auth={...m.auth,userId:'provider-after'};rendered.rerender(view());await act(async()=>{});expect(screen.getByTestId('members').textContent).toBe('[]');expect(screen.getByTestId('org').textContent).toBe('none')
})
