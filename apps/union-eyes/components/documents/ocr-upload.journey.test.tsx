// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom/vitest'
import { OCRUpload } from './ocr-upload'

const DOC = '11111111-1111-4111-8111-111111111111'
const language = vi.hoisted(() => ({ locale: 'en', org: 'org-1' }))
vi.mock('@/lib/hooks/use-organization', () => ({ useOrganizationId: () => language.org }))

vi.mock('next-intl', () => ({
  useLocale: () => language.locale,
  useTranslations: () => (key: string) => key,
}))

const VERSION = '33333333-3333-4333-8333-333333333333'
const INTAKE = '22222222-2222-4222-8222-222222222222'
const intake = {
  success: true,
  data: {
    intakeId: INTAKE,
    status: 'open',
    checksum: 'a'.repeat(64),
    size: 5,
    mimeType: 'application/pdf',
    filename: 'note.pdf',
    expiresAt: '2026-01-01T00:30:00.000Z',
  },
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status })
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  language.locale = 'en'
  language.org = 'org-1'
})

async function choose(file: File | File[]) {
  await userEvent.selectOptions(screen.getByLabelText('Classification'), 'team_confidential')
  await userEvent.upload(screen.getByLabelText('Choose or capture a document'), file)
}

describe('ocr upload canonical journey', () => {
  it('saves through intake and the repository, then shows unverified text', async () => {
    const calls: string[] = []
    const onUploadComplete = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        calls.push(`${init?.method ?? 'GET'} ${url}`)
        if (url.endsWith('/api/documents/intakes')) return json(intake, 201)
        if (url.endsWith('/api/documents/repository')) {
          const payload = JSON.parse(String(init?.body))
          expect(payload.fileUrl).toBeUndefined()
          expect(payload.privacyLabel).toBe('team_confidential')
          // The create request names the server-issued intake; it carries no storage path or url.
          expect(payload.intakeId).toBe(INTAKE)
          expect(payload.blobPath).toBeUndefined()
          expect(payload.fileSize).toBeUndefined()
          return json(
            {
              success: true,
              data: {
                id: DOC,
                versionId: VERSION,
                title: 'note.pdf',
                documentType: 'ocr_upload',
                privacyLabel: 'team_confidential',
                filename: 'note.pdf',
                mimeType: 'application/pdf',
                fileSize: 5,
              },
            },
            201,
          )
        }
        if (url.endsWith(`/api/documents/repository/${DOC}`))
          return json({ success: true, data: { id: DOC, versions: [{ id: VERSION }] } })
        if (url.endsWith('/transcript') && init?.method === 'PUT') {
          const payload = JSON.parse(String(init?.body))
          expect(payload).toEqual({
            action: 'draft',
            expectedRevisionNo: 1,
            text: 'unverified draft',
          })
          return json({ data: { revision: { revisionNo: 2 } } })
        }
        return json({
          data: { text: 'unverified draft', revisionNo: 1, persisted: false, authoritative: false },
        })
      }),
    )

    render(
      <OCRUpload organizationId="org-1" folderId="folder-1" onUploadComplete={onUploadComplete} />,
    )
    expect(screen.getByText(/requested folder is not a field/)).toBeInTheDocument()
    await choose(new File(['hello'], 'note.pdf', { type: 'application/pdf' }))

    expect(
      (await screen.findAllByText('Unverified extracted text. It does not become evidence.'))
        .length,
    ).toBeGreaterThan(0)
    expect(screen.queryByText('https://secret.example/raw.pdf')).not.toBeInTheDocument()
    expect(onUploadComplete).toHaveBeenCalledWith([expect.objectContaining({ documentId: DOC })])
    expect(calls).toEqual([
      'POST /api/documents/intakes',
      'POST /api/documents/repository',
      `GET /api/documents/repository/${DOC}`,
      `POST /api/documents/${DOC}/ocr`,
    ])
    expect(screen.getByTestId('ocr-upload')).toHaveClass('flex-col')

    await userEvent.click(screen.getByRole('button', { name: 'Save correction' }))
    expect(
      await screen.findByText(/saved as a draft revision. It is not reviewed and not evidence/),
    ).toBeInTheDocument()
    expect(calls).toContain(`PUT /api/documents/${DOC}/transcript`)
    expect(calls.some((call) => call.includes('PATCH'))).toBe(false)
  })

  it('does not delete a blob when the repository refuses the record', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        calls.push(url)
        if (init?.body instanceof FormData && init.body.get('discardBlobPath')) {
          throw new Error('discard must not be sent')
        }
        if (url.endsWith('/api/documents/intakes')) return json(intake, 201)
        if (url.endsWith('/api/documents/repository')) return json({ code: 'FORBIDDEN' }, 403)
        return json({}, 204)
      }),
    )
    const onUploadComplete = vi.fn()
    render(<OCRUpload organizationId="org-1" onUploadComplete={onUploadComplete} />)
    await choose(new File(['hello'], 'note.pdf', { type: 'application/pdf' }))
    expect(await screen.findByText('createUnconfirmed')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'retryCreate' })).toBeInTheDocument()
    expect(onUploadComplete).not.toHaveBeenCalled()
    expect(calls.filter((url) => url.endsWith('/api/documents/intakes'))).toHaveLength(1)
    expect(calls.some((url) => url.endsWith('/ocr'))).toBe(false)
  })

  it('rejects bad files locally and reports an unavailable processor after the document is saved', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    render(<OCRUpload organizationId="org-1" />)
    const input = screen.getByLabelText('Choose or capture a document')
    await userEvent.upload(input, new File(['hello'], 'note.pdf', { type: 'application/pdf' }))
    expect(await screen.findByTestId('ocr-notice')).toHaveTextContent('Choose a classification')
    expect(fetchMock).not.toHaveBeenCalled()

    await userEvent.selectOptions(screen.getByLabelText('Classification'), 'privileged')
    const oversized = new File(['x'], 'big.pdf', { type: 'application/pdf' })
    Object.defineProperty(oversized, 'size', { value: 50 * 1024 * 1024 + 1 })
    await userEvent.upload(input, oversized)
    expect(await screen.findByText('The file is larger than 50 MB.')).toBeInTheDocument()

    fireEvent.change(input, {
      target: { files: [new File(['x'], 'bad.exe', { type: 'application/x-msdownload' })] },
    })
    expect(await screen.findByText('This file type is not accepted.')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps the saved document when the OCR processor is unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (inputUrl: RequestInfo | URL) => {
        const url = String(inputUrl)
        if (url.endsWith('/api/documents/intakes')) return json(intake, 201)
        if (url.endsWith('/api/documents/repository')) {
          return json(
            {
              success: true,
              data: {
                id: DOC,
                versionId: VERSION,
                title: 'note.pdf',
                documentType: 'ocr_upload',
                privacyLabel: 'team_confidential',
                filename: 'note.pdf',
                mimeType: 'application/pdf',
                fileSize: 5,
              },
            },
            201,
          )
        }
        if (url.endsWith(`/api/documents/repository/${DOC}`))
          return json({ success: true, data: { id: DOC, versions: [{ id: VERSION }] } })
        return json({ code: 'NOT_IMPLEMENTED' }, 501)
      }),
    )
    const onUploadComplete = vi.fn()
    render(<OCRUpload organizationId="org-1" onUploadComplete={onUploadComplete} />)
    await choose(new File(['hello'], 'note.pdf', { type: 'application/pdf' }))
    expect(await screen.findByText('OCR is not available for this file.')).toBeInTheDocument()
    expect(
      screen.getByText('The canonical document is saved. OCR text is not evidence.'),
    ).toBeInTheDocument()
    expect(onUploadComplete).toHaveBeenCalledWith([expect.objectContaining({ documentId: DOC })])
  })

  it('cancels an in-flight upload and ignores a duplicate selection', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            )
          }),
      ),
    )
    render(<OCRUpload organizationId="org-1" />)
    const file = new File(['hello'], 'note.pdf', { type: 'application/pdf' })
    await choose([file, new File(['hello'], 'note.pdf', { type: 'application/pdf' })])
    expect(await screen.findByText('This file is already being processed.')).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(await screen.findByText('Processing cancelled.')).toBeInTheDocument()
  })

  it('renders the French intake limits', async () => {
    language.locale = 'fr'
    render(<OCRUpload organizationId="org-1" />)
    expect(screen.getByRole('heading', { name: 'Versement OCR' })).toBeInTheDocument()
    expect(screen.getByLabelText('Choisir ou capturer un document')).toBeInTheDocument()
  })
})

