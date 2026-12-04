/** Controlled server identity transport. Proves canonical context precedes the
 * real page's guard/caller wiring; no Entra, native session or served claim. */
import {it,expect,vi} from 'vitest'
const state=vi.hoisted(()=>({bound:false,user:{userId:'canonical:recipient',organizationId:'11111111-1111-4111-8111-111111111111' as string|null}}))
vi.mock('@/lib/auth/canonical-context',()=>({withCanonicalApiContext:async(callback:()=>unknown)=>{state.bound=true;try{return await callback()}finally{state.bound=false}}}))
vi.mock('@/lib/api-auth-guard',()=>({requireUser:async()=>{if(!state.bound)throw Error('raw provider subject not bound');return state.user}}))
vi.mock('next/navigation',()=>({redirect:(path:string)=>{throw Error('REDIRECT '+path)}}))
vi.mock('@/components/procedure/external-recipient-console',()=>({RecipientSharingCodeConsole:()=>null}))
vi.mock('@/components/procedure/external-packet-console',()=>({ExternalPacketInbox:()=>null}))
import {RecipientSharingCodeConsole} from '@/components/procedure/external-recipient-console'
import {ExternalPacketInbox} from '@/components/procedure/external-packet-console'
import Page from './page'
it('passes only the actual canonical principal and selected organization after binding',async()=>{
 const element=await Page()
 expect(element.type).toBe('div')
 const children=element.props.children
 expect(children).toHaveLength(2)
 expect(children.map((child:{type:unknown})=>child.type)).toEqual([RecipientSharingCodeConsole,ExternalPacketInbox])
 for(const child of children)expect(child.props).toEqual({organizationId:state.user.organizationId,actorUserId:'canonical:recipient'})
 expect(state.bound).toBe(false)
})
it('does not manufacture an organization for a user without current selected context',async()=>{
 const prior=state.user.organizationId;state.user.organizationId=null
 try{await expect(Page()).rejects.toThrow('REDIRECT /dashboard')}finally{state.user.organizationId=prior}
 expect(state.bound).toBe(false)
})
