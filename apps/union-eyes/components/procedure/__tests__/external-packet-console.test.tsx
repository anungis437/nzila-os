// @vitest-environment jsdom
/** UI scope and immutable-intent controls using explicit transport ports;
 * actual browser, native authority and institutional proof remain separate. */
import {randomUUID} from 'node:crypto'
import {beforeEach,afterEach,it,expect,vi} from 'vitest'
import {render,screen,fireEvent,cleanup,waitFor,act} from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
const m=vi.hoisted(()=>({locale:'en',provider:'provider:a',org:'',actor:'',members:[] as {organizationId:string;userId:string}[],
 load:vi.fn(),list:vi.fn(),action:vi.fn(),download:vi.fn(),profiles:vi.fn(),choices:vi.fn(),prepare:vi.fn()}))
vi.mock('next-intl',()=>({useLocale:()=>m.locale}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:m.provider})}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=>m.org,useOrganization:()=>({userMemberships:m.members})}))
vi.mock('@/lib/representation-workflows/client/external-packet',()=>({listExternalPacketReceipts:(...a:unknown[])=>m.list(...a),
 loadExternalPacket:(...a:unknown[])=>m.load(...a),loadExternalPacketChoices:(...a:unknown[])=>m.choices(...a),retryExternalPacketPrepare:(...a:unknown[])=>m.prepare(...a),retryExternalPacketAction:(...a:unknown[])=>m.action(...a),
 retryExternalPacketDownload:(...a:unknown[])=>m.download(...a),loadExternalPacketSignatureProfiles:(...a:unknown[])=>m.profiles(...a)}))
