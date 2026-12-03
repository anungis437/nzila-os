// @vitest-environment jsdom
/** Real rule console and procedure transport, controlled hooks/HTTP only. */
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import {NextIntlClientProvider} from 'next-intl'
import en from '@/messages/en-CA.json'
import {ORG,ID,source,rule,calendar,envelope} from './admin-fixtures'
import {RuleAdministrationConsole} from '../rule-administration-console'
import {procedureRequest} from '@/lib/procedural-rules/client/model'
import {z} from 'zod'
const auth=vi.hoisted(()=>({subject:'provider-A' as string|null,actor:'canonical-A',duplicate:false}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:auth.subject})}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=> '11111111-1111-4111-8111-111111111111',useOrganization:()=>({userMemberships:Array.from({length:auth.duplicate?2:1},()=>({organizationId:'11111111-1111-4111-8111-111111111111',userId:auth.actor}))})}))
const request=vi.fn()
beforeEach(()=>{auth.subject='provider-A';auth.actor='canonical-A';auth.duplicate=false;request.mockReset();vi.stubGlobal('fetch',request)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
const element=()=> <NextIntlClientProvider locale="en-CA" messages={en}><RuleAdministrationConsole organizationId={ORG} userId="canonical-A" canDraft canAdopt/></NextIntlClientProvider>
const initial=(url:string)=>url.startsWith('/api/cbas?')?Response.json({cbas:[],total:0}):url.endsWith('/sources')?envelope([source]):url.endsWith('/rule-sets')?envelope([rule()]):envelope([calendar])
it('aborts an old actor write and refuses its follow-on readback after provider change',async()=>{
 let resolveWrite!:(response:Response)=>void,writeSignal:AbortSignal|undefined
 request.mockImplementation(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'){writeSignal=init.signal as AbortSignal;return new Promise<Response>(resolve=>{resolveWrite=resolve})}
  return initial(url)
 })
 const view=render(element());const article=(await screen.findByRole('heading',{name:/sample-a\/standard/})).closest('article')!
 fireEvent.change(within(article).getByRole('combobox',{name:'Lifecycle action'}),{target:{value:'reviewed'}})
 fireEvent.change(within(article).getByLabelText('Reason for this decision'),{target:{value:'Controlled source review'}})
 fireEvent.submit(within(article).getByRole('button',{name:'Record decision'}).closest('form')!)
 await waitFor(()=>expect(resolveWrite).toBeTypeOf('function'))
 request.mockImplementation(()=>new Promise(()=>{}));auth.subject='provider-B';view.rerender(element())
 expect(writeSignal?.aborted).toBe(true)
 await act(async()=>{await Promise.resolve()})
 const count=request.mock.calls.length
 await act(async()=>{resolveWrite(envelope({id:ID,from:'draft',to:'reviewed'}));await Promise.resolve()})
 expect(request).toHaveBeenCalledTimes(count)
 expect(screen.queryByRole('heading',{name:/sample-a\/standard/})).not.toBeInTheDocument()
})
it.each(['changed canonical actor','missing provider','ambiguous membership'])('refuses old server actor flags under %s',async(change)=>{
 request.mockImplementation(async(url:string)=>initial(url));const view=render(element());await screen.findByRole('heading',{name:/sample-a\/standard/})
 await waitFor(()=>expect(request.mock.calls.some(([url])=>String(url).startsWith('/api/cbas?'))).toBe(true))
 const count=request.mock.calls.length
 if(change==='changed canonical actor')auth.actor='canonical-B'
 if(change==='missing provider')auth.subject=null
 if(change==='ambiguous membership')auth.duplicate=true
 view.rerender(element())
 expect(screen.queryByRole('heading',{name:/sample-a\/standard/})).not.toBeInTheDocument()
 expect(screen.queryByRole('button',{name:'Record decision'})).not.toBeInTheDocument()
 expect(request).toHaveBeenCalledTimes(count)
})
it('refuses a stale response body even when controlled HTTP ignored cancellation',async()=>{
 const controller=new AbortController();let settle!:(value:unknown)=>void
 request.mockResolvedValue({ok:true,json:()=>new Promise(resolve=>{settle=resolve})})
 const pending=procedureRequest('/api/synthetic-scope-read',z.object({id:z.string()}),controller.signal)
 await waitFor(()=>expect(settle).toBeTypeOf('function'));controller.abort();settle({success:true,data:{data:{id:'stale-sensitive-value'}}})
 await expect(pending).rejects.toMatchObject({name:'AbortError'})
})
it('refuses already-aborted procedure work before transport begins',async()=>{
 const controller=new AbortController();controller.abort()
 await expect(procedureRequest('/api/synthetic-scope-read',z.unknown(),controller.signal)).rejects.toMatchObject({name:'AbortError'})
 expect(request).not.toHaveBeenCalled()
})
