// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import type {ReactNode} from 'react'
import type {IncidentFormData} from '../IncidentReportForm'
const state=vi.hoisted(()=>({locale:'en-CA',organization:'org-a',pending:null as Promise<unknown>|null,form:null as IncidentFormData|null,push:vi.fn(),success:vi.fn()}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=>state.organization}))
vi.mock('next-intl',()=>({useLocale:()=> state.locale,useTranslations:()=> (key:string)=>key}))
vi.mock('next/navigation',()=>({useRouter:()=>({push:state.push})}))
vi.mock('framer-motion',()=>({motion:{div:({children}:{children:ReactNode})=><div>{children}</div>}}))
vi.mock('sonner',()=>({toast:{success:state.success}}))
vi.mock('@/lib/logger',()=>({logger:{error:vi.fn()}}))
vi.mock('@/components/health-safety/IncidentReportForm',()=>({IncidentReportForm:({onSubmit,onCancel,locale}:{locale?:string;onSubmit:(form:IncidentFormData)=>Promise<unknown>;onCancel:()=>void})=><><button data-locale={locale} onClick={()=>{state.pending=onSubmit(state.form!)}}>Send actual form payload</button><button onClick={onCancel}>Cancel actual form</button></>}))
vi.mock('@/components/health-safety/IncidentCaseContext',async()=>({...await vi.importActual<typeof import('../IncidentCaseContext')>('../IncidentCaseContext'),IncidentCaseContext:({onChange}:{onChange:(value:unknown)=>void})=><button onClick={()=>onChange({kind:'claim',id:'11111111-1111-4111-8111-111111111111'})}>Choose permitted case</button>}))
import Page from '@/app/[locale]/dashboard/health-safety/incidents/new/page'
const request=vi.fn()
const receipt=()=>({ok:true,json:async()=>({success:true,data:{scope:'submission_receipt',receipt:{submitted:true,incidentNumber:'INC-2026-0100',caseBound:false,followup:{id:'followup-receipt',authorityState:'authority_pending',ownerAssigned:false,acknowledged:false}}}})})
beforeEach(()=>{
 state.locale='en-CA';state.organization='org-a';state.pending=null;state.push.mockReset();state.success.mockReset();request.mockReset();vi.stubGlobal('fetch',request)
 state.form={incidentDate:new Date('2026-11-01T10:00:00Z'),incidentTime:'10:00',location:'Private location',incidentType:'injury',severity:'minor',description:'Private incident narrative for an actual form submission',immediateCause:'',injuriesOccurred:false,witnessesPresent:false,isAnonymous:false}
})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('incident submission receipt',()=>{
 it('shows only a real scoped intake receipt and explains that intake confers no read right',async()=>{
  request.mockResolvedValue(receipt());render(<Page/>);fireEvent.click(screen.getByText('Send actual form payload'));await act(async()=>{await state.pending})
  expect(screen.getByRole('status')).toHaveTextContent('Report recorded: INC-2026-0100');expect(screen.getByRole('status')).toHaveTextContent('does not grant access');expect(state.push).not.toHaveBeenCalled();expect(state.success).toHaveBeenCalledTimes(1)
  expect(request.mock.calls[0][1].headers['x-ue-expected-organization']).toBe('org-a');expect(JSON.parse(request.mock.calls[0][1].body)).not.toHaveProperty('organizationId')
 })
 it('sends only a currently selected typed case link and refuses unscoped200 success',async()=>{
  request.mockResolvedValue({ok:true,json:async()=>({success:true,data:{id:'fabricated-success'}})});render(<Page/>);fireEvent.click(screen.getByText('Choose permitted case'));fireEvent.click(screen.getByText('Send actual form payload'))
  await act(async()=>{await expect(state.pending).rejects.toThrow('outcome is uncertain')});expect(state.success).not.toHaveBeenCalled();expect(screen.queryByRole('status')).toBeNull();expect(JSON.parse(request.mock.calls[0][1].body).caseBinding).toEqual({kind:'claim',id:'11111111-1111-4111-8111-111111111111'})
 })
 it('reports transport failure as an uncertain outcome without a false success receipt',async()=>{
  request.mockRejectedValue(new TypeError('controlled lost response'));render(<Page/>);fireEvent.click(screen.getByText('Send actual form payload'));await act(async()=>{await expect(state.pending).rejects.toThrow('submission outcome is uncertain')});expect(state.success).not.toHaveBeenCalled();expect(screen.queryByRole('status')).toBeNull()
 })
 it('ignores an old organization response and drops its case selection after an organization switch',async()=>{
  let resolveOld!:(value:unknown)=>void;request.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValue(receipt());const view=render(<Page/>);fireEvent.click(screen.getByText('Choose permitted case'));fireEvent.click(screen.getByText('Send actual form payload'));const old=state.pending
  state.organization='org-b';view.rerender(<Page/>);await act(async()=>{resolveOld(receipt());await old});expect(screen.queryByRole('status')).toBeNull();expect(state.success).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Send actual form payload'));await act(async()=>{await state.pending});expect(JSON.parse(request.mock.calls[1][1].body)).not.toHaveProperty('caseBinding');expect(request.mock.calls[1][1].headers['x-ue-expected-organization']).toBe('org-b')
 })
})