import {externalArchiveFixture} from '@/lib/representation-workflows/__tests__/external-packet-fixtures'
import {externalPacketBindingHash} from '@/lib/representation-workflows/external-packet-seal'
import {ExternalPacketInbox,ExternalPacketPanel} from '../external-packet-console'
import {ExternalPacketPreparationConsole} from '../external-packet-preparation-console'
import type {ExternalPacketState} from '@/lib/representation-workflows/external-packet-contract'
let view:ExternalPacketState
const props=()=>({organizationId:m.org,actorUserId:m.actor,requestId:view.requestId})
beforeEach(()=>{
 const b=externalArchiveFixture().binding;m.locale='en';m.provider='provider:a';m.org=b.organizationId;m.actor=b.representedMemberUserId;m.members=[{organizationId:m.org,userId:m.actor}]
 view={requestId:b.requestId,organizationId:b.organizationId,caseId:b.caseId,party:'member',binding:b,bindingSha256:externalPacketBindingHash(b),events:[],
  permissions:{requestId:b.requestId,party:'member',canConsent:true,canWithdraw:false,canApprove:false,canIssue:false,canRevoke:false,canDownload:false,canAcknowledge:false},delivery:'not_asserted'}
 for(const f of[m.load,m.list,m.action,m.download,m.profiles,m.choices,m.prepare])f.mockReset()
 m.load.mockImplementation(async()=>view);m.list.mockResolvedValue({requests:[{requestId:b.requestId,createdAt:b.createdAt}],hasNext:false,cursor:null})
 m.profiles.mockResolvedValue([]);m.action.mockImplementation(async intent=>({verified:true,pending:intent,view}));m.download.mockResolvedValue({verified:false,pending:{},view:null})
})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
function agree(){fireEvent.click(screen.getByRole('checkbox',{name:/I consent to this exact packet/}))}
it('opens only own receipt references and displays the exact recorded wording without inventing release permission',async()=>{
 render(<ExternalPacketInbox organizationId={m.org} actorUserId={m.actor}/>);fireEvent.click(await screen.findByRole('button',{name:/Open packet record/}))
 expect(await screen.findByText(view.binding.consentWording)).toBeInTheDocument()
 expect(screen.getByRole('button',{name:'Record my consent'})).toBeInTheDocument()
 expect(screen.queryByRole('button',{name:'Sign and authorize release'})).not.toBeInTheDocument()
 expect(screen.queryByRole('button',{name:'Retrieve verified packet'})).not.toBeInTheDocument()
})
it('submits the exact binding and explicit member choices, and verifies the result before confirming it',async()=>{
 render(<ExternalPacketPanel {...props()}/>);await screen.findByText(view.binding.consentWording);agree();fireEvent.click(screen.getByRole('button',{name:'Record my consent'}))
 expect(await screen.findByText('The exact result was read back from the current record.')).toBeInTheDocument()
 expect(m.action).toHaveBeenCalledTimes(1);const intent=m.action.mock.calls[0][0]
 expect(intent).toMatchObject({organizationId:m.org,actorUserId:m.actor,requestId:view.requestId,attempted:false,accepted:false,
  command:{action:'consent',input:{bindingSha256:view.bindingSha256,agreeExactPurpose:true,acknowledgePrivilegedContent:false,acknowledgeMedicalOrThirdPartyContent:false}}})
 expect(intent.command.input.operationId).toMatch(/^[a-f0-9-]{36}$/)
})
it('retains the same command after an uncertain response instead of generating a second consent',async()=>{
 m.action.mockImplementationOnce(async intent=>({verified:false,pending:{...intent,attempted:true,accepted:true},view}))
 render(<ExternalPacketPanel {...props()}/>);await screen.findByText(view.binding.consentWording);agree();fireEvent.click(screen.getByRole('button',{name:'Record my consent'}))
 const retry=await screen.findByRole('button',{name:'Verify or retry the same intent'});expect(screen.getByRole('button',{name:'Record my consent'})).toBeDisabled()
 fireEvent.click(retry);await screen.findByText('The exact result was read back from the current record.')
 expect(m.action.mock.calls[1][0].command).toEqual(m.action.mock.calls[0][0].command)
 expect(m.action.mock.calls[1][0]).toMatchObject({attempted:true,accepted:true})
})
it('keeps an in-flight operation across a language change and presents its eventual result in French',async()=>{
 let settle!:(r:unknown)=>void;m.action.mockImplementation(intent=>new Promise(resolve=>{settle=r=>resolve({verified:true,pending:intent,view,...r as object})}))
 const page=render(<ExternalPacketPanel {...props()}/>);await screen.findByText(view.binding.consentWording);agree();fireEvent.click(screen.getByRole('button',{name:'Record my consent'}))
 await waitFor(()=>expect(settle).toBeTypeOf('function'));m.locale='fr';page.rerender(<ExternalPacketPanel {...props()}/>)
 expect(m.action.mock.calls[0][2].aborted).toBe(false);await act(async()=>settle({}))
 expect(await screen.findByText('Le résultat exact a été relu dans l’état actuel.')).toBeInTheDocument();expect(m.action).toHaveBeenCalledTimes(1)
})
it('discards a late principal response and aborts its transport after the provider changes',async()=>{
 let settle!:(r:unknown)=>void;m.action.mockImplementation(intent=>new Promise(resolve=>{settle=()=>resolve({verified:true,pending:intent,view})}))
 const oldProps=props(),page=render(<ExternalPacketPanel {...oldProps}/>);await screen.findByText(view.binding.consentWording);agree();fireEvent.click(screen.getByRole('button',{name:'Record my consent'}))
 await waitFor(()=>expect(settle).toBeTypeOf('function'));m.provider='provider:b';m.members=[{organizationId:m.org,userId:'canonical:different'}];page.rerender(<ExternalPacketPanel {...oldProps}/>)
 expect(m.action.mock.calls[0][2].aborted).toBe(true);await act(async()=>settle({}))
 expect(screen.queryByText(view.binding.consentWording)).not.toBeInTheDocument();expect(screen.queryByText('The exact result was read back from the current record.')).not.toBeInTheDocument()
})
it('does not load sensitive records when canonical membership is ambiguous',()=>{
 m.members.push({organizationId:m.org,userId:'different'});render(<ExternalPacketPanel {...props()}/> )
 expect(screen.getByRole('alert')).toHaveTextContent('Reload your current account');expect(m.load).not.toHaveBeenCalled()
})
it('withholds all actions when current readback fails and offers a real retry',async()=>{
 m.load.mockRejectedValueOnce(Error('controlled outage'));render(<ExternalPacketPanel {...props()}/> )
 expect(await screen.findByRole('alert')).toHaveTextContent('current record could not be verified')
 expect(screen.queryByRole('button',{name:'Record my consent'})).not.toBeInTheDocument();fireEvent.click(screen.getByRole('button',{name:'Refresh current record'}))
 expect(await screen.findByRole('button',{name:'Record my consent'})).toBeInTheDocument()
})
it('does not infer signature permission from an issuer party title',async()=>{
 view={...view,party:'issuer',permissions:{...view.permissions,party:'issuer',canConsent:false,canIssue:false}}
 render(<ExternalPacketPanel {...props()}/>);await screen.findByText(view.binding.consentWording)
 expect(screen.queryByRole('button',{name:'Sign and authorize release'})).not.toBeInTheDocument();expect(m.profiles).not.toHaveBeenCalled()
})
it('requires a current own saved signature and explicit issuance confirmation',async()=>{
 const signatureId=randomUUID();view={...view,party:'issuer',permissions:{...view.permissions,party:'issuer',canConsent:false,canIssue:true}}
 m.actor=view.binding.issuerUserId;m.members=[{organizationId:m.org,userId:m.actor}];m.profiles.mockResolvedValue([{id:signatureId,displayName:'Synthetic issuer',imageHash:'1'.repeat(64),isActive:true}])
 render(<ExternalPacketPanel {...props()}/>);await screen.findByRole('option',{name:'Synthetic issuer'})
 fireEvent.change(screen.getByLabelText('My saved signature'),{target:{value:signatureId}})
 fireEvent.click(screen.getByRole('checkbox',{name:/I approve release of this exact packet/}));fireEvent.click(screen.getByRole('button',{name:'Sign and authorize release'}))
 await screen.findByText('The exact result was read back from the current record.')
 expect(m.action.mock.calls[0][0].command).toMatchObject({action:'issue',input:{signatureId,approveExactExternalRelease:true,bindingSha256:view.bindingSha256}})
})
it('does not offer an acknowledgement merely because a release event was recorded',async()=>{
 view={...view,party:'recipient',permissions:{...view.permissions,party:'recipient',canConsent:false,canDownload:true,canAcknowledge:true}}
 m.actor=view.binding.representativeUserId;m.org=view.binding.representativeOrganizationId;m.members=[{organizationId:m.org,userId:m.actor}]
 render(<ExternalPacketPanel {...props()}/>);await screen.findByRole('button',{name:'Retrieve verified packet'})
 expect(screen.queryByRole('button',{name:'Acknowledge exact receipt'})).not.toBeInTheDocument()
})

