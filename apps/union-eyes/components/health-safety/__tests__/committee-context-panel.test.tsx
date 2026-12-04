// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import {act,cleanup,fireEvent,render,screen} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
const authScope=vi.hoisted(()=>({org:'org-a',locale:'en'}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:'controlled-provider-subject'})}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=>authScope.org,useOrganization:()=>({userMemberships:[{organizationId:authScope.org,userId:'canonical-case-fixture'}]})}))
vi.mock('next-intl',()=>({useLocale:()=>authScope.locale}))
import {CaseCommitteeContextPanel} from '../CaseCommitteeContextPanel'
const request=vi.fn(),props={organizationId:'org-a',caseId:'11111111-1111-4111-8111-111111111111',caseKind:'claim' as const}
const context=(extra:Record<string,unknown>={})=>({id:'context-id',organizationId:'org-a',committeeId:'committee-id',claimId:props.caseId,grievanceId:null,sourceInstrument:'Actual reviewed source reference',status:'proposed',version:1,...extra})
const response=(data:unknown)=>({ok:true,json:async()=>({success:true,data})})
const list=(data:unknown[]=[])=>response({data,committees:[{id:'committee-id',name:'Source committee',workplace:'Workplace'}],scope:'source_context_filter_only'})
beforeEach(()=>{authScope.org='org-a';authScope.locale='en';request.mockReset();vi.stubGlobal('fetch',request)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('case-scoped source review and restricted incident intersection',()=>{
 it.each(['en','fr'])('keeps the native committee label independent of available names in %s',async locale=>{
  authScope.locale=locale;request.mockResolvedValue(list());render(<CaseCommitteeContextPanel {...props}/>)
  const select=await screen.findByRole('combobox'),label=locale==='fr'?'Contexte de comité actif':'Active committee context'
  if(!(select instanceof HTMLSelectElement))throw Error('Native committee context selector required')
  expect(select.labels).toHaveLength(1);expect(select.labels?.[0]?.textContent?.trim()).toBe(label)
  expect(screen.getByLabelText(label,{exact:true})).toBe(select)
  fireEvent.change(select,{target:{value:'committee-id'}})
  expect(select.labels?.[0]?.textContent?.trim()).toBe(label)
  expect(request).toHaveBeenCalledTimes(1)
 })

 it('records an explicit typed proposal/review then reads only a verified scoped result',async()=>{
  request.mockResolvedValueOnce(list()).mockResolvedValueOnce(response({data:context(),scope:'source_context_filter_only'})).mockResolvedValueOnce(response({data:context({status:'reviewed',version:2}),scope:'source_context_filter_only'})).mockResolvedValueOnce(response({data:[{id:'incident-id',incidentNumber:'INC-2026-0100',description:'PRIVATE-MEDICAL-NARRATIVE',locationDescription:null,whatHappened:null}],scope:'reviewed_context_intersected_with_current_case_authority'})).mockResolvedValueOnce(response({data:context({status:'revoked',version:3}),scope:'source_context_filter_only'}))
  render(<CaseCommitteeContextPanel {...props}/>);fireEvent.change(await screen.findByRole('combobox'),{target:{value:'committee-id'}});fireEvent.change(screen.getByLabelText('Source reference'),{target:{value:'Actual reviewed source reference'}});fireEvent.click(screen.getByRole('button',{name:'Record source proposal'}))
  fireEvent.click(await screen.findByRole('button',{name:'Record source review'}));fireEvent.click(await screen.findByRole('button',{name:'Read currently entitled incident records'}));await screen.findByText('PRIVATE-MEDICAL-NARRATIVE')
  expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({committeeId:'committee-id',sourceInstrument:'Actual reviewed source reference',caseBinding:{kind:'claim',id:props.caseId}});expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({action:'review',expectedVersion:1})
  fireEvent.click(screen.getByRole('button',{name:'Revoke source context'}));await screen.findByText('Revoked source');expect(screen.queryByText('PRIVATE-MEDICAL-NARRATIVE')).toBeNull();expect(screen.queryByRole('button',{name:'Read currently entitled incident records'})).toBeNull()
 })
 it('does not turn an unavailable or denied context response into an empty healthy committee scope',async()=>{
  request.mockResolvedValue({ok:false,status:501,json:async()=>({error:{message:'Source context unavailable'}})});render(<CaseCommitteeContextPanel {...props}/>);await screen.findByRole('alert');expect(screen.queryByRole('button',{name:'Record source proposal'})).toBeNull();expect(screen.queryByText('No source context has been recorded for this case.')).toBeNull()
 })
 it('refuses unscoped clinical200 content and foreign context rows',async()=>{
  request.mockResolvedValueOnce(list([context({status:'reviewed',version:2})])).mockResolvedValueOnce(response({data:[{description:'PRIVATE-NOT-AUTHORIZED-RESPONSE'}]}))
  render(<CaseCommitteeContextPanel {...props}/>);fireEvent.click(await screen.findByRole('button',{name:'Read currently entitled incident records'}));await screen.findByRole('alert');expect(screen.queryByText('PRIVATE-NOT-AUTHORIZED-RESPONSE')).toBeNull()
  cleanup();request.mockReset().mockResolvedValue(list([context({organizationId:'foreign-org'})]));render(<CaseCommitteeContextPanel {...props}/>);await screen.findByRole('alert');expect(screen.queryByText('Actual reviewed source reference')).toBeNull()
 })
 it('drops a pending proposal and source selection when the organization changes',async()=>{
  let resolveOld!:(value:unknown)=>void;request.mockResolvedValueOnce(list()).mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValueOnce(list())
  const view=render(<CaseCommitteeContextPanel {...props}/>);fireEvent.change(await screen.findByRole('combobox'),{target:{value:'committee-id'}});fireEvent.change(screen.getByLabelText('Source reference'),{target:{value:'Old organization source'}});fireEvent.click(screen.getByRole('button',{name:'Record source proposal'}));authScope.org='org-b';view.rerender(<CaseCommitteeContextPanel {...props} organizationId="org-b"/>);await act(async()=>{resolveOld(response({data:context({sourceInstrument:'Old organization source'}),scope:'source_context_filter_only'}))})
  expect(await screen.findByLabelText('Source reference')).toHaveValue('');expect(screen.queryByText('Old organization source')).toBeNull();expect(screen.queryByText('Proposed source')).toBeNull()
 })
})