it('passes French to the form and keeps a malformed successful response explicitly uncertain',async()=>{
 state.locale='fr-CA';request.mockResolvedValue({ok:true,json:async()=>({unexpected:true})});render(<Page/>);
 const form=screen.getByText('Send actual form payload');expect(form).toHaveAttribute('data-locale','fr-CA');fireEvent.click(form);
 await act(async()=>{await expect(state.pending).rejects.toThrow('Aucun reçu de soumission vérifiable')});
 expect(state.success).not.toHaveBeenCalled();expect(screen.queryByRole('status')).toBeNull();
})
it('shows a lost response in French and never records success',async()=>{
 state.locale='fr-CA';request.mockRejectedValue(new TypeError('controlled lost response'));render(<Page/>);fireEvent.click(screen.getByText('Send actual form payload'));
 await act(async()=>{await expect(state.pending).rejects.toThrow('Le résultat de la soumission est incertain')});expect(state.success).not.toHaveBeenCalled();
})

it.each([['en-CA','The submission outcome is uncertain'],['fr-CA','Le résultat de la soumission est incertain']])('keeps a %s server failure uncertain and retains the form',async(locale,expected)=>{
 state.locale=locale;request.mockResolvedValue({ok:false,status:503,json:async()=>({message:'Internal service failure'})});render(<Page/>);fireEvent.click(screen.getByText('Send actual form payload'));
 await act(async()=>{await expect(state.pending).rejects.toThrow(expected)});
 expect(screen.getByText('Send actual form payload')).toBeVisible();expect(state.success).not.toHaveBeenCalled();expect(screen.queryByRole('status')).toBeNull();
})


it.each(['en-CA','fr-CA'])('keeps every %s intake exit on the accessible localized dashboard', async locale => {
 state.locale=locale;request.mockResolvedValue(receipt());render(<Page/>);
 expect(screen.getByRole('link',{name:'backToDashboard'})).toHaveAttribute('href',`/${locale}/dashboard`);
 expect(screen.queryByRole('button',{name:'backToDashboard'})).toBeNull();
 fireEvent.click(screen.getByText('Cancel actual form'));expect(state.push).toHaveBeenLastCalledWith(`/${locale}/dashboard`);
 state.push.mockClear();fireEvent.click(screen.getByText('Send actual form payload'));await act(async()=>{await state.pending});
 fireEvent.click(screen.getByRole('button',{name:'backToDashboard'}));expect(state.push).toHaveBeenLastCalledWith(`/${locale}/dashboard`);
 expect(screen.queryByRole('link',{name:'backToIncidents'})).toBeNull();
});
