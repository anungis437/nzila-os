// @vitest-environment jsdom
/** Controlled HTTP transport / real browser contracts, not native authority or staged acceptance. */
import { beforeEach, afterEach, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
import { RepresentationView, GroupView } from '@/lib/representation-workflows/client/model'
import {
  RECORD_PAYLOAD_SCHEMAS,
  type RecordKind,
} from '@/lib/representation-workflows/definition-schema'
const m = vi.hoisted(() => ({
  locale: 'en',
  org: '11111111-1111-4111-8111-111111111111',
  fetch: vi.fn(),
}))
vi.mock('next-intl', () => ({ useLocale: () => m.locale }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganizationId: () => m.org,
  useOrganization: () => ({ userMemberships: [{ organizationId: m.org, userId: 'actual-actor-fixture' }] }) }))
// This controlled transport suite does not establish a framework-authenticated browser session.
vi.mock('@nzila/platform-auth/entra/client', () => ({ useAuth: () => ({ userId: 'actual-actor-fixture' }) }))
// Separate child transport/canonical SQL suites prove its admission. This parent
// fixture checks only the exact already-authorized case/org mount.
vi.mock('../external-recipient-console',()=>({ExternalRecipientLinkConsole:(props:{organizationId:string;grievanceId:string})=><div data-testid="external-recipient-mount" data-org={props.organizationId} data-case={props.grievanceId}/>}))
import { RepresentationConsole } from '../representation-console'
const ORG = '11111111-1111-4111-8111-111111111111',
  CASE = 'aaaaaaaa-0000-4000-8000-000000000001',
  ID = 'bbbbbbbb-0000-4000-8000-000000000001'
