// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
const state=vi.hoisted(()=>({organizationId:'org-a'}))
vi.mock('next-intl',()=>({useLocale:()=> 'en'}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=>state.organizationId}))
import {HealthSafetyWorkflowEntry} from '../HealthSafetyWorkflowEntry'
import {IntakeFollowupQueue} from '../IntakeFollowupQueue'
const request=vi.fn()
const record=(extra:Record<string,unknown>={})=>({id:'receipt-id',organizationId:'org-a',incidentNumber:'INC-2026-0100',authorityState:'authority_pending',ownerUserId:null,acknowledgedBy:null,acknowledgedAt:null,createdAt:'2026-11-29T12:00:00.000Z',version:1,...extra})
const response=(data:unknown)=>({ok:true,json:async()=>({success:true,data})})
const list=(rows:unknown[])=>response({data:rows,actorUserId:'canonical-operator',scope:'operational_receipt_metadata_only',contentAccess:false,clinicalResolution:false})
const mutation=(data:unknown)=>response({data,scope:'operational_receipt_metadata_only',contentAccess:false,clinicalResolution:false})
beforeEach(()=>{state.organizationId='org-a';request.mockReset();vi.stubGlobal('fetch',request)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('actual-authority discovery and operational metadata UI',()=>{
 it('advertises the implemented queue only after a positive permission-only server response',async()=>{
  request.mockResolvedValue(response({scope:'operational_receipt_metadata_entry',eligible:true,contentAccess:false}))
  render(<HealthSafetyWorkflowEntry organizationId="org-a"/>);expect(await screen.findByRole('link')).toHaveAttribute('href','/en/dashboard/settings/health-safety-intake')
  expect(request.mock.calls[0][0]).toBe('/api/health-safety/intake-followups?view=entry');expect(request.mock.calls[0][1].headers['x-ue-expected-organization']).toBe('org-a')
 })
 it.each([{ok:false,status:403},{ok:false,status:501},response({eligible:true}),response({scope:'operational_receipt_metadata_entry',eligible:false,contentAccess:false})])('does not advertise unavailable, unverified or denied queue access',async result=>{
  request.mockResolvedValue(result);render(<HealthSafetyWorkflowEntry organizationId="org-a"/>);await waitFor(()=>expect(request).toHaveBeenCalledTimes(1));await act(async()=>{});expect(screen.queryByRole('link')).toBeNull()
 })
 it('ignores an old organization permission response',async()=>{
  let resolveOld!:(value:unknown)=>void;request.mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValue({ok:false,status:403})
  const view=render(<HealthSafetyWorkflowEntry organizationId="org-a"/>);view.rerender(<HealthSafetyWorkflowEntry organizationId="org-b"/>);await act(async()=>{resolveOld(response({scope:'operational_receipt_metadata_entry',eligible:true,contentAccess:false}))});expect(screen.queryByRole('link')).toBeNull()
 })
 it('records owner and acknowledgment receipts while clinical authority remains pending',async()=>{
  request.mockResolvedValueOnce(list([record()])).mockResolvedValueOnce(mutation(record({ownerUserId:'canonical-operator',version:2}))).mockResolvedValueOnce(mutation(record({ownerUserId:'canonical-operator',acknowledgedBy:'canonical-operator',acknowledgedAt:'2026-11-29T12:05:00.000Z',version:3})))
  render(<IntakeFollowupQueue/>);fireEvent.click(await screen.findByRole('button',{name:'Take operational ownership'}));fireEvent.click(await screen.findByRole('button',{name:'Acknowledge receipt'}));await screen.findByText('Receipt acknowledged')
  expect(screen.getByText('Handling authority pending')).toBeInTheDocument();expect(screen.queryByRole('button',{name:/resolve/i})).toBeNull();expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({action:'take_ownership',expectedVersion:1});expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({action:'acknowledge',expectedVersion:2})
 })
 it('blocks retry after a lost outcome until an authoritative reload disambiguates ownership',async()=>{
  request.mockResolvedValueOnce(list([record()])).mockRejectedValueOnce(new TypeError('Controlled lost response')).mockResolvedValueOnce(list([record({ownerUserId:'canonical-operator',version:2})]))
  render(<IntakeFollowupQueue/>);fireEvent.click(await screen.findByRole('button',{name:'Take operational ownership'}));await screen.findByRole('alert');expect(screen.getByRole('button',{name:'Take operational ownership'})).toBeDisabled();fireEvent.click(screen.getByRole('button',{name:'Reload receipts'}));expect(await screen.findByRole('button',{name:'Acknowledge receipt'})).toBeEnabled();expect(screen.queryByRole('alert')).toBeNull()
 })
 it('refuses an unscoped200 and a foreign receipt instead of showing ownership success',async()=>{
  request.mockResolvedValueOnce(list([record()])).mockResolvedValueOnce(response({data:record({ownerUserId:'canonical-operator',version:2})}))
  render(<IntakeFollowupQueue/>);fireEvent.click(await screen.findByRole('button',{name:'Take operational ownership'}));await screen.findByRole('alert');expect(screen.queryByText('Owned by you')).toBeNull();expect(screen.getByRole('button',{name:'Take operational ownership'})).toBeDisabled()
  cleanup();request.mockReset().mockResolvedValue(list([record({organizationId:'foreign-org'})]));render(<IntakeFollowupQueue/>);await screen.findByRole('alert');expect(screen.queryByText('INC-2026-0100')).toBeNull()
 })
 it('drops old organization metadata and an in-flight ownership response',async()=>{
  let resolveOld!:(value:unknown)=>void;request.mockResolvedValueOnce(list([record()])).mockImplementationOnce(()=>new Promise(resolve=>{resolveOld=resolve})).mockResolvedValueOnce(list([]))
  const view=render(<IntakeFollowupQueue/>);fireEvent.click(await screen.findByRole('button',{name:'Take operational ownership'}));state.organizationId='org-b';view.rerender(<IntakeFollowupQueue/>);await act(async()=>{resolveOld(mutation(record({ownerUserId:'canonical-operator',version:2})))})
  await screen.findByText('No new intake receipts are visible in this queue.');expect(screen.queryByText('INC-2026-0100')).toBeNull();expect(screen.queryByText('Owned by you')).toBeNull()
 })
})
