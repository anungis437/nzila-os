// @vitest-environment jsdom
/** Real consoles with controlled auth hooks/HTTP; no served access-control or database claim. */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {cleanup,render,screen,waitFor} from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import {NextIntlClientProvider} from 'next-intl'
import en from '@/messages/en-CA.json'
import fr from '@/messages/fr-CA.json'
import {caseRecord,CASE_ID,ORG} from './case-fixtures'
import {source,rule,calendar,envelope} from './admin-fixtures'
const auth=vi.hoisted(()=>({subject:'provider-A' as string|null,actor:'canonical-A' as string|null,org:'11111111-1111-4111-8111-111111111111',fetch:vi.fn()}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:auth.subject})}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=>auth.org,useOrganization:()=>({userMemberships:auth.actor?[{organizationId:auth.org,userId:auth.actor}]:[]})}))
vi.mock('next/navigation',()=>({useParams:()=>({id:'aaaaaaaa-0000-4000-8000-000000000001'}),useRouter:()=>({back:vi.fn()})}))
vi.mock('../external-recipient-console',()=>({ExternalRecipientLinkConsole:()=>null}))
vi.mock('@/components/claims/case-deadlines',()=>({CaseDeadlines:()=>null}))
vi.mock('@/components/health-safety/CaseIncidentPanel',()=>({CaseIncidentPanel:()=>null}))
vi.mock('@/components/procedure/received-handoff-archives',()=>({ReceivedHandoffArchives:()=>null}))
vi.mock('@/components/authority/case-person-review-console',()=>({CasePersonReviewConsole:()=>null}))
vi.mock('@/components/grievances/case-intelligence-panel',()=>({CaseIntelligencePanel:()=>null}))
vi.mock('@/components/steward-recommendations',()=>({StewardRecommendations:()=>null}))
vi.mock('@/components/clause-suggestions',()=>({ClauseSuggestions:()=>null}))
import {CaseProcedureConsole} from '../case-procedure-console'
import {RuleAdministrationConsole} from '../rule-administration-console'
import {RepresentationConsole} from '../representation-console'
import {GrievanceDetailConsole} from '../../grievances/grievance-detail-console'
const marker='SENSITIVE_OLD_SUBJECT_SNAPSHOT'
const detail=()=>({id:CASE_ID,grievanceNumber:'QA-SCOPE',type:'discipline',status:'filed',allowedStatuses:[],priority:'high',title:marker,description:'Controlled synthetic case narrative',filedDate:'2026-03-02T12:00:00Z',unionRepId:null,primaryLroId:null,employerName:null,cbaArticle:null,events:[],documents:[],governedDocuments:[],collaborators:[],effectiveAccess:{canTransition:false,ownerOnly:{canCloseCase:false},canViewInternal:false,isPrimaryOwner:false,isSecondaryCollaborator:false,accessRole:'member',canManageAssignments:false,canUploadDocuments:false}})
const group=()=>({isGroupGrievance:true,participants:[{id:'bbbbbbbb-0000-4000-8000-000000000001',member_user_id:marker,employer_portion_ref:'qa',consent_form:'written_signature',consent_evidence_ref:'qa',consented_at:'2026-01-01',withdrawn_at:null,withdrawal_reason:null}],readyToFile:false,reasons:[],activeParticipants:1,withdrawnParticipants:0,employerPortion:'qa',permissions:{canManage:false}})
const representation=()=>({records:[],approvals:[],handoffs:[],currentFilingReadiness:{readyToFile:false,reasons:[]},permissions:{canManage:false,canAssemblePacket:false,executiveOffice:null,canSignHandoff:false,approvableRecordIds:[],receivableRecordIds:[]}})
beforeEach(()=>{auth.subject='provider-A';auth.actor='canonical-A';auth.org=ORG;auth.fetch.mockReset();vi.stubGlobal('fetch',auth.fetch)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
const families=[
 {name:'case procedure workspace',element:()=> <CaseProcedureConsole organizationId={ORG} caseId={CASE_ID} caseKind="claim"/>},
 {name:'case procedure initial access probe',element:()=> <CaseProcedureConsole organizationId={ORG} caseId={CASE_ID} caseKind="claim" initialAccessProbe/>},
 {name:'procedural rule administration',element:()=> <RuleAdministrationConsole organizationId={ORG} userId="canonical-A" canDraft={false} canAdopt={false}/>},
 {name:'formal representation workspace',element:()=> <RepresentationConsole organizationId={ORG} grievanceId={CASE_ID}/>},
 {name:'formal grievance detail',element:()=> <GrievanceDetailConsole/>},
]
describe('sensitive console authentication epoch boundary',()=>{
 for(const family of families)for(const locale of ['en-CA','fr-CA'] as const)for(const change of ['provider change','logout','canonical actor change'] as const)it(`${family.name} removes loaded sensitive state on ${change} at unchanged tenant and case in ${locale}`,async()=>{
  auth.fetch.mockImplementation(async(url:string)=>{
   const record=caseRecord();record.binding.employer_ref=marker;record.permissions.canManage=false;record.permissions.canReadRuleLibrary=false
   if(url.endsWith('/group-participants'))return envelope(group())
   if(url.endsWith('/representation-records'))return envelope(representation())
   if(url.endsWith('/handoff-packets'))return envelope([])
   if(url==='/api/procedural-rules/sources')return envelope([{...source,title:marker}])
   if(url==='/api/procedural-rules/rule-sets')return envelope([rule()])
   if(url==='/api/procedural-rules/holiday-calendars')return envelope([calendar])
   if(url.startsWith('/api/grievances/'))return Response.json({success:true,data:detail()})
   return envelope(record)
  })
  const element=()=> <NextIntlClientProvider locale={locale} messages={locale==='fr-CA'?fr:en} timeZone="UTC">{family.element()}</NextIntlClientProvider>
  const view=render(element());await screen.findByText(new RegExp(marker));const oldRequests=auth.fetch.mock.calls.length
  auth.fetch.mockImplementation(()=>new Promise(()=>{}));if(change==='logout')auth.subject=null;else if(change==='canonical actor change')auth.actor='canonical-B';else auth.subject='provider-B'
  view.rerender(element())
  expect(screen.queryByText(new RegExp(marker))).not.toBeInTheDocument()
  if(change==='provider change')await waitFor(()=>expect(auth.fetch.mock.calls.length).toBeGreaterThan(oldRequests))
 })
})