function preparation(){
 const b={...view.binding,approverUserIds:['controlled:approver-a','controlled:approver-b'],riskClass:'high' as const,requiredApprovals:2};m.actor=b.issuerUserId;m.members=[{organizationId:m.org,userId:m.actor}]
 view={...view,binding:b,bindingSha256:externalPacketBindingHash(b),party:'issuer',permissions:{...view.permissions,party:'issuer',canConsent:false}}
 const choices={organizationId:b.organizationId,caseId:b.caseId,riskClass:'high',requiredApprovals:2,expiresAt:b.expiresAt,
  packets:[{packetId:b.packetId,packetSha256:b.packetSha256,recipientUserId:b.originalRecipientUserId,assembledAt:b.createdAt,handoffRecordId:randomUUID(),attestationRecordId:b.attestationRecordId,hasVerifiedSignature:true,signedAt:b.createdAt}],
  recipients:[{authorityId:b.representationAuthorityId,recipientUserId:b.representativeUserId,recipientOrganizationId:b.representativeOrganizationId,source:b.authoritySource,effectiveAt:b.authorityEffectiveAt,expiresAt:b.authorityExpiresAt}],
  authorizers:b.approverUserIds.map((userId,i)=>({userId,name:'Synthetic approver '+i}))}
 m.choices.mockResolvedValue(choices);m.prepare.mockImplementation(async intent=>({verified:true,pending:intent,view:{...view,requestId:intent.command.operationId}}))
 return{choices,props:{organizationId:m.org,grievanceId:b.caseId}}
}
function queryChoices(approvals='2'){
 fireEvent.change(screen.getByLabelText('Risk classification'),{target:{value:'high'}});fireEvent.change(screen.getByLabelText('Required approvals'),{target:{value:approvals}})
 fireEvent.change(screen.getByLabelText('Expiry date'),{target:{value:'2026-12-01'}});fireEvent.change(screen.getByLabelText('Expiry time'),{target:{value:'00:00'}})
 fireEvent.change(screen.getByLabelText('Explicit UTC offset'),{target:{value:'+00:00'}});fireEvent.click(screen.getByRole('button',{name:'Load current eligible choices'}))
}
async function fillPreparation(){
 await screen.findByLabelText('Signed case packet')
 fireEvent.change(screen.getByLabelText('Signed case packet'),{target:{value:view.binding.packetId+'/'+view.binding.attestationRecordId}})
 fireEvent.change(screen.getByLabelText('Named external recipient'),{target:{value:view.binding.representationAuthorityId}})
 for(const checkbox of screen.getAllByRole('checkbox',{name:/Synthetic approver/}))fireEvent.click(checkbox)
 fireEvent.change(screen.getByLabelText('Actual source instrument reference'),{target:{value:'Actual controlled source reference'}})
 fireEvent.change(screen.getByLabelText('Source instrument SHA-256'),{target:{value:'d'.repeat(64)}})
 fireEvent.change(screen.getByLabelText('Exact wording to present for member consent'),{target:{value:'Exact wording for controlled fixture only'}})
 fireEvent.click(screen.getByRole('checkbox',{name:/I have reviewed the exact packet/}))
}
it('prepares only a selected signed packet, recorded recipient and sufficient named current approvers',async()=>{
 const f=preparation();render(<ExternalPacketPreparationConsole {...f.props}/>);queryChoices();await fillPreparation()
 fireEvent.click(screen.getByRole('button',{name:'Prepare consent and approval request'}));await waitFor(()=>expect(m.prepare).toHaveBeenCalledTimes(1))
 const intent=m.prepare.mock.calls[0][0];expect(intent).toMatchObject({organizationId:m.org,actorUserId:m.actor,caseId:view.caseId,attempted:false,accepted:false,
  command:{packetId:view.binding.packetId,packetSha256:view.binding.packetSha256,attestationRecordId:view.binding.attestationRecordId,representationAuthorityId:view.binding.representationAuthorityId,
   approverUserIds:view.binding.approverUserIds,requiredApprovals:2,riskClass:'high',sourceInstrument:{reference:'Actual controlled source reference',sha256:'d'.repeat(64)},purpose:'national_lro_handoff'}})
})
it('refuses a high-risk review floor below two before requesting eligible choices',async()=>{
 const f=preparation();render(<ExternalPacketPreparationConsole {...f.props}/>);queryChoices('1')
 expect(await screen.findByRole('alert')).toHaveTextContent('Review the term');expect(m.choices).not.toHaveBeenCalled();expect(m.prepare).not.toHaveBeenCalled()
})
it('invalidates previously loaded choices when the requested term changes',async()=>{
 const f=preparation();render(<ExternalPacketPreparationConsole {...f.props}/>);queryChoices();await screen.findByLabelText('Signed case packet')
 fireEvent.change(screen.getByLabelText('Expiry time'),{target:{value:'01:00'}})
 expect(screen.queryByRole('button',{name:'Prepare consent and approval request'})).not.toBeInTheDocument();expect(m.prepare).not.toHaveBeenCalled()
})
it('retains an uncertain preparation and retries its exact original command',async()=>{
 const f=preparation();m.prepare.mockImplementationOnce(async intent=>({verified:false,pending:{...intent,attempted:true,accepted:true},view:null}))
 render(<ExternalPacketPreparationConsole {...f.props}/>);queryChoices();await fillPreparation();fireEvent.click(screen.getByRole('button',{name:'Prepare consent and approval request'}))
 const retry=await screen.findByRole('button',{name:'Verify or retry the same preparation'});expect(screen.getByRole('button',{name:'Prepare consent and approval request'})).toBeDisabled()
 fireEvent.click(retry);await waitFor(()=>expect(m.prepare).toHaveBeenCalledTimes(2));expect(m.prepare.mock.calls[1][0].command).toEqual(m.prepare.mock.calls[0][0].command)
})
it('withholds preparation when the current choices have no signed full packet',async()=>{
 const f=preparation();f.choices.packets[0].hasVerifiedSignature=false;render(<ExternalPacketPreparationConsole {...f.props}/>);queryChoices()
 expect(await screen.findByRole('status')).toHaveTextContent('No complete eligible combination');expect(screen.queryByRole('button',{name:'Prepare consent and approval request'})).not.toBeInTheDocument()
})
it('does not reveal late eligible choices after a principal change',async()=>{
 const f=preparation();let settle!:(v:unknown)=>void;m.choices.mockImplementation(()=>new Promise(resolve=>{settle=resolve}))
 const page=render(<ExternalPacketPreparationConsole {...f.props}/>);queryChoices();await waitFor(()=>expect(settle).toBeTypeOf('function'))
 const signal=m.choices.mock.calls[0][4];m.provider='provider:b';m.members=[];page.rerender(<ExternalPacketPreparationConsole {...f.props}/>);expect(signal.aborted).toBe(true)
 await act(async()=>settle(f.choices));expect(screen.queryByLabelText('Signed case packet')).not.toBeInTheDocument()
})