const envelope = (data: unknown) =>
  new Response(JSON.stringify({ success: true, data: { data } }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
let group: ReturnType<typeof GroupView.parse>,
  representation: ReturnType<typeof RepresentationView.parse>,
  uncertain = false,
  missingReadback = false,
  readStatus = 200,
  directoryStatus = 200
beforeEach(() => {
  vi.clearAllMocks()
  m.locale = 'en'
  m.org = ORG
  uncertain = false
  missingReadback = false
  readStatus = 200
  directoryStatus = 200
  group = GroupView.parse({
    isGroupGrievance: true,
    participants: [],
    readyToFile: false,
    reasons: ['fewer_than_two_consenting_participants'],
    activeParticipants: 0,
    withdrawnParticipants: 0,
    employerPortion: null,
    permissions: { canManage: true },
  })
  representation = RepresentationView.parse({
    records: [],
    approvals: [],
    handoffs: [],
    currentFilingReadiness: { readyToFile: false, reasons: ['group_not_ready_to_file'] },
    permissions: {
      canManage: true,
      canAssemblePacket: true,
      executiveOffice: null,
      canSignHandoff: false,
      approvableRecordIds: [],
      receivableRecordIds: [],
    },
  })
  m.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.startsWith('/api/members'))
      return directoryStatus === 200
        ? new Response(
            JSON.stringify({
              success: true,
              data: {
                members: [{ userId: 'actual-source-member', name: 'Source Member' }],
                total: 1,
              },
            }),
          )
        : new Response(JSON.stringify({ message: 'Directory access denied' }), {
            status: directoryStatus,
          })
    if (!init?.method) {
      if (readStatus !== 200)
        return new Response(JSON.stringify({ message: 'Current representation unavailable' }), {
          status: readStatus,
        })
      return envelope(
        url.endsWith('group-participants')
          ? group
          : url.endsWith('representation-records')
            ? representation
            : [],
      )
    }
    const input = JSON.parse(String(init.body))
    if (url.endsWith('representation-records')) {
      const kind = input.kind as RecordKind
      RECORD_PAYLOAD_SCHEMAS[kind].parse(input.payload)
      if (!missingReadback)
        representation.records.push({
          id: ID,
          record_kind: kind,
          parent_record_id: input.parentRecordId,
          actor_office: null,
          payload: input.payload,
          recorded_by: 'actual-actor-fixture',
          recorded_at: '2026-11-29T15:00:00Z',
        })
      if (uncertain) throw new TypeError('Lost acknowledgement')
      return envelope({ recordId: ID, kind, approvals: [] })
    }
    throw new Error('Unexpected controlled write ' + url)
  })
  vi.stubGlobal('fetch', m.fetch)
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
const mount = () => render(<RepresentationConsole organizationId={ORG} grievanceId={CASE} />)
const ready = () =>
  screen.findByText('Current representation requirements for filing need attention.')
const open = (label: string) => {
  const summary = screen.getByText(label)
  fireEvent.click(summary)
  summary.closest('details')?.setAttribute('open', '')
}
const field = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const writes = () => m.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')
function policy() {
  open('Record a filing, decision or receipt')
  field('Record type', 'policy_filing')
  field('Actual filing or handoff summary', 'Actual documentary policy filing')
  fireEvent.submit(screen.getByRole('button', { name: 'Record this decision' }).closest('form')!)
}
it('renders only formal source routes, actual permission controls and documented staff consent language', async () => {
  mount()
  await ready()
  expect(screen.getByText(/does not sign or consent on their behalf/)).toBeInTheDocument()
  expect(
    screen.queryByRole('option', { name: 'Signed final-level handoff', hidden: true }),
  ).not.toBeInTheDocument()
  expect(
    screen.queryByRole('option', { name: 'Approve a policy filing', hidden: true }),
  ).not.toBeInTheDocument()
  expect(
    m.fetch.mock.calls.every(([url]) => String(url).startsWith(`/api/grievances/${CASE}/`)),
  ).toBe(true)
})
it('posts exact source schema without office/approval fabrication then independently reads actual receipt', async () => {
  mount()
  await ready()
  policy()
  await screen.findByText('Saved and read back from the server.')
  expect(JSON.parse(String(writes()[0][1].body))).toEqual({
    kind: 'policy_filing',
    payload: { routeToFinalLevel: true, summary: 'Actual documentary policy filing' },
    parentRecordId: null,
  })
  expect(screen.getByText(ID)).toBeInTheDocument()
  expect(writes()).toHaveLength(1)
})
it('blocks duplicate writes after lost acknowledgement until read-only reload reconciles actual saved record', async () => {
  uncertain = true
  mount()
  await ready()
  policy()
  await screen.findByRole('alert')
  expect(screen.getByRole('button', { name: 'Record this decision' })).toBeDisabled()
  expect(writes()).toHaveLength(1)
  uncertain = false
  fireEvent.click(screen.getByRole('button', { name: 'Reload representation records' }))
  await screen.findByText('Records reloaded from the server. Review them before continuing.')
  expect(screen.getByText(ID)).toBeInTheDocument()
  expect(writes()).toHaveLength(1)
})
it('requires independent readback even after a syntactically successful write receipt', async () => {
  missingReadback = true
  mount()
  await ready()
  policy()
  await screen.findByRole('alert')
  expect(screen.getByRole('button', { name: 'Record this decision' })).toBeDisabled()
  expect(writes()).toHaveLength(1)
})
it('does not turn private read denial into an empty success', async () => {
  readStatus = 403
  mount()
  expect(await screen.findByRole('alert')).toHaveTextContent('Current representation unavailable')
  expect(screen.queryByText('No representation record is recorded.')).not.toBeInTheDocument()
  expect(screen.queryByText('Record a filing, decision or receipt')).not.toBeInTheDocument()
})
it('retains historical counts separately from actual current filing readiness and signatory permissions', async () => {
  representation.approvals = [
    { recordId: ID, required: 2, approvals: 2, distinctOffices: 2, approved: true },
  ]
  representation.permissions.canManage = false
  group.permissions.canManage = false
  mount()
  await ready()
  expect(screen.getByText(/Historical policy approvals/)).toHaveTextContent('2/2')
  expect(
    screen.getByText(/Current filing readiness is rechecked against live office/),
  ).toBeInTheDocument()
  expect(screen.queryByText('Record a filing, decision or receipt')).not.toBeInTheDocument()
  expect(screen.queryByText('Record a participant’s documented consent')).not.toBeInTheDocument()
})
it('uses real directory identity values and surfaces directory denial without claiming no matches', async () => {
  directoryStatus = 403
  mount()
  await ready()
  const summaries = screen.getAllByText('Find an account in your permitted directory')
  const details = summaries[0].closest('details')!
  details.setAttribute('open', '')
  details.parentElement?.closest('details')?.setAttribute('open', '')
  const buttons = screen.getAllByRole('button', { name: 'Search permitted directory' })
  fireEvent.click(buttons[0])
  expect(await screen.findByRole('alert')).toHaveTextContent('Directory access denied')
  expect(screen.queryByText(/Matching accounts loaded/)).not.toBeInTheDocument()
})
it('localizes staff forms and prevents requests after organization context mismatch', async () => {
  m.locale = 'fr-CA'
  m.org = '22222222-2222-4222-8222-222222222222'
  mount()
  expect(screen.getByRole('alert')).toHaveTextContent('L’organisation a changé')
  expect(m.fetch).not.toHaveBeenCalled()
  cleanup()
  m.org = ORG
  mount()
  await screen.findByText(
    'Les exigences actuelles de représentation pour le dépôt nécessitent une intervention.',
  )
  expect(
    screen.getByText('Consigner le consentement documenté d’un participant'),
  ).toBeInTheDocument()
  expect(screen.getByText(/ne signe ni ne consent en son nom/)).toBeInTheDocument()
})
it('mounts the separate external recipient gate only after authorized internal readback with the exact case and organization',async()=>{
 mount()
 const child=await screen.findByTestId('external-recipient-mount')
 expect(child).toHaveAttribute('data-org',ORG);expect(child).toHaveAttribute('data-case',CASE)
 cleanup();readStatus=403;mount()
 await screen.findByRole('alert')
 expect(screen.queryByTestId('external-recipient-mount')).not.toBeInTheDocument()
})
