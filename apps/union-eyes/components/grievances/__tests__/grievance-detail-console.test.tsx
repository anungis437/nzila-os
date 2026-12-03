// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'
vi.mock('@/components/claims/case-deadlines', () => ({ CaseDeadlines: () => null }))
// The existing H&S mount has its own source/transport cohort; this suite owns only the parent seam.
vi.mock('@/components/health-safety/CaseIncidentPanel', () => ({ CaseIncidentPanel: () => null }))
// Recipient archive transport/context is exercised by its own component suite.
vi.mock('@/components/procedure/received-handoff-archives', () => ({ ReceivedHandoffArchives: () => null }))
import { NextIntlClientProvider } from 'next-intl'
import enCA from '@/messages/en-CA.json'
import frCA from '@/messages/fr-CA.json'
import {
  ErrorCode,
  standardErrorResponse,
  standardSuccessResponse,
} from '@/lib/api/standardized-responses'

const DOCUMENT = '44444444-4444-4444-8444-444444444444',
  VERSION = '55555555-5555-4555-8555-555555555555',
  INTAKE = '66666666-6666-4666-8666-666666666666'
const GRIEVANCE = '33333333-3333-4333-8333-333333333333'
const back = vi.hoisted(() => vi.fn())
const route = vi.hoisted(() => ({ id: '33333333-3333-4333-8333-333333333333', org: 'bound-org' }))
const procedure = vi.hoisted(() => vi.fn())
const representation = vi.hoisted(() => vi.fn())
const identityReview = vi.hoisted(() => vi.fn())
vi.mock('@/components/authority/case-person-review-console', () => ({
  CasePersonReviewConsole: (props: unknown) => { identityReview(props); return null },
}))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganizationId: () => route.org, useOrganization:()=>({userMemberships:[{organizationId:route.org,userId:'canonical-parent-fixture'}]}) }))
vi.mock('@nzila/platform-auth/entra/client',()=>({useAuth:()=>({userId:'controlled-provider-subject'})}))
vi.mock('@/components/procedure/case-procedure-console', () => ({
  CaseProcedureConsole: (props: unknown) => {
    procedure(props)
    return null
  },
}))
vi.mock('@/components/procedure/representation-console', () => ({
  RepresentationConsole: (props: unknown) => {
    representation(props)
    return null
  },
}))

vi.mock('next/navigation', () => ({
  useParams: () => ({ id: route.id }),
  useRouter: () => ({ back }),
}))
vi.mock('@/components/grievances/case-intelligence-panel', () => ({
  CaseIntelligencePanel: () => <div>Internal case intelligence</div>,
}))
vi.mock('@/components/clause-suggestions', () => ({
  ClauseSuggestions: () => <div>Internal clause suggestions</div>,
}))
vi.mock('@/components/steward-recommendations', () => ({
  StewardRecommendations: ({ onAssign }: { onAssign?: (stewardId: string) => void }) => (
    <button type="button" onClick={() => onAssign?.('steward-1')}>
      assign steward
    </button>
  ),
}))

import { GrievanceDetailConsole } from '../grievance-detail-console'

// The shape GET /api/grievances/:id answers with: the grievance row, its events, governed documents, collaborators and the caller's access.
const detail = (overrides: Record<string, unknown> = {}) => ({
  id: GRIEVANCE,
  grievanceNumber: 'GR-2026-014',
  type: 'discipline',
  status: 'filed',
  allowedStatuses:
    overrides.status === 'closed'
      ? []
      : overrides.status === 'acknowledged'
        ? ['investigating']
        : ['acknowledged'],
  priority: 'high',
  title: 'Unjust suspension',
  description: 'The member was suspended without notice.',
  filedDate: '2026-03-02T12:00:00.000Z',
  unionRepId: 'rep-1',
  primaryLroId: 'lro-1',
  employerName: 'Acme Ltd.',
  cbaArticle: 'Article 12',
  events: [
    {
      id: 'e-1',
      eventType: 'status_changed',
      actorUserId: 'rep-1',
      notes: 'Status changed: new → filed',
      createdAt: '2026-03-02T15:30:00.000Z',
    },
  ],
  documents: [],
  governedDocuments: [],
  collaborators: [],
  effectiveAccess: {
    canTransition: true,
    ownerOnly: { canCloseCase: true },
    canViewInternal: true,
    isPrimaryOwner: true,
    isSecondaryCollaborator: false,
    accessRole: 'primary_owner',
    canManageAssignments: true,
    canUploadDocuments: true,
  },
  ...overrides,
})

