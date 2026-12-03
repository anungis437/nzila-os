// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
const locale=vi.hoisted(()=>({value:'en'}))
vi.mock('next-intl',()=>({useLocale:()=>locale.value}))
import {IncidentCaseContext,IncidentScopeNotice} from '../IncidentCaseContext'
const request=vi.fn(),id='11111111-1111-4111-8111-111111111111'
const response=(scope='current_restricted_case_handling_authority')=>({ok:true,json:async()=>({success:true,data:{scope,cases:[{kind:'claim',id,reference:'SAFE-REF'}]}})})
beforeEach(()=>{locale.value='en';request.mockReset();vi.stubGlobal('fetch',request)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('incident typed case context',()=>{
 it('offers only scoped safe references and sends the selected typed binding while clearing it on a new search',async()=>{
  request.mockResolvedValue(response());const changed=vi.fn();render(<IncidentCaseContext organizationId="org-a" onChange={changed}/>);
  await screen.findByText('Claim — SAFE-REF');expect(request.mock.calls[0][1].headers).toEqual({'x-ue-expected-organization':'org-a'});
  fireEvent.change(screen.getByRole('combobox'),{target:{value:'claim:'+id}});expect(changed).toHaveBeenLastCalledWith({kind:'claim',id});
  fireEvent.change(screen.getByLabelText('Search case reference'),{target:{value:'other'}});expect(changed).toHaveBeenLastCalledWith(undefined);
 })
 it('removes old organization options immediately and ignores its late response after the request is aborted',async()=>{
  let resolveOld!:(value:unknown)=>void;request.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValue(response());
  const changed=vi.fn(),view=render(<IncidentCaseContext organizationId="old" onChange={changed}/>);await waitFor(()=>expect(request).toHaveBeenCalledTimes(1));
  const oldSignal=request.mock.calls[0][1].signal;view.rerender(<IncidentCaseContext organizationId="new" onChange={changed}/>);expect(oldSignal.aborted).toBe(true);
  await screen.findByText('Claim — SAFE-REF');resolveOld({ok:true,json:async()=>({scope:'current_restricted_case_handling_authority',cases:[{kind:'grievance',id,reference:'STALE'}]})});
  await waitFor(()=>expect(request).toHaveBeenCalledTimes(2));expect(screen.queryByText(/STALE/)).toBeNull();expect(request.mock.calls[1][1].headers).toEqual({'x-ue-expected-organization':'new'});
 })
 it('refuses an unscoped200 response and renders the limited audience in French',async()=>{
  locale.value='fr-CA';request.mockResolvedValue(response('all_records'));render(<><IncidentCaseContext organizationId="org-a" onChange={vi.fn()}/><IncidentScopeNotice/></>);
  expect(await screen.findByRole('alert')).toHaveTextContent('Impossible de charger');expect(screen.queryByText(/SAFE-REF/)).toBeNull();expect(screen.getByRole('note')).toHaveTextContent('Un total nul ne prouve pas');
 })
})
