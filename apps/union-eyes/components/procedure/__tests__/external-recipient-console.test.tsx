// @vitest-environment jsdom
/** Controlled browser transport and context races, not server authority or served proof. */
import {randomUUID} from 'node:crypto'
import {beforeEach,afterEach,it,expect,vi} from 'vitest'
import {render,screen,fireEvent,cleanup,waitFor,within,act} from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
const m=vi.hoisted(()=>({locale:'en',org:'',provider:'provider:a',actor:'canonical:recipient',fetch:vi.fn()}))
vi.mock('next-intl',()=>({useLocale:()=>m.locale}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:m.provider})}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=>m.org}))
import {RecipientSharingCodeConsole,ExternalRecipientLinkConsole} from '../external-recipient-console'
const ORG=randomUUID(),CASE=randomUUID(),FOREIGN=randomUUID(),CODE=randomUUID(),token='uep1.'+CODE+'.'+'a'.repeat(43)
const response=(data:unknown)=>new Response(JSON.stringify({success:true,data}),{headers:{'content-type':'application/json'}})
type CodeWire={codeId:string;organizationId:string;recipientUserId:string;phase:'available'|'revoked';createdAt:string;expiresAt:string;token:string|null}
let ownCode:CodeWire|null,sourceCommand:Record<string,string>|null,sourceReadsFail:number,contextStatus:number,listStatus:number
function codeView(id:string):CodeWire{const createdAt=new Date().toISOString();return{codeId:id,organizationId:ORG,recipientUserId:m.actor,phase:'available',createdAt,
 expiresAt:new Date(Date.parse(createdAt)+900000).toISOString(),token:'uep1.'+id+'.'+'a'.repeat(43)}}
function sourceView(){const id='11111111-1111-8111-8111-111111111111',c=sourceCommand!
 return{receiptId:id,representationAuthorityId:id,operationId:c.operationId,codeId:CODE,organizationId:ORG,caseId:CASE,
  recipient:{userId:'canonical:external',organizationId:FOREIGN},representedMemberUserId:'canonical:member',source:c.source,
  effectiveAt:new Date(c.effectiveAt).toISOString(),expiresAt:new Date(c.expiresAt).toISOString(),status:'pending',accessGrantedByThisIntent:false}}
