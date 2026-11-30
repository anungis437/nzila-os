// @vitest-environment jsdom
/** Actual adjacent case mounts with controlled auth/HTTP only, no served disclosure proof. */
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import {cleanup,render,screen} from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import {NextIntlClientProvider} from 'next-intl'
import en from '@/messages/en-CA.json'
import fr from '@/messages/fr-CA.json'
const auth=vi.hoisted(()=>({subject:'provider-A' as string|null,actor:'canonical-A' as string|null}))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:auth.subject})}))
vi.mock('@/lib/hooks/use-organization',()=>({useOrganizationId:()=> '11111111-1111-4111-8111-111111111111',useOrganization:()=>({userMemberships:auth.actor?[{organizationId:'11111111-1111-4111-8111-111111111111',userId:auth.actor}]:[]})}))
import {CaseDeadlines} from '../../claims/case-deadlines'
import {CaseIncidentPanel} from '../../health-safety/CaseIncidentPanel'
import {CaseCommitteeContextPanel} from '../../health-safety/CaseCommitteeContextPanel'
const request=vi.fn(),ORG='11111111-1111-4111-8111-111111111111',CASE='aaaaaaaa-0000-4000-8000-000000000001',marker='SENSITIVE_OLD_CASE_CONTEXT'
const props={organizationId:ORG,caseId:CASE,caseKind:'claim' as const}
const families=[
 {name:'case deadlines',element:()=> <CaseDeadlines caseId={CASE}/>},
 {name:'case incident host',element:()=> <CaseIncidentPanel {...props}/>},
 {name:'committee restricted-case context',element:()=> <CaseCommitteeContextPanel {...props}/>},
]
beforeEach(()=>{auth.subject='provider-A';auth.actor='canonical-A';request.mockReset();vi.stubGlobal('fetch',request)})
afterEach(()=>{cleanup();vi.unstubAllGlobals()})
describe('adjacent sensitive case authentication epoch boundary',()=>{
 for(const family of families)for(const locale of ['en-CA','fr-CA'] as const)for(const change of ['provider change','logout','canonical actor change'] as const)it(`${family.name} removes loaded state on ${change} at unchanged tenant and case in ${locale}`,async()=>{
  request.mockImplementation(async(url:string)=>{
   if(url.includes('/deadlines'))return Response.json({caseId:CASE,sourceKind:'claim',deadlines:[{id:'bbbbbbbb-0000-4000-8000-000000000001',title:marker,dueAt:'2026-12-15T15:00:00Z',dueDay:'2026-12-15',status:'pending',version:'1',canManage:false,reminderHoldReason:null}],canManage:false,timeZone:'America/Toronto',remindersAvailable:false,truncated:false})
   if(url.includes('/case-options'))return Response.json({success:true,data:{scope:'current_restricted_case_handling_authority',eligible:true}})
   return Response.json({success:true,data:{scope:'source_context_filter_only',data:[{id:'context-id',organizationId:ORG,committeeId:'committee-id',claimId:CASE,grievanceId:null,sourceInstrument:marker,status:'reviewed',version:2}],committees:[]}})
  })
  const element=()=> <NextIntlClientProvider locale={locale} messages={locale==='fr-CA'?fr:en} timeZone="UTC">{family.element()}</NextIntlClientProvider>
  const view=render(element());await screen.findByText(new RegExp(marker));request.mockImplementation(()=>new Promise(()=>{}));if(change==='logout')auth.subject=null;else if(change==='canonical actor change')auth.actor='canonical-B';else auth.subject='provider-B'
  view.rerender(element());expect(screen.queryByText(new RegExp(marker))).not.toBeInTheDocument()
 })
})
