// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { DocumentsConsole } from './documents-console'

const DOC = '11111111-1111-4111-8111-111111111111'
const language = vi.hoisted(() => ({ locale: 'en' }))

vi.mock('next-intl', () => ({
  useLocale: () => language.locale,
  useTranslations: () => (key: string) => key,
}))

vi.mock('@/lib/hooks/use-organization', () => ({
  useOrganizationId: () => 'org-1',
}))

const DOC_2 = '22222222-2222-4222-8222-222222222222'

vi.mock('@/components/documents/document-library-browser', () => ({
  DocumentLibraryBrowser: ({
    onDownload,
    onSelectionChange,
  }: {
    onDownload?: (item: { id: string }) => void
    onSelectionChange?: (items: Array<{ id: string; name: string }>) => void
  }) => (
    <div>
      <button type="button" onClick={() => onDownload?.({ id: DOC })}>
        library-download
      </button>
      <button
        type="button"
        onClick={() =>
          onSelectionChange?.([
            { id: DOC, name: 'Case note' },
            { id: DOC_2, name: 'Second note' },
          ])
        }
      >
        select-two
      </button>
    </div>
  ),
}))

vi.mock('@/components/documents/document-bulk-operations', () => ({
  DocumentBulkOperations: ({
    onBulkShare,
    onBulkDownload,
  }: {
    onBulkShare?: (permission: string) => void
    onBulkDownload?: () => void
  }) => (
    <div>
      <button type="button" onClick={() => onBulkShare?.('view')}>
        share-probe
      </button>
      <button type="button" onClick={() => onBulkDownload?.()}>
        bulk-download-probe
      </button>
    </div>
  ),
}))

const retentionProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }))

vi.mock('@/components/documents/document-retention-policy', () => ({
  DocumentRetentionPolicy: (props: Record<string, unknown>) => {
    retentionProps.last = props
    return <div data-testid="retention-probe">{String(props.unavailableNotice ?? '')}</div>
  },
}))

vi.mock('@/components/documents/document-version-control', () => ({
  DocumentVersionControl: () => null,
}))
vi.mock('@/components/documents/document-template-manager', () => ({
  DocumentTemplateManager: () => null,
}))
vi.mock('@/components/documents/document-search-advanced', () => ({
  DocumentSearchAdvanced: () => null,
}))
vi.mock('@/components/documents/ocr-upload', () => ({
  OCRUpload: () => null,
}))

const listBody = {
  success: true,
  data: [
    {
      id: DOC,
      title: 'Case note',
      fileUrl: 'https://secret.example/raw.pdf',
      privacyLabel: 'privileged',
      documentType: 'evidence',
    },
  ],
}

function installFetch(uploadStatus = 403) {
  let staged: File | null = null,
    created: Record<string, unknown> | null = null
  const intakeId = '66666666-6666-4666-8666-666666666666',
    versionId = '77777777-7777-4777-8777-777777777777'
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.includes('/download')) {
      return new Response(
        JSON.stringify({
          success: true,
          data: { downloadUrl: 'https://storage.example/signed.pdf' },
        }),
        { status: 200 },
      )
    }
    if (url === '/api/documents/intakes' && method === 'POST') {
      staged = (init?.body as FormData).get('file') as File
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            intakeId,
            checksum: 'a'.repeat(64),
            size: staged.size,
            mimeType: staged.type,
            filename: staged.name,
            expiresAt: '2026-11-30T12:00:00Z',
          },
        }),
        { status: 201 },
      )
    }
    if (method === 'POST') {
      if (uploadStatus < 200 || uploadStatus >= 300)
        return new Response(JSON.stringify({ code: 'FORBIDDEN' }), { status: uploadStatus })
      const payload = JSON.parse(String(init?.body))
      created = { ...payload, id: DOC, versionId, fileSize: staged?.size }
      return new Response(JSON.stringify({ success: true, data: created }), {
        status: uploadStatus,
      })
    }
    if (url === `/api/documents/repository/${DOC}` && created)
      return new Response(
        JSON.stringify({
          success: true,
          data: {
            ...created,
            versions: [
              {
                id: versionId,
                versionNo: 1,
                contentHash: 'a'.repeat(64),
                uploadedAt: '2026-11-30T00:00:00Z',
              },
            ],
          },
        }),
      )
    if (method === 'PATCH') {
      return new Response(JSON.stringify({ success: true }), { status: 200 })
    }
    return new Response(JSON.stringify(listBody), { status: 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('open', vi.fn())
  return fetchMock
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  language.locale = 'en'
})