interface Server {
  get: () => Response;
  status: () => Response;
  documents: () => Response;
  access: () => Response;
  download: () => Response;
}
let server: Server
let current: Record<string, unknown>
const fetchMock = vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
  const method = init?.method ?? 'GET'
  if (url === '/api/documents/intakes' && method === 'POST') {
    const form = init?.body as FormData,
      file = form.get('file') as File
    return standardSuccessResponse({
      intakeId: INTAKE,
      checksum: 'a'.repeat(64),
      size: file.size,
      mimeType: file.type,
      filename: file.name,
      expiresAt: '2026-11-30T12:00:00Z',
    })
  }
  if (/^\/api\/documents\/[^/]+\/download$/.test(url) && method === 'GET') return server.download()
  if (url === `/api/grievances/${route.id}` && method === 'GET') return server.get()
  if (url === `/api/grievances/${GRIEVANCE}/status` && method === 'PATCH') return server.status()
  if (url === `/api/grievances/${GRIEVANCE}/documents` && method === 'POST')
    return server.documents()
  if (url === `/api/grievances/${GRIEVANCE}/access`) return server.access()
  return Response.json({ message: `unexpected ${method} ${url}` }, { status: 404 })
})
const callsTo = (suffix: string, method: string) =>
  fetchMock.mock.calls.filter(
    ([url, init]) => url.endsWith(suffix) && (init?.method ?? 'GET') === method,
  )
const reads = () => callsTo(GRIEVANCE, 'GET')