describe('OCR document creation recovery phases', () => {
  const accepted = () =>
    json({
      success: true,
      data: {
        id: DOC,
        versionId: VERSION,
        title: 'note.pdf',
        filename: 'note.pdf',
        mimeType: 'application/pdf',
        fileSize: 5,
        documentType: 'ocr_upload',
        privacyLabel: 'team_confidential',
        replay: true,
      },
    })
  const readback = () => json({ success: true, data: { id: DOC, versions: [{ id: VERSION }] } })
  it('retains receipt before lost acknowledgement and retries identical body without uploading again or changing classification', async () => {
    let posts = 0
    const onUploadComplete = vi.fn()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/documents/intakes') return json(intake, 201)
      if (url === '/api/documents/repository') {
        if (++posts === 1) throw new Error('lost acknowledgement')
        return accepted()
      }
      if (url === `/api/documents/repository/${DOC}`) return readback()
      throw new Error('Unexpected request ' + url)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(
      <OCRUpload
        organizationId="org-1"
        autoProcessOCR={false}
        onUploadComplete={onUploadComplete}
      />,
    )
    const selected = new File(['hello'], 'note.pdf', { type: 'application/pdf' })
    await choose(selected)
    await screen.findByText('createUnconfirmed')
    expect(onUploadComplete).not.toHaveBeenCalled()
    await userEvent.upload(screen.getByLabelText('Choose or capture a document'), selected)
    expect(await screen.findByTestId('ocr-notice')).toHaveTextContent('createPending')
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/documents/intakes')).toHaveLength(1)
    await userEvent.selectOptions(screen.getByLabelText('Classification'), 'privileged')
    await userEvent.click(screen.getByRole('button', { name: 'retryCreate' }))
    await waitFor(() => expect(onUploadComplete).toHaveBeenCalledTimes(1))
    const creates = fetchMock.mock.calls.filter(([url]) => url === '/api/documents/repository')
    expect(creates).toHaveLength(2)
    expect(creates[1][1]!.body).toBe(creates[0][1]!.body)
    expect(JSON.parse(String(creates[1][1]!.body)).privacyLabel).toBe('team_confidential')
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/documents/intakes')).toHaveLength(1)
  })
  it.each([403, 503])('keeps known document/version through failed independent readback (%s) and retries read-only verification', async status => {
    let reads = 0
    const done = vi.fn()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/documents/intakes') return json(intake, 201)
      if (url === '/api/documents/repository') return accepted()
      if (url === `/api/documents/repository/${DOC}`)
        // Even success-shaped JSON cannot confirm a denied/unavailable HTTP read.
        return ++reads === 1 ? json({ success: true, data: { id: DOC, versions: [{ id: VERSION }] } }, status) : readback()
      throw new Error('Unexpected request ' + url)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<OCRUpload organizationId="org-1" autoProcessOCR={false} onUploadComplete={done} />)
    await choose(new File(['hello'], 'note.pdf', { type: 'application/pdf' }))
    await screen.findByText('createReadbackFailed')
    expect(done).not.toHaveBeenCalled()
    expect(
      screen.queryByText('The canonical document is saved. OCR text is not evidence.'),
    ).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'retryCreate' }))
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(
      fetchMock.mock.calls.filter(([url]) => url === '/api/documents/repository'),
    ).toHaveLength(1)
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/documents/intakes')).toHaveLength(1)
    expect(reads).toBe(2)
  })
  it('cancellation after staging retains the receipt for replay instead of creating another upload', async () => {
    let posts = 0
    const done = vi.fn()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url === '/api/documents/intakes') return json(intake, 201)
      if (url === '/api/documents/repository') {
        if (++posts === 1)
          return new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('aborted', 'AbortError')),
            ),
          )
        return accepted()
      }
      if (url === `/api/documents/repository/${DOC}`) return readback()
      throw new Error('Unexpected request ' + url)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<OCRUpload organizationId="org-1" autoProcessOCR={false} onUploadComplete={done} />)
    await choose(new File(['hello'], 'note.pdf', { type: 'application/pdf' }))
    await waitFor(() => expect(posts).toBe(1))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await screen.findByText('createUnconfirmed')
    await userEvent.click(screen.getByRole('button', { name: 'retryCreate' }))
    await waitFor(() => expect(done).toHaveBeenCalledTimes(1))
    expect(fetchMock.mock.calls.filter(([url]) => url === '/api/documents/intakes')).toHaveLength(1)
  })
  it('drops old tenant pending UI and aborts its in-flight acceptance without publishing completion', async () => {
    const done = vi.fn()
    let signal: AbortSignal | null | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/documents/intakes') return json(intake, 201)
      signal = init?.signal
      return new Promise<Response>((_resolve, reject) =>
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const rendered = render(
      <OCRUpload organizationId="org-1" autoProcessOCR={false} onUploadComplete={done} />,
    )
    await choose(new File(['hello'], 'note.pdf', { type: 'application/pdf' }))
    await waitFor(() => expect(signal).toBeDefined())
    language.org = 'org-2'
    rendered.rerender(
      <OCRUpload organizationId="org-1" autoProcessOCR={false} onUploadComplete={done} />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('contextChanged')
    expect(signal?.aborted).toBe(true)
    expect(done).not.toHaveBeenCalled()
    expect(screen.queryByText('note.pdf')).toBeNull()
  })
})
