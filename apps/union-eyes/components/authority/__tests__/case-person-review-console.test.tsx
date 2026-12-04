// @vitest-environment jsdom
/** Controlled client ports only. This proves UI binding/recovery, never real authority or served acceptance. */
import {afterEach,beforeEach,expect,it,vi} from 'vitest'
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
const m=vi.hoisted(()=>({locale:'en',subject:'provider-A',read:vi.fn(),queue:vi.fn(),search:vi.fn(),submit:vi.fn()}))
vi.mock('next-intl',()=>({useLocale:()=>m.locale}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:m.subject})}))
vi.mock('@/lib/authority/case-person-review-client',async original=>({...await original<typeof import('@/lib/authority/case-person-review-client')>(),
 readCasePersonView:m.read,readCasePersonQueue:m.queue,searchCasePersonProfiles:m.search,submitCasePersonCommand:m.submit}))
import {CasePersonReviewConsole,MemberCaseIdentityReviewQueue} from '../case-person-review-console'
import {CasePersonClientError,type PendingCasePersonCommand} from '@/lib/authority/case-person-review-client'
import {casePersonReviewReceiptSchema,type CasePersonReviewRecord} from '@/lib/authority/case-person-review-contract'
const ORG='11111111-1111-4111-8111-111111111111',CASE='22222222-2222-4222-8222-222222222222',PROFILE='33333333-3333-4333-8333-333333333333',PROPOSAL='44444444-4444-4444-8444-444444444444'
const OTHER_ORG='55555555-5555-4555-8555-555555555555',OTHER_CASE='66666666-6666-4666-8666-666666666666'
function record(phase:'proposed'|'verified'|'finalized'|'rejected'|'withdrawn'='proposed'):CasePersonReviewRecord{
 const parent=phase==='proposed'?null:PROPOSAL
 const request=phase==='proposed'?{phase,proposalId:PROPOSAL,targetDirectoryId:PROFILE,expectedSourceFingerprint:'a'.repeat(64),expectedPersonVersion:0,evidenceRef:'Documentary profile reference',note:'Current profile link'}
  :phase==='finalized'?{phase,proposalId:PROPOSAL,verificationReceiptId:PROPOSAL,evidenceRef:'Reviewed reference',note:'Verified link'}
  :{phase,proposalId:PROPOSAL,proposalReceiptId:PROPOSAL,evidenceRef:'Reviewed reference',note:'Verified link'}
 return{id:phase==='proposed'?PROPOSAL:'77777777-7777-4777-8777-777777777777',actorUserId:'canonical-staff',recordedAt:'2026-11-30T10:00:00.000000Z',receipt:casePersonReviewReceiptSchema.parse({
  version:1,proposalId:PROPOSAL,phase,caseId:CASE,caseKind:'grievance',sourceFingerprint:'a'.repeat(64),
  sourceSnapshot:{caseKind:'grievance',caseId:CASE,organizationId:ORG,canonicalUserId:null,legacyPersonId:PROFILE,sourceSystem:'controlled',externalCaseId:'source-1',createdBy:'source-actor',createdAt:'2026-11-30T09:00:00.000000Z'},
  targetDirectoryId:PROFILE,targetUserId:'canonical-member',expectedPersonVersion:0,effectivePersonVersion:phase==='finalized'?1:null,parentReceiptId:parent,request})}
}
const view=(records:CasePersonReviewRecord[]=[])=>({caseId:CASE,caseKind:'grievance',actorUserId:'canonical-staff',sourceFingerprint:'a'.repeat(64),personVersion:0,canPropose:true,records})
beforeEach(()=>{vi.resetAllMocks();m.locale='en';m.subject='provider-A';m.read.mockResolvedValue(view());m.queue.mockResolvedValue({page:1,hasNext:false,records:[]});m.search.mockResolvedValue({profiles:[{directoryId:PROFILE,name:'Controlled profile',email:'controlled@example.test'}]})})
afterEach(cleanup)
async function proposal(){
 await screen.findByRole('heading',{name:'Represented person identity review'})
 fireEvent.change(screen.getByLabelText('Find an existing profile by name or email'),{target:{value:'Controlled'}})
 fireEvent.click(screen.getByRole('button',{name:'Search profiles'}))
 await screen.findByRole('option',{name:'Controlled profile — controlled@example.test'})
 fireEvent.change(screen.getByLabelText('Existing verified profile'),{target:{value:PROFILE}})
 fireEvent.change(screen.getByLabelText('Identity evidence reference'),{target:{value:'Controlled source reference'}})
 fireEvent.change(screen.getByLabelText('Reason for this identity action (no case narrative)'),{target:{value:'Reviewed documentary link'}})
 fireEvent.click(screen.getByRole('button',{name:'Record proposal'}))
}
it.each(['en','fr'])('uses named human forms and preserves review/access disclosures in %s',async locale=>{
 m.locale=locale;render(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>)
 await screen.findByRole('heading',{name:locale==='fr'?'Examen de l’identité de la personne représentée':'Represented person identity review'})
 const label=locale==='fr'?'Profil existant vérifié':'Existing verified profile'
 const select=screen.getByLabelText(label,{exact:true});expect(select).toBeInTheDocument()
 if(!(select instanceof HTMLSelectElement))throw Error('Native verified-profile selector required')
 expect(select.labels).toHaveLength(1);expect(select.labels?.[0]?.textContent?.trim()).toBe(label)
 expect(screen.getByRole('button',{name:locale==='fr'?'Enregistrer la proposition':'Record proposal'})).toBeDisabled()
 expect(screen.getByText(locale==='fr'?/n’active aucun compte/:/activate an account/)).toBeInTheDocument()
 expect(m.read).toHaveBeenCalledWith(ORG,CASE,expect.any(AbortSignal))
})
it('keeps an unconfirmed proposal as one exact intent and verifies the SAME action before enabling another',async()=>{
 m.submit.mockImplementation(async(pending:PendingCasePersonCommand)=>({pending,record:null,verified:false}))
 render(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>);await proposal()
 await screen.findByRole('button',{name:'Verify / retry the same action'})
 const first=m.submit.mock.calls[0][0] as PendingCasePersonCommand
 expect(first).toMatchObject({organizationId:ORG,caseId:CASE,input:{phase:'proposed',targetDirectoryId:PROFILE,expectedSourceFingerprint:'a'.repeat(64),expectedPersonVersion:0}})
 expect(screen.getByRole('button',{name:'Record proposal'})).toBeDisabled()
 expect(screen.queryByText('Recorded and independently verified.')).not.toBeInTheDocument()
 m.submit.mockImplementation(async pending=>({pending,record:record(),verified:true}))
 fireEvent.click(screen.getByRole('button',{name:'Verify / retry the same action'}))
 await screen.findByText('Recorded and independently verified.')
 expect(m.submit.mock.calls[1][0]).toEqual(first)
 expect(m.read).toHaveBeenCalledTimes(2)
})
it('retains the accepted receipt when the authoritative workspace reload fails',async()=>{
 m.submit.mockImplementation(async pending=>({pending:{...pending,acceptedRecordId:PROPOSAL},record:record(),verified:true}))
 m.read.mockResolvedValueOnce(view()).mockRejectedValueOnce(new Error('readback unavailable')).mockResolvedValue(view())
 render(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>);await proposal()
 const retry=await screen.findByRole('button',{name:'Verify / retry the same action'})
 await waitFor(()=>expect(retry).not.toBeDisabled())
 expect(screen.queryByText('Recorded and independently verified.')).not.toBeInTheDocument()
 fireEvent.click(retry)
 await screen.findByText('Recorded and independently verified.')
 expect(m.submit.mock.calls[1][0].acceptedRecordId).toBe(PROPOSAL)
 expect(m.submit.mock.calls[1][0].input).toEqual(m.submit.mock.calls[0][0].input)
})
it.each([403,404])('hides private controls on actual initial %s without presenting an empty successful review',async status=>{
 m.read.mockRejectedValue(new CasePersonClientError(status,'denied'))
 const {container}=render(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>)
 await waitFor(()=>expect(container).toBeEmptyDOMElement())
 expect(m.search).not.toHaveBeenCalled();expect(m.submit).not.toHaveBeenCalled()
})
it('shows a recoverable failure for infrastructure refusal instead of hiding it as private absence',async()=>{
 m.read.mockRejectedValueOnce(new CasePersonClientError(503,'unavailable')).mockResolvedValue(view())
 render(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>)
 fireEvent.click(await screen.findByRole('button',{name:'Retry loading'}))
 await screen.findByRole('heading',{name:'Represented person identity review'})
})
it('does not project an old case response after organization/case identity changes',async()=>{
 let finish!:(value:ReturnType<typeof view>)=>void
 m.read.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockResolvedValue({...view(),caseId:OTHER_CASE})
 const {rerender}=render(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>)
 rerender(<CasePersonReviewConsole organizationId={OTHER_ORG} caseId={OTHER_CASE}/>)
 await screen.findByRole('heading',{name:'Represented person identity review'})
 await act(async()=>finish(view([record()])))
 expect(screen.queryByText('Proposal '+PROPOSAL)).not.toBeInTheDocument()
 expect(m.read.mock.calls[0][2].aborted).toBe(true)
})
it('records admin verification against the exact proposal and exposes rejection without case narrative or finalization',async()=>{
 m.queue.mockResolvedValue({page:1,hasNext:false,records:[{...record(),progress:'proposed',profile:{name:'Controlled profile',email:'controlled@example.test',status:'active'}}]})
 m.submit.mockImplementation(async pending=>({pending,record:null,verified:false}))
 render(<MemberCaseIdentityReviewQueue organizationId={ORG} actorUserId="canonical-admin"/>)
 await screen.findByRole('button',{name:'Record membership verification'})
 expect(screen.queryByRole('button',{name:'Finalize verified identity'})).not.toBeInTheDocument()
 expect(screen.getByRole('button',{name:'Reject proposal'})).toBeInTheDocument()
 fireEvent.change(screen.getByLabelText('Verification evidence reference'),{target:{value:'Actual reviewed source reference'}})
 fireEvent.change(screen.getByLabelText('Verification reason (no case narrative)'),{target:{value:'Exact profile link reviewed'}})
 fireEvent.click(screen.getByRole('button',{name:'Record membership verification'}))
 await screen.findByRole('button',{name:'Verify / retry the same action'})
 expect(m.submit.mock.calls[0][0]).toEqual({organizationId:ORG,caseId:CASE,input:{phase:'verified',proposalId:PROPOSAL,proposalReceiptId:PROPOSAL,evidenceRef:'Actual reviewed source reference',note:'Exact profile link reviewed'}})
})
it('cancels late admin queue completion on provider change even before server page props refresh',async()=>{
 let finish!:(value:unknown)=>void
 m.queue.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockResolvedValue({page:1,hasNext:false,records:[]})
 const {rerender}=render(<MemberCaseIdentityReviewQueue organizationId={ORG} actorUserId="canonical-admin"/>)
 m.subject='provider-B';rerender(<MemberCaseIdentityReviewQueue organizationId={ORG} actorUserId="canonical-admin"/>)
 await waitFor(()=>expect(m.queue).toHaveBeenCalledTimes(2))
 await act(async()=>finish({page:1,hasNext:false,records:[{...record(),progress:'proposed',profile:null}]}))
 expect(screen.queryByText('Canonical member reference: canonical-member')).not.toBeInTheDocument()
 expect(screen.queryByRole('button',{name:'Record membership verification'})).not.toBeInTheDocument()
 expect(m.queue.mock.calls[0][2].aborted).toBe(true)
})
it('preserves the exact pending case intent and unlocks same-intent recovery across an EN to FR provider update',async()=>{
 let finish!:(value:unknown)=>void
 m.submit.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockImplementation(async pending=>({pending,record:null,verified:false}))
 const {rerender}=render(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>);await proposal()
 await waitFor(()=>expect(m.submit).toHaveBeenCalledTimes(1))
 const pending=m.submit.mock.calls[0][0]
 m.locale='fr';rerender(<CasePersonReviewConsole organizationId={ORG} caseId={CASE}/>)
 await screen.findByRole('heading',{name:'Examen de l’identité de la personne représentée'})
 expect(m.submit.mock.calls[0][1].aborted).toBe(false)
 expect(m.read).toHaveBeenCalledTimes(1)
 await act(async()=>finish({pending,record:null,verified:false}))
 const retry=screen.getByRole('button',{name:'Vérifier / réessayer la même action'})
 expect(retry).not.toBeDisabled()
 fireEvent.click(retry)
 await waitFor(()=>expect(m.submit).toHaveBeenCalledTimes(2))
 expect(m.submit.mock.calls[1][0]).toEqual(pending)
 expect(screen.queryByText('Enregistré et vérifié par relecture indépendante.')).not.toBeInTheDocument()
})
it('preserves the exact pending admin verification and unlocks recovery across an EN to FR provider update',async()=>{
 let finish!:(value:unknown)=>void
 m.queue.mockResolvedValue({page:1,hasNext:false,records:[{...record(),progress:'proposed',profile:null}]})
 m.submit.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve})).mockImplementation(async pending=>({pending,record:null,verified:false}))
 const {rerender}=render(<MemberCaseIdentityReviewQueue organizationId={ORG} actorUserId="canonical-admin"/>)
 await screen.findByRole('button',{name:'Record membership verification'})
 fireEvent.change(screen.getByLabelText('Verification evidence reference'),{target:{value:'Controlled evidence'}})
 fireEvent.change(screen.getByLabelText('Verification reason (no case narrative)'),{target:{value:'Exact reviewed link'}})
 fireEvent.click(screen.getByRole('button',{name:'Record membership verification'}))
 await waitFor(()=>expect(m.submit).toHaveBeenCalledTimes(1))
 const pending=m.submit.mock.calls[0][0]
 m.locale='fr';rerender(<MemberCaseIdentityReviewQueue organizationId={ORG} actorUserId="canonical-admin"/>)
 expect(m.submit.mock.calls[0][1].aborted).toBe(false)
 expect(m.queue).toHaveBeenCalledTimes(1)
 await act(async()=>finish({pending,record:null,verified:false}))
 const retry=screen.getByRole('button',{name:'Vérifier / réessayer la même action'})
 expect(retry).not.toBeDisabled()
 fireEvent.click(retry)
 await waitFor(()=>expect(m.submit).toHaveBeenCalledTimes(2))
 expect(m.submit.mock.calls[1][0]).toEqual(pending)
})
