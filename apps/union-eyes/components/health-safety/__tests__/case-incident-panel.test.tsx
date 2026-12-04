// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import type {IncidentFormData} from '../IncidentReportForm'
const state=vi.hoisted(()=>({locale:'en-CA',pending:null as Promise<unknown>|null,form:null as IncidentFormData|null}))
const authScope=vi.hoisted(()=>({org:'org-a'}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:'controlled-provider-subject'})}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=>authScope.org,useOrganization:()=>({userMemberships:[{organizationId:authScope.org,userId:'canonical-case-fixture'}]})}))
vi.mock('next-intl',()=>({useLocale:()=> state.locale}))
vi.mock('../CaseCommitteeContextPanel',()=>({CaseCommitteeContextPanel:()=>null}))
vi.mock('../IncidentReportForm',()=>({IncidentReportForm:({onSubmit,locale}:{locale?:string;onSubmit:(form:IncidentFormData)=>Promise<unknown>})=><button data-locale={locale} onClick={()=>{state.pending=onSubmit(state.form!)}}>Submit form</button>}))
import {CaseIncidentPanel} from '../CaseIncidentPanel'
const request=vi.fn(),scope='current_restricted_case_handling_authority'
const eligibility=(eligible:boolean)=>({ok:true,json:async()=>({success:true,data:{scope,eligible}})})
const receipt=(caseBound=false)=>({ok:true,json:async()=>({success:true,data:{scope:'submission_receipt',receipt:{submitted:true,incidentNumber:'INC-2026-0100',caseBound,...(!caseBound?{followup:{id:'followup-receipt',authorityState:'authority_pending',ownerAssigned:false,acknowledged:false}}:{})}}})})
const props={organizationId:'org-a',caseId:'11111111-1111-4111-8111-111111111111',caseKind:'claim' as const}
beforeEach(()=>{authScope.org='org-a';
 state.locale='en-CA';request.mockReset();state.pending=null;vi.stubGlobal('fetch',request)
 state.form={incidentDate:new Date('2026-11-01T10:00:00Z'),incidentTime:'10:00',location:'Private location',incidentType:'injury',severity:'minor',description:'Private narrative for the submitted report',immediateCause:'',injuriesOccurred:false,witnessesPresent:false,isAnonymous:false}
})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('discoverable case incident panel',()=>{
 it('keeps an own-case member intake unbound and returns only the real privacy-safe receipt',async()=>{
  request.mockResolvedValueOnce(eligibility(false)).mockResolvedValueOnce(receipt())
  render(<CaseIncidentPanel {...props}/>);await waitFor(()=>expect(request).toHaveBeenCalledTimes(1))
  fireEvent.click(screen.getByText('Write a report'));expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(screen.getByText('Submit form'));await act(async()=>{await state.pending})
  expect(JSON.parse(request.mock.calls[1][1].body)).not.toHaveProperty('caseBinding')
  expect(screen.getByRole('status')).toHaveTextContent('Report recorded: INC-2026-0100')
  expect(screen.getByRole('status')).toHaveTextContent('grants no access')
 })
 it('requires a current positive typed-case decision and explicit selection for staff binding',async()=>{
  request.mockResolvedValueOnce(eligibility(true)).mockResolvedValueOnce(receipt(true))
  render(<CaseIncidentPanel {...props}/>);fireEvent.click(screen.getByText('Write a report'))
  const link=await screen.findByRole('checkbox');expect(link).not.toBeChecked();fireEvent.click(link)
  fireEvent.click(screen.getByText('Submit form'));await act(async()=>{await state.pending})
  expect(JSON.parse(request.mock.calls[1][1].body).caseBinding).toEqual({kind:'claim',id:props.caseId})
  expect(screen.getByRole('status')).toHaveTextContent('Later access depends on your current authority')
 })
 it('fails case linking closed when eligibility is unavailable and preserves truthful501 submission failure',async()=>{
  request.mockResolvedValueOnce({ok:false}).mockResolvedValueOnce({ok:false,status:501,json:async()=>({error:{message:'Governed storage unavailable'}})})
  render(<CaseIncidentPanel {...props}/>);fireEvent.click(screen.getByText('Write a report'))
  await screen.findByText('The authority check is unavailable. Case linking is disabled.');expect(screen.queryByRole('checkbox')).toBeNull()
  fireEvent.click(screen.getByText('Submit form'));await act(async()=>{await expect(state.pending).rejects.toThrow()})
  expect(screen.queryByText(/Report recorded:/)).toBeNull()
 })
 it('refuses an unscoped200 and reports a lost response as uncertain',async()=>{
  request.mockResolvedValueOnce(eligibility(false)).mockResolvedValueOnce({ok:true,json:async()=>({success:true,data:{id:'not-a-receipt'}})}).mockRejectedValueOnce(new TypeError('lost response'))
  render(<CaseIncidentPanel {...props}/>);fireEvent.click(screen.getByText('Write a report'));await waitFor(()=>expect(request).toHaveBeenCalledTimes(1))
  for(let i=0;i<2;i++){fireEvent.click(screen.getByText('Submit form'));await act(async()=>{await expect(state.pending).rejects.toThrow('outcome is uncertain')})}
  expect(screen.queryByText(/Report recorded:/)).toBeNull()
 })
 it('drops stale case authority, form state and submission receipt when organization changes',async()=>{
  let resolveOld!:(value:unknown)=>void
  request.mockResolvedValueOnce(eligibility(true)).mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValueOnce(eligibility(false))
  const view=render(<CaseIncidentPanel {...props}/>);fireEvent.click(screen.getByText('Write a report'));fireEvent.click(await screen.findByRole('checkbox'));fireEvent.click(screen.getByText('Submit form'));const old=state.pending
  authScope.org='org-b';view.rerender(<CaseIncidentPanel {...props} organizationId="org-b"/>);await act(async()=>{resolveOld(receipt(true));await old})
  expect(screen.queryByText(/Report recorded:/)).toBeNull();expect(screen.queryByText('Submit form')).toBeNull()
  fireEvent.click(screen.getByText('Write a report'));expect(screen.queryByRole('checkbox')).toBeNull()
 })
})

it('passes French into the case form and presents unavailable storage without a false receipt',async()=>{
 state.locale='fr-CA';request.mockResolvedValueOnce(eligibility(false)).mockResolvedValueOnce({ok:false,status:501,json:async()=>({error:{message:'Governed storage unavailable'}})});
 render(<CaseIncidentPanel {...props}/>);fireEvent.click(screen.getByText('Rédiger un signalement'));await waitFor(()=>expect(request).toHaveBeenCalledTimes(1));
 const form=screen.getByText('Submit form');expect(form).toHaveAttribute('data-locale','fr-CA');fireEvent.click(form);
 await act(async()=>{await expect(state.pending).rejects.toThrow('Le stockage encadré des incidents est indisponible')});
 expect(screen.queryByRole('status')).toBeNull();expect(screen.getByText('Submit form')).toBeVisible();
})