describe('documents console canonical journey', () => {
  it('retries an uncertain version save with the same receipt and does not upload the file again', async () => {
    const intakeId = '33333333-3333-4333-8333-333333333333'
    const hash = 'a'.repeat(64)
    let saves = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/documents/intakes')
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              intakeId,
              checksum: hash,
              size: 14,
              mimeType: 'application/pdf',
              filename: 'historical.pdf',
              expiresAt: '2026-11-29T23:30:00Z',
            },
          }),
          { status: 201 },
        )
      if (init?.method === 'POST') {
        if (++saves === 1) throw new Error('response lost')
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              id: '44444444-4444-4444-8444-444444444444',
              documentId: DOC,
              versionNo: 2,
              contentHash: hash,
              replay: true,
            },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify(listBody), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<DocumentsConsole />)
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    await userEvent.click(await screen.findByRole('button', { name: 'repository.addVersion' }))
    await userEvent.upload(
      screen.getByLabelText('repository.versionFile'),
      new File(['%PDF-synthetic'], 'historical.pdf', { type: 'application/pdf' }),
    )
    await userEvent.click(await screen.findByRole('button', { name: 'repository.retryVersion' }))
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('The document was saved.'),
    )
    expect(
      fetchMock.mock.calls.filter((call) => String(call[0]) === '/api/documents/intakes'),
    ).toHaveLength(1)
    const attempts = fetchMock.mock.calls.filter((call) => String(call[0]).endsWith('/versions'))
    expect(attempts).toHaveLength(2)
    expect(attempts[0]).toEqual(attempts[1])
  })

  it('uses the file picker and server intake receipt for a new version without asking for URL/hash claims', async () => {
    const intakeId = '33333333-3333-4333-8333-333333333333'
    const versionId = '44444444-4444-4444-8444-444444444444'
    const hash = 'a'.repeat(64)
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/documents/intakes')
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              intakeId,
              checksum: hash,
              size: 14,
              mimeType: 'application/pdf',
              filename: 'historical.pdf',
              expiresAt: '2026-11-29T23:30:00Z',
            },
          }),
          { status: 201 },
        )
      if (init?.method === 'POST')
        return new Response(
          JSON.stringify({
            success: true,
            data: { id: versionId, documentId: DOC, versionNo: 2, contentHash: hash },
          }),
          { status: 200 },
        )
      return new Response(JSON.stringify(listBody), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('prompt', vi.fn())
    render(<DocumentsConsole />)
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    await userEvent.click(await screen.findByRole('button', { name: 'repository.addVersion' }))
    await userEvent.upload(
      screen.getByLabelText('repository.versionFile'),
      new File(['%PDF-synthetic'], 'historical.pdf', { type: 'application/pdf' }),
    )
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('The document was saved.'),
    )
    expect(window.prompt).not.toHaveBeenCalled()
    const intakeCall = fetchMock.mock.calls.find(
      (call) => String(call[0]) === '/api/documents/intakes',
    )!
    expect((intakeCall[1]?.body as FormData).get('targetDocumentId')).toBe(DOC)
    const versionCall = fetchMock.mock.calls.find((call) => String(call[0]).endsWith('/versions'))!
    expect(JSON.parse(String(versionCall[1]?.body))).toEqual({ intakeId, contentHash: hash })
  })

  it('downloads through the audited route and does not open the list file url', async () => {
    const fetchMock = installFetch()
    render(<DocumentsConsole />)
    await userEvent.click(await screen.findByRole('button', { name: 'library-download' }))
    await waitFor(() =>
      expect(window.open).toHaveBeenCalledWith(
        'https://storage.example/signed.pdf',
        '_blank',
        'noopener,noreferrer',
      ),
    )
    const urls = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(urls).toContain(`/api/documents/${DOC}/download`)
    expect(urls.some((url) => url.includes('secret.example'))).toBe(false)
  })

  it('keeps the upload form when the canonical create route rejects it', async () => {
    installFetch(403)
    render(<DocumentsConsole />)
    await screen.findByRole('button', { name: 'library-download' })
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    await userEvent.type(
      screen.getByPlaceholderText('repository.uploadFields.title'),
      'Privileged note',
    )
    await userEvent.upload(
      screen.getByLabelText('repository.uploadFile'),
      new File(['synthetic file bytes'], 'note.pdf', { type: 'application/pdf' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'repository.uploadGoverned' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('repository.createUnconfirmed')
    expect(screen.getByPlaceholderText('repository.uploadFields.title')).toHaveValue(
      'Privileged note',
    )
  })

  it('shows the french denial and stacks the header on small screens', async () => {
    language.locale = 'fr-CA'
    installFetch(409)
    render(<DocumentsConsole />)
    expect(document.querySelector('.flex-col')).toBeTruthy()
    expect(document.querySelector('.sm\\:flex-row')).toBeTruthy()
    await screen.findByRole('button', { name: 'library-download' })
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    expect(await screen.findByRole('button', { name: 'Telecharger' })).toBeVisible()
    await userEvent.type(screen.getByPlaceholderText('repository.uploadFields.title'), 'Note')
    await userEvent.upload(
      screen.getByLabelText('repository.uploadFile'),
      new File(['synthetic file bytes'], 'note.pdf', { type: 'application/pdf' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'repository.uploadGoverned' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('repository.createUnconfirmed')
  })

  it('does not rewrite privacy labels for share', async () => {
    const fetchMock = installFetch()
    render(<DocumentsConsole />)
    await screen.findByRole('button', { name: 'library-download' })
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.bulk' }))
    await userEvent.click(screen.getByRole('button', { name: 'share-probe' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Changing a privacy label does not grant access.',
    )
    const methods = fetchMock.mock.calls.map(
      (call) => (call[1] as RequestInit | undefined)?.method ?? 'GET',
    )
    expect(methods).not.toContain('PATCH')
  })

  it('presents legal hold and retention status as unavailable, not derived from privacy labels', async () => {
    const fetchMock = installFetch()
    render(<DocumentsConsole />)
    await screen.findByRole('button', { name: 'library-download' })
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.retention' }))
    const props = retentionProps.last as Record<string, unknown>
    // The list holds a "privileged" document; a label must never become a hold, a count or a rule in force.
    expect(props.legalHolds).toBeNull()
    expect(props.stats).toMatchObject({
      documentsOnHold: null,
      documentsUnderRetention: null,
      scheduledForArchival: null,
      scheduledForDeletion: null,
    })
    expect(props.onReleaseHold).toBeUndefined()
    expect(props.onExecuteRetention).toBeUndefined()
    expect(props.onSavePolicy).toBeUndefined()
    expect(props.existingPolicy).toBeUndefined()
    expect(screen.getByTestId('retention-probe')).toHaveTextContent(
      'No canonical document retention record exists yet',
    )
    const methods = fetchMock.mock.calls.map(
      (call) => (call[1] as RequestInit | undefined)?.method ?? 'GET',
    )
    expect(methods).not.toContain('PATCH')
  })

  it('offers no external URL import, which the repository would refuse', async () => {
    installFetch()
    render(<DocumentsConsole />)
    await screen.findByRole('button', { name: 'library-download' })
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    expect(screen.queryByText(/Migration Import/)).toBeNull()
    expect(screen.queryByRole('button', { name: 'Import URLs' })).toBeNull()
  })

  it('recovers uncertain new-document creation with the same receipt and verifies actual id/version', async () => {
    const intakeId = '66666666-6666-4666-8666-666666666666',
      versionId = '77777777-7777-4777-8777-777777777777'
    let saves = 0
    const selected = new File(['synthetic file bytes'], 'note.pdf', { type: 'application/pdf' })
    let payload: Record<string, unknown> = {}
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/documents/intakes')
        return new Response(
          JSON.stringify({
            success: true,
            data: {
              intakeId,
              checksum: 'a'.repeat(64),
              filename: selected.name,
              mimeType: selected.type,
              size: selected.size,
              expiresAt: '2026-11-30T12:00:00Z',
            },
          }),
          { status: 201 },
        )
      if (url === '/api/documents/repository' && init?.method === 'POST') {
        payload = JSON.parse(String(init.body))
        if (++saves === 1) throw new Error('lost acknowledgement')
        return new Response(
          JSON.stringify({
            success: true,
            data: { ...payload, id: DOC, versionId, fileSize: selected.size, replay: true },
          }),
        )
      }
      if (url === `/api/documents/repository/${DOC}`)
        return new Response(
          JSON.stringify({
            success: true,
            data: { ...payload, id: DOC, versions: [{ id: versionId }] },
          }),
        )
      return new Response(JSON.stringify(listBody))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<DocumentsConsole />)
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    await userEvent.type(screen.getByLabelText('repository.uploadFields.title'), 'Actual note')
    await userEvent.upload(screen.getByLabelText('repository.uploadFile'), selected)
    await userEvent.click(screen.getByRole('button', { name: 'repository.uploadGoverned' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('repository.createUnconfirmed')
    expect(screen.getByLabelText('repository.uploadFile')).toBeDisabled()
    expect(screen.getByRole('button', { name: 'repository.uploadGoverned' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'repository.retryCreate' }))
    await waitFor(() =>
      expect(screen.getByTestId('document-journey-notice')).toHaveTextContent(
        'The document was saved.',
      ),
    )
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/documents/intakes')).toHaveLength(1)
    const posts = fetchMock.mock.calls.filter(
      ([url, init]) => url === '/api/documents/repository' && init?.method === 'POST',
    )
    expect(posts).toHaveLength(2)
    expect(posts[1][1]!.body).toBe(posts[0][1]!.body)
    expect(screen.getByLabelText('repository.uploadFile')).not.toBeDisabled()
  })
  it('retains accepted create receipt when the independent version readback is missing', async () => {
    const fetchMock = installFetch(201),
      original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) =>
      String(input) === `/api/documents/repository/${DOC}`
        ? new Response(JSON.stringify({ success: true, data: { id: DOC, versions: [] } }))
        : original(input, init),
    )
    render(<DocumentsConsole />)
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    await userEvent.type(screen.getByLabelText('repository.uploadFields.title'), 'Actual note')
    await userEvent.upload(
      screen.getByLabelText('repository.uploadFile'),
      new File(['synthetic'], 'note.pdf', { type: 'application/pdf' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'repository.uploadGoverned' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('repository.createReadbackFailed')
    expect(screen.queryByText('The document was saved.')).toBeNull()
    expect(screen.getByRole('button', { name: 'repository.retryCreate' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/documents/intakes')).toHaveLength(1)
  })

  it('never invents a content hash when saving a document', async () => {
    const fetchMock = installFetch(201)
    render(<DocumentsConsole />)
    await screen.findByRole('button', { name: 'library-download' })
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.repository' }))
    await userEvent.type(screen.getByPlaceholderText('repository.uploadFields.title'), 'Note')
    await userEvent.upload(
      screen.getByLabelText('repository.uploadFile'),
      new File(['synthetic file bytes'], 'note.pdf', { type: 'application/pdf' }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'repository.uploadGoverned' }))
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          (call) =>
            String(call[0]) === '/api/documents/repository' &&
            (call[1] as RequestInit | undefined)?.method === 'POST',
        ),
      ).toBe(true),
    )
    const post = fetchMock.mock.calls.find(
      (call) =>
        String(call[0]) === '/api/documents/repository' &&
        (call[1] as RequestInit | undefined)?.method === 'POST',
    )!
    expect(JSON.parse(String((post[1] as RequestInit).body))).not.toHaveProperty('contentHash')
  })

  it('reports a partial bulk download per document and opens only the links that were issued', async () => {
    const report = {
      success: true,
      data: {
        atomic: false,
        status: 'partial',
        requested: 2,
        issued: 1,
        failed: 1,
        items: [
          { documentId: DOC, outcome: 'issued', downloadUrl: 'https://storage.example/one.pdf' },
          { documentId: DOC_2, outcome: 'denied' },
        ],
      },
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/documents/repository/downloads')
        return new Response(JSON.stringify(report), { status: 200 })
      if ((init?.method ?? 'GET') === 'GET')
        return new Response(JSON.stringify(listBody), { status: 200 })
      return new Response('{}', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('open', vi.fn())

    render(<DocumentsConsole />)
    await userEvent.click(await screen.findByRole('button', { name: 'select-two' }))
    await userEvent.click(screen.getByRole('tab', { name: 'tabs.bulk' }))
    await userEvent.click(screen.getByRole('button', { name: 'bulk-download-probe' }))

    const summary = await screen.findByTestId('document-bulk-report')
    expect(summary).toHaveTextContent('1 of 2 links were issued; 1 were not.')
    expect(summary).toHaveTextContent('Links already issued stay valid')
    expect(summary).toHaveTextContent('Second note')
    expect(summary).toHaveTextContent('You do not have permission to open this document.')
    expect(window.open).toHaveBeenCalledTimes(1)
    expect(window.open).toHaveBeenCalledWith(
      'https://storage.example/one.pdf',
      '_blank',
      'noopener,noreferrer',
    )
    const call = fetchMock.mock.calls.find(
      (c) => String(c[0]) === '/api/documents/repository/downloads',
    )!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({ documentIds: [DOC, DOC_2] })
  })
})