async function transport(url:RequestInfo|URL,options:RequestInit={}){
 const value=String(url),method=options.method??'GET'
 if(value.startsWith('/api/representation/recipient-code')){
  if(method==='POST'){const body=JSON.parse(String(options.body));ownCode=codeView(body.operationId);return response({accepted:true,codeId:body.operationId,createdAt:ownCode.createdAt,expiresAt:ownCode.expiresAt,replay:false})}
  if(method==='DELETE'){if(!ownCode)throw Error('controlled code intent missing');ownCode={...ownCode,phase:'revoked',token:null};return response({codeId:ownCode.codeId,phase:'revoked',replay:false})}
  if(value.includes('?codeId='))return response(ownCode)
  return response({organizationId:ORG,recipientUserId:m.actor,codes:ownCode?[{codeId:ownCode.codeId,createdAt:ownCode.createdAt,expiresAt:ownCode.expiresAt}]:[],hasMore:false})
 }
 if(method==='POST'){sourceCommand=JSON.parse(String(options.body));return response({accepted:true,receiptId:sourceView().receiptId,operationId:sourceCommand!.operationId,replay:false})}
 if(value.includes('operationId=')){if(sourceReadsFail-->0)return new Response('{}',{status:503});return response(sourceView())}
 if(value.includes('list=1'))return listStatus!==200?new Response('{}',{status:listStatus}):response({organizationId:ORG,caseId:CASE,
  intents:sourceCommand?[{receiptId:sourceView().receiptId,operationId:sourceCommand.operationId,recordedAt:new Date().toISOString()}]:[],hasMore:false})
 return contextStatus!==200?new Response('{}',{status:contextStatus}):response({canNameRecipient:true,organizationId:ORG,caseId:CASE})
}
beforeEach(()=>{m.locale='en';m.org=ORG;m.provider='provider:a';m.actor='canonical:recipient';ownCode=null;sourceCommand=null;sourceReadsFail=0;contextStatus=200;listStatus=200;m.fetch.mockReset();m.fetch.mockImplementation(transport);vi.stubGlobal('fetch',m.fetch)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
function fillSource(){
 fireEvent.change(screen.getByLabelText('Recipient sharing code'),{target:{value:token}})
 fireEvent.change(screen.getByLabelText('Actual representation source reference'),{target:{value:'Actual signed source reference — fixture only'}})
 for(const [name,date] of[['Recorded effective instant','2026-11-30'],['Recorded expiry instant','2026-12-01']]){
  const group=within(screen.getByRole('group',{name}));fireEvent.change(group.getByLabelText('Date'),{target:{value:date}})
  fireEvent.change(group.getByLabelText('Time'),{target:{value:'09:00'}});fireEvent.change(group.getByLabelText('Explicit UTC offset'),{target:{value:'-05:00'}})
 }
}
it('reads an own code before exposing it and revokes without presenting code sharing as consent or access',async()=>{
 render(<RecipientSharingCodeConsole organizationId={ORG} actorUserId={m.actor}/> )
 const create=await screen.findByRole('button',{name:'Create sharing code'});await waitFor(()=>expect(create).toBeEnabled());fireEvent.click(create)
 expect(await screen.findByLabelText('Sharing code — keep private')).toHaveValue(ownCode?.token)
 expect(screen.getByText(/It grants no case, document, representation or release access/)).toBeInTheDocument()
 fireEvent.click(screen.getByRole('button',{name:'Revoke unused code'}));await waitFor(()=>expect(screen.getByRole('status')).toHaveTextContent('Revoked'))
 expect(screen.queryByLabelText('Sharing code — keep private')).not.toBeInTheDocument()
})
it('keeps an active code operation across an EN→FR update and clears busy after its real transport readback',async()=>{
 let release!:(value:Response)=>void,signal:AbortSignal|undefined
 m.fetch.mockImplementation(async(url,options)=>{if(options?.method==='POST'){const id=JSON.parse(String(options.body)).operationId;ownCode=codeView(id);signal=options.signal;return new Promise<Response>(resolve=>{release=resolve})}return transport(url,options)})
 const page=render(<RecipientSharingCodeConsole organizationId={ORG} actorUserId={m.actor}/>);const create=await screen.findByRole('button',{name:'Create sharing code'})
 await waitFor(()=>expect(create).toBeEnabled());fireEvent.click(create);await waitFor(()=>expect(release).toBeTypeOf('function'))
 m.locale='fr';page.rerender(<RecipientSharingCodeConsole organizationId={ORG} actorUserId={m.actor}/>);expect(signal?.aborted).toBe(false)
 await act(async()=>release(response({accepted:true,codeId:ownCode!.codeId,createdAt:ownCode!.createdAt,expiresAt:ownCode!.expiresAt,replay:false})))
 expect(await screen.findByLabelText('Code de partage — confidentiel')).toHaveValue(ownCode?.token)
 await waitFor(()=>expect(screen.getByRole('button',{name:'Créer un code de partage'})).toBeEnabled())
})
it('discards a late code response after a provider switch instead of exposing the previous principal secret',async()=>{
 let release!:(value:Response)=>void,oldCode:CodeWire|null=null
 m.fetch.mockImplementation(async(url,options)=>{if(options?.method==='POST'){oldCode=codeView(JSON.parse(String(options.body)).operationId);return new Promise<Response>(resolve=>{release=resolve})}return transport(url,options)})
 const page=render(<RecipientSharingCodeConsole organizationId={ORG} actorUserId={m.actor}/>),create=await screen.findByRole('button',{name:'Create sharing code'})
 await waitFor(()=>expect(create).toBeEnabled());fireEvent.click(create);await waitFor(()=>expect(release).toBeTypeOf('function'))
 m.provider='provider:b';m.actor='canonical:different';page.rerender(<RecipientSharingCodeConsole organizationId={ORG} actorUserId="canonical:recipient"/>)
 await act(async()=>release(response({accepted:true,codeId:oldCode!.codeId,createdAt:oldCode!.createdAt,expiresAt:oldCode!.expiresAt,replay:false})))
 await waitFor(()=>expect(screen.queryByLabelText('Sharing code — keep private')).not.toBeInTheDocument())
})
it('retains an accepted source intent after failed independent readback and retries only the same receipt',async()=>{
 sourceReadsFail=1;render(<ExternalRecipientLinkConsole organizationId={ORG} grievanceId={CASE}/>)
 await screen.findByRole('button',{name:'Record pending recipient'});fillSource();fireEvent.click(screen.getByRole('button',{name:'Record pending recipient'}))
 expect(await screen.findByRole('button',{name:'Verify or retry the same recipient intent'})).toBeEnabled()
 expect(screen.getByRole('button',{name:'Record pending recipient'})).toBeDisabled()
 const saved=sourceCommand,posts=m.fetch.mock.calls.filter(c=>c[1]?.method==='POST');expect(posts).toHaveLength(1)
 fireEvent.click(screen.getByRole('button',{name:'Verify or retry the same recipient intent'}))
 expect(await screen.findByText('Recorded intent; no access granted by this action.')).toBeInTheDocument()
 expect(sourceCommand).toEqual(saved);expect(m.fetch.mock.calls.filter(c=>c[1]?.method==='POST')).toHaveLength(1)
 expect(m.fetch.mock.calls.filter(c=>(c[1]?.method??'GET')==='GET').every(c=>!String(c[0]).includes(token))).toBe(true)
})
it('keeps source submission and explicit instants across a locale update without aborting or freezing its controls',async()=>{
 let release!:(value:Response)=>void,signal:AbortSignal|undefined
 m.fetch.mockImplementation(async(url,options)=>{if(options?.method==='POST'){sourceCommand=JSON.parse(String(options.body));signal=options.signal;return new Promise<Response>(resolve=>{release=resolve})}return transport(url,options)})
 const page=render(<ExternalRecipientLinkConsole organizationId={ORG} grievanceId={CASE}/>);await screen.findByRole('button',{name:'Record pending recipient'});fillSource();fireEvent.click(screen.getByRole('button',{name:'Record pending recipient'}))
 await waitFor(()=>expect(release).toBeTypeOf('function'));m.locale='fr';page.rerender(<ExternalRecipientLinkConsole organizationId={ORG} grievanceId={CASE}/>);expect(signal?.aborted).toBe(false)
 await act(async()=>release(response({accepted:true,receiptId:sourceView().receiptId,operationId:sourceCommand!.operationId,replay:false})))
 expect(await screen.findByText('Demande consignée; aucun accès accordé par cette action.')).toBeInTheDocument()
 await waitFor(()=>expect(screen.getByRole('button',{name:'Consigner le destinataire en attente'})).toBeEnabled())
 expect(sourceCommand?.effectiveAt).toBe('2026-11-30T09:00:00-05:00')
})
it('hides an initial private permission refusal but keeps a subsequent admitted-read failure visible',async()=>{
 contextStatus=403;const page=render(<ExternalRecipientLinkConsole organizationId={ORG} grievanceId={CASE}/>)
 await waitFor(()=>expect(screen.queryByRole('region',{name:'Named external recipient'})).not.toBeInTheDocument());page.unmount()
 contextStatus=200;listStatus=503;render(<ExternalRecipientLinkConsole organizationId={ORG} grievanceId={CASE}/>)
 expect(await screen.findByRole('alert')).toHaveTextContent('Recipient records could not be verified')
 expect(screen.getByRole('region',{name:'Named external recipient'})).toBeInTheDocument();expect(screen.queryByRole('button',{name:'Record pending recipient'})).not.toBeInTheDocument()
  listStatus=200;fireEvent.click(screen.getByRole('button',{name:'Retry recipient records'}))
  expect(await screen.findByRole('button',{name:'Record pending recipient'})).toBeEnabled()
})