beforeEach(() => {
  route.id = GRIEVANCE
  route.org = 'bound-org'
  current = detail()
  server = {
    get: () => standardSuccessResponse(current),
    status: () => standardSuccessResponse({ status: 'acknowledged' }),
    documents: () =>
      standardSuccessResponse({
        documentId: DOCUMENT,
        versionId: VERSION,
        grievanceId: GRIEVANCE,
        replay: false,
      }),
    access: () => standardSuccessResponse({ id: 'access-1' }),
    download: () => standardSuccessResponse({ id: DOCUMENT, title: 'Suspension letter', mimeType: 'application/pdf', downloadUrl: `/api/documents/${DOCUMENT}/content?lease=signed` }),
  }
  fetchMock.mockClear()
  back.mockClear()
  procedure.mockClear()
  representation.mockClear()
  identityReview.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('open', vi.fn())
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderConsole(locale: 'en-CA' | 'fr-CA' = 'en-CA') {
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={locale === 'en-CA' ? enCA : frCA}
      timeZone="UTC"
    >
      <GrievanceDetailConsole />
    </NextIntlClientProvider>,
  )
}

const loaded = () => screen.findByRole('heading', { name: 'Unjust suspension' })

it('mounts procedural work only through the explicit formal namespace for an internal reader', async () => {
  renderConsole()
  await loaded()
  expect(procedure).toHaveBeenCalledWith(
    expect.objectContaining({
      caseId: GRIEVANCE,
      caseKind: 'grievance',
      organizationId: 'bound-org',
    }),
  )
  expect(representation).toHaveBeenCalledWith(
    expect.objectContaining({ grievanceId: GRIEVANCE, organizationId: 'bound-org' }),
  )
  expect(identityReview).toHaveBeenCalledWith(
    expect.objectContaining({ caseId: GRIEVANCE, organizationId: 'bound-org' }),
  )
})

it('does not mount private identity proposals for a member-visible formal response', async () => {
  current = detail({ effectiveAccess: { canViewInternal: false, canTransition: false,
    canManageAssignments: false, canUploadDocuments: false, isPrimaryOwner: false,
    ownerOnly: { canCloseCase: false }, isSecondaryCollaborator: false, accessRole: 'member' } })
  renderConsole()
  await loaded()
  expect(identityReview).not.toHaveBeenCalled()
})

describe('GrievanceDetailConsole: loading', () => {
  it('shows the grievance as the route answers with it, with its labels and dates written for the viewer', async () => {
    renderConsole()

    expect(await loaded()).toBeInTheDocument()
    expect(screen.getByText('GR-2026-014')).toBeInTheDocument()
    expect(screen.getByText('Current status: Filed')).toBeInTheDocument()
    expect(screen.getByText('Discipline')).toBeInTheDocument()
    expect(screen.getByText('High')).toBeInTheDocument()
    expect(screen.getByText('Mar 2, 2026')).toBeInTheDocument()
    expect(screen.getByText('Acme Ltd.')).toBeInTheDocument()
    expect(screen.getByText('The member was suspended without notice.')).toBeInTheDocument()
    expect(screen.getByText('status changed')).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/undefined|NaN|Invalid/)
  })

  it.each(['en-CA', 'fr-CA'] as const)(
    'shows represented-member progress without staff tools in %s',
    async (locale) => {
      current = detail({
        status: 'draft',
        primaryLroId: null,
        collaborators: [],
        effectiveAccess: {
          canViewInternal: false,
          isPrimaryOwner: false,
          isSecondaryCollaborator: false,
          accessRole: null,
          canManageAssignments: false,
          canUploadDocuments: false,
        },
      })
      renderConsole(locale)
      expect(await loaded()).toBeInTheDocument()
      expect(document.querySelector('form')).toBeNull()
      expect(document.querySelector('input')).toBeNull()
      expect(screen.queryByText('Internal case intelligence')).toBeNull()
      expect(procedure).not.toHaveBeenCalled()
      expect(representation).not.toHaveBeenCalled()
      expect(screen.queryByText('Internal clause suggestions')).toBeNull()
      expect(screen.queryByRole('button', { name: 'assign steward' })).toBeNull()
      expect(fetchMock.mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(
        true,
      )
    },
  )

  it('says why a grievance could not be loaded, with the route’s own reason and a retry, and never that it was not found unless the route says so', async () => {
    server.get = () =>
      standardErrorResponse(ErrorCode.FORBIDDEN, 'You do not have access to this grievance.')
    renderConsole()

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('The grievance could not be loaded')
    expect(failure).toHaveTextContent('You do not have access to this grievance.')
    expect(document.body.textContent).not.toMatch(/not found/i)

    server.get = () => standardSuccessResponse(current)
    fireEvent.click(within(failure).getByRole('button', { name: 'Retry' }))
    expect(await loaded()).toBeInTheDocument()
  })

  it('shows what the route says for a grievance that does not exist', async () => {
    server.get = () => standardErrorResponse(ErrorCode.NOT_FOUND, 'Grievance not found')
    renderConsole()

    expect(await screen.findByRole('alert')).toHaveTextContent('Grievance not found')
  })

  it('shows a failure, not an empty grievance, for a network error and for a body that is not a grievance', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('connection reset');
    }));
    renderConsole();
    const network = await screen.findByRole('alert');
    expect(network).toHaveTextContent('Something went wrong. Try again.');
    expect(network).not.toHaveTextContent('connection reset');
    cleanup();

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('open', vi.fn());
    server.get = () => standardSuccessResponse({ id: GRIEVANCE, grievanceNumber: 'GR-1', status: 'filed' });
    renderConsole();
    const malformed = await screen.findByRole('alert');
    expect(malformed).toHaveTextContent('Something went wrong. Try again.');
    expect(malformed).not.toHaveTextContent('Unexpected API response');
    expect(screen.queryByText('No events yet')).toBeNull();
  });

  it('says what is not there instead of a blank: no events, no documents, no access assignments, no description', async () => {
    current = detail({ events: [], description: null })
    renderConsole()
    await screen.findByRole('heading', { name: 'Unjust suspension' })

    expect(screen.getByText('No events yet')).toBeInTheDocument()
    expect(screen.getByText('No documents uploaded')).toBeInTheDocument()
    expect(screen.getByText('No secondary access assignments yet.')).toBeInTheDocument()
    expect(screen.getByText('No description was recorded.')).toBeInTheDocument()
  })
})