it('offers a file only after verified bytes and acknowledges their exact release references',async()=>{
 const OriginalURL=URL,created=vi.fn(()=> 'blob:controlled-external-packet'),revoked=vi.fn()
 class ControlledURL extends OriginalURL{static createObjectURL=created;static revokeObjectURL=revoked}vi.stubGlobal('URL',ControlledURL)
 view={...view,party:'recipient',permissions:{...view.permissions,party:'recipient',canConsent:false,canDownload:true,canAcknowledge:true}}
 m.actor=view.binding.representativeUserId;m.org=view.binding.representativeOrganizationId;m.members=[{organizationId:m.org,userId:m.actor}]
 const release={releaseId:randomUUID(),archiveSha256:'d'.repeat(64),seal:'e'.repeat(64)}
 m.download.mockImplementation(async intent=>({verified:true,pending:intent,view,bytes:new Uint8Array([0x50,0x4b,3,4]),release}))
 render(<ExternalPacketPanel {...props()}/>);fireEvent.click(await screen.findByRole('button',{name:'Retrieve verified packet'}))
 expect(await screen.findByRole('link',{name:'Save the verified archive'})).toHaveAttribute('href','blob:controlled-external-packet');expect(created).toHaveBeenCalledTimes(1)
 fireEvent.click(screen.getByRole('checkbox',{name:/I acknowledge receipt of the exact archive/}));fireEvent.click(screen.getByRole('button',{name:'Acknowledge exact receipt'}))
 await waitFor(()=>expect(m.action).toHaveBeenCalledTimes(1))
 expect(m.action.mock.calls[0][0].command).toMatchObject({action:'acknowledge',input:{bindingSha256:view.bindingSha256,releaseId:release.releaseId,archiveSha256:release.archiveSha256,releaseSeal:release.seal,acknowledgeExactPacket:true}})
 expect(revoked).toHaveBeenCalledWith('blob:controlled-external-packet')
})
it('never offers a file or acknowledgement when archive receipt remains unconfirmed',async()=>{
 view={...view,party:'recipient',permissions:{...view.permissions,party:'recipient',canConsent:false,canDownload:true,canAcknowledge:true}}
 m.actor=view.binding.representativeUserId;m.org=view.binding.representativeOrganizationId;m.members=[{organizationId:m.org,userId:m.actor}]
 m.download.mockImplementation(async intent=>({verified:false,pending:{...intent,attempted:true},view:null}))
 render(<ExternalPacketPanel {...props()}/>);fireEvent.click(await screen.findByRole('button',{name:'Retrieve verified packet'}))
 await screen.findByRole('button',{name:'Verify or retry the same intent'})
 expect(screen.queryByRole('link',{name:'Save the verified archive'})).not.toBeInTheDocument();expect(screen.queryByRole('button',{name:'Acknowledge exact receipt'})).not.toBeInTheDocument()
})