describe('GrievanceDetailConsole: the status', () => {
  const statusButtons = () =>
    screen.queryAllByRole('button', { name: /^Move to / }).map((button) => button.textContent)

  it('offers only the changes the server’s lifecycle rules allow, in the database’s own statuses', async () => {
    renderConsole()
    await loaded()

    expect(statusButtons()).toEqual(['Move to Acknowledged'])
    // The older screen offered statuses the database does not have, which the route refuses every time.
    expect(document.body.textContent).not.toMatch(/→ (triage|investigation|negotiation|resolved)/)
  })

  it('does not infer actions when the server projection is missing', async () => {
    current = detail({ allowedStatuses: undefined })
    renderConsole()
    await loaded()
    expect(statusButtons()).toEqual([])
  })

  it('offers closure only when the server advertises it for the current case', async () => {
    current = detail({ status: 'settled', allowedStatuses: ['closed'] })
    renderConsole()
    await loaded()
    expect(statusButtons()).toEqual(['Move to Closed'])
  })

  it('sends the chosen status with the note, reads the grievance again, and clears the note', async () => {
    renderConsole()
    await loaded()
    fireEvent.change(screen.getByRole('textbox', { name: 'Transition note' }), {
      target: { value: 'Reviewed with the member' },
    })
    current = detail({ status: 'acknowledged' })

    fireEvent.click(screen.getByRole('button', { name: 'Move to Acknowledged' }))

    expect(await screen.findByText('Current status: Acknowledged')).toBeInTheDocument()
    expect(JSON.parse(String(callsTo('/status', 'PATCH')[0][1]?.body))).toEqual({
      status: 'acknowledged',
      notes: 'Reviewed with the member',
    })
    expect(reads()).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Move to Investigating' })).toBeInTheDocument()
  })

  it('leaves the note out when there is none, so the server records its own', async () => {
    renderConsole()
    await loaded()

    fireEvent.click(screen.getByRole('button', { name: 'Move to Acknowledged' }))

    await waitFor(() => expect(callsTo('/status', 'PATCH')).toHaveLength(1))
    expect(JSON.parse(String(callsTo('/status', 'PATCH')[0][1]?.body))).toEqual({
      status: 'acknowledged',
    })
  })

  it('shows the reason the server refuses with, and changes nothing on screen', async () => {
    server.status = () =>
      standardErrorResponse(
        ErrorCode.FORBIDDEN,
        'You do not have authority to change the status of this matter',
      )
    renderConsole()
    await loaded()

    fireEvent.click(screen.getByRole('button', { name: 'Move to Acknowledged' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'You do not have authority to change the status of this matter',
    )
    expect(screen.getByText('Current status: Filed')).toBeInTheDocument()
    expect(reads()).toHaveLength(1)
  })

  it('shows a network error, not nothing', async () => {
    renderConsole()
    await loaded()
    server.status = () => {
      throw new Error('connection reset')
    }

    fireEvent.click(screen.getByRole('button', { name: 'Move to Acknowledged' }))

    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('The status could not be changed');
    expect(failure).not.toHaveTextContent('connection reset');
  });

  it('offers nothing to someone with no authority over the matter, and says why', async () => {
    current = detail({
      effectiveAccess: {
        canViewInternal: true,
        isPrimaryOwner: false,
        isSecondaryCollaborator: true,
        accessRole: 'reviewer',
        canManageAssignments: false,
        canUploadDocuments: false,
      },
    })
    renderConsole()
    await loaded()

    expect(statusButtons()).toEqual([])
    expect(
      screen.getByText(
        'Only the representative responsible for this grievance can change its status.',
      ),
    ).toBeInTheDocument()
  })

  it('says there is no change to make from a status the rules do not leave', async () => {
    current = detail({ status: 'closed' })
    renderConsole()
    await loaded()

    expect(statusButtons()).toEqual([])
    expect(screen.getByText('No status change is available from this status.')).toBeInTheDocument()
  })

  it('says so when the grievance cannot be read again after a change the server accepted, instead of showing the old one as current', async () => {
    renderConsole()
    await loaded()
    server.get = () => standardErrorResponse(ErrorCode.INTERNAL_ERROR, 'Database unavailable')

    fireEvent.click(screen.getByRole('button', { name: 'Move to Acknowledged' }))

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('The grievance could not be refreshed');
    expect(notice).toHaveTextContent('What is shown may be out of date.');
    expect(notice).toHaveTextContent('The service is temporarily unavailable. Try again shortly.');
    expect(notice).not.toHaveTextContent('Database unavailable');

    server.get = () => standardSuccessResponse(detail({ status: 'acknowledged' }))
    fireEvent.click(within(notice).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('Current status: Acknowledged')).toBeInTheDocument()
    expect(screen.queryByText('The grievance could not be refreshed')).toBeNull()
  })
})

describe('GrievanceDetailConsole: actual file admission and receipt recovery', () => {
  const file = (name = 'suspension.pdf', type = 'application/pdf') =>
    new File(['synthetic fixture bytes'], name, { type })
  const fill = (selected = file()) => {
    fireEvent.change(screen.getByRole('textbox', { name: 'Document title' }), {
      target: { value: 'Suspension letter' },
    })
    fireEvent.change(screen.getByLabelText('Evidence file (up to 10 MB)'), {
      target: { files: [selected] },
    })
  }
  const submit = () =>
    fireEvent.submit(screen.getByRole('button', { name: 'Add governed document' }).closest('form')!)
  const receipt = (replay = false) =>
    standardSuccessResponse({
      documentId: DOCUMENT,
      versionId: VERSION,
      grievanceId: GRIEVANCE,
      replay,
    })
  const visible = () =>
    detail({
      governedDocuments: [
        {
          id: DOCUMENT,
          title: 'Suspension letter',
          filename: 'suspension.pdf',
          fileUrl: '/api/documents/' + DOCUMENT + '/download',
          documentType: 'evidence',
          privacyLabel: 'team_confidential',
          createdAt: '2026-03-05T12:00:00.000Z',
        },
      ],
    })
  it('offers a real file and explains same-receipt recovery rather than URL registration', async () => {
    renderConsole()
    await loaded()
    expect(screen.getByLabelText('Evidence file (up to 10 MB)')).toHaveAttribute('type', 'file')
    expect(screen.queryByRole('textbox', { name: 'File URL (https://…)' })).toBeNull()
    expect(screen.getByText(/Its bytes and your case authority are checked/)).toBeInTheDocument()
  })
  it('stages the file bound to the formal case then sends only server receipt and actual metadata', async () => {
    renderConsole()
    await loaded()
    fill()
    submit()
    await waitFor(() => expect(callsTo('/documents', 'POST')).toHaveLength(1))
    const stage = callsTo('/intakes', 'POST')[0][1]!.body as FormData
    expect(stage.get('operation')).toBe('create_document')
    expect(stage.get('grievanceId')).toBe(GRIEVANCE)
    expect(stage.get('caseId')).toBeNull()
    expect(stage.get('file')).toBeInstanceOf(File)
    expect(JSON.parse(String(callsTo('/documents', 'POST')[0][1]?.body))).toEqual({
      intakeId: INTAKE,
      title: 'Suspension letter',
      documentType: 'evidence',
      privacyLabel: 'team_confidential',
    })
  })
  it('rejects an unsupported selected type before staging rather than guessing from filename', async () => {
    renderConsole()
    await loaded()
    fill(file('looks.pdf', 'application/unknown'))
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a supported')
    expect(callsTo('/intakes', 'POST')).toHaveLength(0)
    expect(callsTo('/documents', 'POST')).toHaveLength(0)
  })
  it('marks success only after the accepted canonical id is independently read back', async () => {
    renderConsole()
    await loaded()
    fill()
    current = visible()
    submit()
    expect(await screen.findByText('The document was added to this grievance.')).toBeInTheDocument()
    expect(reads()).toHaveLength(2)
    expect(screen.getByRole('textbox', { name: 'Document title' })).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Download Suspension letter' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Suspension letter' })).toBeNull()
    expect(screen.getByText('Team confidential', { selector: 'span' })).toBeInTheDocument()
  })
  it('retains the same receipt after lost acknowledgement and never stages the file again on retry', async () => {
    renderConsole()
    await loaded()
    fill()
    server.documents = () => {
      current = visible()
      throw new Error('lost acknowledgement')
    }
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('save response was interrupted')
    expect(screen.getByLabelText('Evidence file (up to 10 MB)')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add governed document' })).toBeDisabled()
    const firstBody = String(callsTo('/documents', 'POST')[0][1]?.body)
    server.documents = () => receipt(true)
    fireEvent.click(screen.getByRole('button', { name: 'Retry the saved upload receipt' }))
    await screen.findByText('The document was added to this grievance.')
    expect(callsTo('/intakes', 'POST')).toHaveLength(1)
    expect(callsTo('/documents', 'POST')).toHaveLength(2)
    expect(String(callsTo('/documents', 'POST')[1][1]?.body)).toBe(firstBody)
  })
  it('retains accepted receipt on withheld/missing independent readback and reports no success', async () => {
    renderConsole()
    await loaded()
    fill()
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('save receipt was accepted')
    expect(screen.queryByText('The document was added to this grievance.')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Retry the saved upload receipt' }),
    ).toBeInTheDocument()
    expect(callsTo('/intakes', 'POST')).toHaveLength(1)
  })
  it('keeps the server refusal visible and does not claim the document was added', async () => {
    server.documents = () =>
      standardErrorResponse(
        ErrorCode.FORBIDDEN,
        'You do not have permission to upload documents to this case',
      )
    renderConsole()
    await loaded()
    fill()
    submit()
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission')
    expect(screen.queryByText('The document was added to this grievance.')).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Document title' })).toHaveValue('Suspension letter')
  })
  it('downloads by canonical id through an authorized link and never opens the stored URL', async () => {
    current = visible()
    renderConsole()
    await loaded()
    fireEvent.click(screen.getByRole('button', { name: 'Download Suspension letter' }))
    await waitFor(() =>
      expect(window.open).toHaveBeenCalledWith(
        `/api/documents/${DOCUMENT}/content?lease=signed`,
        '_blank',
        'noopener,noreferrer',
      ),
    )
    expect(callsTo('/download', 'GET')).toHaveLength(1)
  })
  it('does not make a link from an untrusted stored address', async () => {
    current = detail({
      governedDocuments: [
        {
          id: 'doc-9',
          title: 'Old record',
          filename: null,
          fileUrl: 'javascript:alert(1)',
          documentType: 'evidence',
          privacyLabel: 'privileged',
          createdAt: '2026-03-05T12:00:00.000Z',
        },
      ],
    })
    renderConsole()
    await loaded()
    expect(screen.getByText('Old record')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Old record' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Download Old record' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('No file was opened')
    expect(window.open).not.toHaveBeenCalled()
  })
  it('discards the old pending receipt when the route identity changes without reposting or restaging', async () => {
    const rendered = renderConsole()
    await loaded()
    fill()
    server.documents = () => {
      throw new Error('lost acknowledgement')
    }
    submit()
    await screen.findByRole('button', { name: 'Retry the saved upload receipt' })
    route.id = '99999999-9999-4999-8999-999999999999'
    current = detail({ id: route.id })
    rendered.rerender(
      <NextIntlClientProvider locale="en-CA" messages={enCA} timeZone="UTC">
        <GrievanceDetailConsole />
      </NextIntlClientProvider>,
    )
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Retry the saved upload receipt' })).toBeNull(),
    )
    await loaded()
    expect(screen.getByRole('textbox', { name: 'Document title' })).toHaveValue('')
    expect(callsTo('/intakes', 'POST')).toHaveLength(1)
    expect(callsTo('/documents', 'POST')).toHaveLength(1)
  })
  it('renders actual file and receipt labels in French', async () => {
    renderConsole('fr-CA')
    await loaded()
    expect(screen.getByLabelText('Fichier de preuve (maximum 10 Mo)')).toHaveAttribute(
      'type',
      'file',
    )
    expect(screen.getByText(/Sélectionnez un fichier/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'File URL (https://…)' })).toBeNull()
  })

  const withDocument = () => {
    current = detail({
      governedDocuments: [
        { id: '99999999-9999-4999-8999-999999999999', title: 'Old record', filename: null, documentType: 'evidence', privacyLabel: 'privileged', createdAt: '2026-03-05T12:00:00.000Z' },
      ],
    });
  };

  it('opens a document through its audited, time-limited link and never shows a stored address', async () => {
    withDocument();
    server.download = () => standardSuccessResponse({ id: '99999999-9999-4999-8999-999999999999', title: 'Old record', mimeType: 'application/pdf', downloadUrl: '/api/documents/99999999-9999-4999-8999-999999999999/content?lease=signed' });
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderConsole();
    await loaded();

    expect(screen.getByText('Privileged', { selector: 'span' })).toBeInTheDocument();
    expect(document.body.innerHTML).not.toMatch(/https?:\/\/storage/);
    fireEvent.click(screen.getByRole('button', { name: 'Download Old record' }));

    await waitFor(() => expect(open).toHaveBeenCalledWith('/api/documents/99999999-9999-4999-8999-999999999999/content?lease=signed', '_blank', 'noopener,noreferrer'));
    expect(callsTo('/api/documents/99999999-9999-4999-8999-999999999999/download', 'GET')).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says in English and French that a refused document did not open, and opens nothing', async () => {
    withDocument();
    server.download = () => standardErrorResponse(ErrorCode.FORBIDDEN, 'You do not have access to this document');
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderConsole();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Download Old record' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission to open this document.');
    cleanup();

    renderConsole('fr-CA');
    await screen.findByRole('heading', { name: 'Unjust suspension' });
    fireEvent.click(screen.getByRole('button', { name: 'Télécharger Old record' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Vous n’avez pas l’autorisation d’ouvrir ce document.');
    expect(open).not.toHaveBeenCalled();
  });

  it('keeps a storage or lost-connection failure in controlled wording and lets the person try again', async () => {
    withDocument();
    server.download = () => standardErrorResponse(ErrorCode.EXTERNAL_SERVICE_ERROR, 'Document storage is unavailable');
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderConsole();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Download Old record' }));
    const failure = await screen.findByRole('alert');
    expect(failure.textContent).not.toMatch(/Document storage is unavailable|lease|https?:/);
    server.download = () => standardSuccessResponse({ id: '99999999-9999-4999-8999-999999999999', title: 'Old record', mimeType: 'application/pdf', downloadUrl: '/api/documents/99999999-9999-4999-8999-999999999999/content?lease=again' });
    fireEvent.click(screen.getByRole('button', { name: 'Download Old record' }));
    await waitFor(() => expect(open).toHaveBeenCalledWith('/api/documents/99999999-9999-4999-8999-999999999999/content?lease=again', '_blank', 'noopener,noreferrer'));
  });
})

describe('GrievanceDetailConsole: access for other representatives', () => {
  const withCollaborator = (overrides: Record<string, unknown> = {}) => ({
    id: 'access-1',
    userId: 'user-77',
    accessRole: 'reviewer',
    status: 'active',
    expiresAt: '2026-04-01T12:00:00.000Z',
    ...overrides,
  })

  it('lists who has access, with the role and status in words and when it ends', async () => {
    current = detail({ collaborators: [withCollaborator()] })
    renderConsole()
    await loaded()

    expect(screen.getByText('user-77')).toBeInTheDocument()
    expect(screen.getByText('Reviewer', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('Active', { selector: 'span' })).toBeInTheDocument()
    expect(screen.getByText('expires Apr 1, 2026')).toBeInTheDocument()
    expect(screen.getByText(/Primary ownership remains with lro-1\./)).toBeInTheDocument()
  })

  it('shows the server’s reason when access cannot be granted, and keeps what was typed', async () => {
    server.access = () =>
      standardErrorResponse(ErrorCode.FORBIDDEN, 'Only the primary representative can grant access')
    renderConsole()
    await loaded()
    fireEvent.change(screen.getByRole('textbox', { name: 'Collaborator user ID' }), {
      target: { value: 'user-88' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Grant collaborator access' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Only the primary representative can grant access',
    )
    expect(screen.getByRole('textbox', { name: 'Collaborator user ID' })).toHaveValue('user-88')
  })

  it('grants access for a reviewer for thirty days, which it says, and reads the grievance again', async () => {
    renderConsole()
    await loaded()
    expect(screen.getByText(/expires after 30 days/)).toBeInTheDocument()
    fireEvent.change(screen.getByRole('textbox', { name: 'Collaborator user ID' }), {
      target: { value: 'user-88' },
    })

    fireEvent.click(screen.getByRole('button', { name: 'Grant collaborator access' }))

    await waitFor(() => expect(reads()).toHaveLength(2))
    const body = JSON.parse(String(callsTo('/access', 'POST')[0][1]?.body)) as Record<
      string,
      unknown
    >
    expect(body).toMatchObject({
      userId: 'user-88',
      accessRole: 'reviewer',
      canUploadDocuments: false,
      canViewPrivateDocuments: false,
    })
    expect(Date.parse(String(body.expiresAt)) - Date.now()).toBeGreaterThan(29 * 86_400_000)
    expect(screen.getByRole('textbox', { name: 'Collaborator user ID' })).toHaveValue('')
  })

  it('shows the server’s reason when access cannot be revoked, in place of a general message', async () => {
    current = detail({ collaborators: [withCollaborator()] })
    server.access = () =>
      standardErrorResponse(ErrorCode.NOT_FOUND, 'The access assignment no longer exists')
    renderConsole()
    await loaded()

    fireEvent.click(screen.getByRole('button', { name: 'Revoke' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The access assignment no longer exists',
    )
  })

  it('offers neither the grant form nor a revoke to someone who may not manage access', async () => {
    current = detail({
      collaborators: [withCollaborator()],
      effectiveAccess: {
        canViewInternal: true,
        isPrimaryOwner: false,
        isSecondaryCollaborator: true,
        accessRole: 'secondary_lro',
        canTransition: true,
        canManageAssignments: false,
        canUploadDocuments: true,
      },
    })
    renderConsole()
    await loaded()

    expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Grant collaborator access' })).toBeNull()
  })
})

describe('GrievanceDetailConsole: steward assignment', () => {
  it('reads the grievance again when a steward is assigned from the recommendations, and says so if that fails', async () => {
    renderConsole()
    await loaded()

    fireEvent.click(screen.getByRole('button', { name: 'assign steward' }))
    await waitFor(() => expect(reads()).toHaveLength(2))

    server.get = () => standardErrorResponse(ErrorCode.INTERNAL_ERROR, 'Database unavailable');
    fireEvent.click(screen.getByRole('button', { name: 'assign steward' }));
    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('The service is temporarily unavailable. Try again shortly.');
    expect(failure).not.toHaveTextContent('Database unavailable');
  });
});

describe('GrievanceDetailConsole: French', () => {
  it('writes the screen, the statuses and the dates in French', async () => {
    renderConsole('fr-CA')

    expect(await screen.findByRole('heading', { name: 'Unjust suspension' })).toBeInTheDocument()
    expect(screen.getByText('Statut actuel : Déposé')).toBeInTheDocument()
    expect(
      screen.getByRole('button', { name: 'Passer à « Accusé de réception »' }),
    ).toBeInTheDocument()
    expect(screen.getByText('Mesure disciplinaire')).toBeInTheDocument()
    expect(screen.getByText('2 mars 2026')).toBeInTheDocument()
    expect(screen.getByText('Aucun document téléversé')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ajouter un document encadré' })).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(
      /Case Details|Governed Documents|Event Timeline|Move to|Current status/,
    )
  })

  it('says a refused document in French, with the server’s reason', async () => {
    server.documents = () => standardErrorResponse(ErrorCode.FORBIDDEN, 'Permission refusée')
    renderConsole('fr-CA')
    await screen.findByRole('heading', { name: 'Unjust suspension' })
    fireEvent.change(screen.getByRole('textbox', { name: 'Titre du document' }), {
      target: { value: 'Lettre' },
    })
    fireEvent.change(screen.getByLabelText('Fichier de preuve (maximum 10 Mo)'), {
      target: { files: [new File(['synthetic'], 'lettre.pdf', { type: 'application/pdf' })] },
    })

    fireEvent.submit(
      screen.getByRole('button', { name: 'Ajouter un document encadré' }).closest('form')!,
    )

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Le document n’a pas pu être ajouté.')
    expect(failure).toHaveTextContent('Permission refusée')
  })

  it('says a refused load in French, with a retry', async () => {
    server.get = () => standardErrorResponse(ErrorCode.FORBIDDEN, 'Interdit')
    renderConsole('fr-CA')

    const failure = await screen.findByRole('alert')
    expect(failure).toHaveTextContent('Le grief n’a pas pu être chargé')
    expect(within(failure).getByRole('button', { name: 'Réessayer' })).toBeInTheDocument()
  })

  it('says a failed load in French, with a retry', async () => {
    server.get = () => standardErrorResponse(ErrorCode.INTERNAL_ERROR, 'Database unavailable');
    renderConsole('fr-CA');

    const failure = await screen.findByRole('alert');
    expect(failure).toHaveTextContent('Le grief n’a pas pu être chargé');
    expect(failure).toHaveTextContent('Le service est momentanément indisponible. Réessayez sous peu.');
    expect(failure).not.toHaveTextContent(/Database|HTTP/);
    expect(within(failure).getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });
});

describe('GrievanceDetailConsole: the way back', () => {
  it('names the back control and goes back', async () => {
    renderConsole()
    await loaded()

    fireEvent.click(screen.getByRole('button', { name: 'Back' }))

    expect(back).toHaveBeenCalledTimes(1)
  })
})
