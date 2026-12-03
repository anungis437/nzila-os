// @vitest-environment jsdom
/**
 * The evidence uploader talks to /api/cases/:id/evidence, a withApi route: a success is { success, data: { attachment } } and a failure is { code, message }. A refused upload or delete is
 * reported with the sentence the route gives (a malware refusal, a locked case), the attachment list changes only when the route said it did, and an upload the route accepted without
 * naming the attachment is reported as such rather than listed as nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import '@testing-library/jest-dom/vitest'

const h = vi.hoisted(() => ({ toast: vi.fn() }))

vi.mock('@/components/ui/use-toast', () => ({ useToast: () => ({ toast: h.toast }) }))

import { FileUpload } from './file-upload'

const fetchMock = vi.fn()
const intakeId = '22222222-2222-4222-8222-222222222222', documentId = '33333333-3333-4333-8333-333333333333'
const original = { url: `/api/documents/${documentId}/download`, documentId, versionId: '44444444-4444-4444-8444-444444444444', retained: true, fileName: 'a.pdf', fileSize: 1, fileType: 'application/pdf', uploadedAt: '2026-01-01T00:00:00Z', uploadedBy: 'user-1', malwareScan: { status: 'clean', engine: 'clamav', scannedAt: '2026-01-01T00:00:00Z' } }
const staged = () => wrapped({ intakeId, operation: 'create_document', status: 'open', targetDocumentId: null, filename: 'a.pdf', mimeType: 'application/pdf', size: 1, checksum: 'a'.repeat(64), createdAt: '2026-01-01T00:00:00Z', expiresAt: '2026-01-01T01:00:00Z', acceptedDocumentId: null, acceptedVersionId: null })

const attachment = { url: 'https://files.example.test/a.pdf', fileName: 'a.pdf', fileSize: 2048, fileType: 'application/pdf', uploadedAt: '2026-01-01T00:00:00Z', uploadedBy: 'user-1' }

const wrapped = (data: unknown) => ({ ok: true, status: 200, json: async () => ({ success: true, data, timestamp: 'now' }) })
const failed = (status: number, message: string) => ({ ok: false, status, json: async () => ({ code: 'FAILED', message, timestamp: 'now', traceId: 't' }) })

const pick = (container: HTMLElement) =>
  fireEvent.change(container.querySelector('input[type="file"]') as HTMLElement, { target: { files: [new File(['x'], 'a.pdf', { type: 'application/pdf' })] } })

beforeEach(() => {
  h.toast.mockReset()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('FileUpload: uploading', () => {
  it('lists the attachment the route names under data, and keeps it listed when the component renders again', async () => {
    fetchMock.mockResolvedValueOnce(staged()).mockResolvedValueOnce(wrapped({ attachment: original, replay: false }))
    const onUploadComplete = vi.fn()
    const { container } = render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" onUploadComplete={onUploadComplete} />)
    pick(container)
    expect(await screen.findByText('a.pdf')).toBeInTheDocument()
    expect(onUploadComplete).toHaveBeenCalledWith(original)
    expect(fetchMock.mock.calls[0][0]).toBe('/api/documents/intakes')
    expect(fetchMock.mock.calls[1][0]).toBe('/api/cases/11111111-1111-4111-8111-111111111111/evidence')
    expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload successful' }))
  })

  it('reports a refused upload with the sentence the route gives', async () => {
    fetchMock.mockResolvedValueOnce(failed(422, 'The file failed the malware scan'))
    const { container } = render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" />)
    pick(container)
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload failed', description: 'The file failed the malware scan', variant: 'destructive' })))
    expect(screen.queryByText('a.pdf')).toBeNull()
  })

  it('reports an accepted upload that names no attachment, and lists nothing', async () => {
    fetchMock.mockResolvedValueOnce(staged()).mockResolvedValueOnce(wrapped({}))
    const { container } = render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" />)
    pick(container)
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload failed', description: 'The evidence was not accepted.' })))
    expect(screen.queryByText('a.pdf')).toBeNull()
  })

  it('never shows the reason a server error states, nor the browser’s own network error text', async () => {
    fetchMock.mockResolvedValueOnce(failed(500, 'Storage account uestore is over its quota'))
    const { container } = render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" />)
    pick(container)
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload failed', description: 'The file could not be staged.' })))
    h.toast.mockClear()
    fetchMock.mockResolvedValueOnce(staged()).mockResolvedValueOnce(failed(503, 'Blob container uestore unavailable at https://uestore.blob.core.windows.net'))
    pick(container)
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload failed', description: 'The evidence was not accepted.' })))
    h.toast.mockClear()
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    pick(container)
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload failed', description: 'Failed to upload file' })))
  })

  it('falls back to its own words when the failure names nothing', async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, status: 502, json: async () => { throw new SyntaxError('Unexpected token <') } })
    const { container } = render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" />)
    pick(container)
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Upload failed', description: 'The file could not be staged.' })))
  })
})

describe('FileUpload: deleting', () => {
  const deleteButton = () => {
    const button = screen.getAllByRole('button').find((candidate) => candidate.textContent === '')
    if (!button) throw new Error('no delete button')
    return button
  }

  it('keeps the attachment and says why when the route refuses the delete', async () => {
    fetchMock.mockResolvedValueOnce(failed(409, 'The case is locked'))
    const onDeleteComplete = vi.fn()
    render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" existingAttachments={[attachment]} onDeleteComplete={onDeleteComplete} />)
    fireEvent.click(deleteButton())
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete failed', description: 'The case is locked' })))
    expect(screen.getByText('a.pdf')).toBeInTheDocument()
    expect(onDeleteComplete).not.toHaveBeenCalled()
    const [url, init] = fetchMock.mock.calls[0] as [string, { method: string }]
    expect(url).toBe(`/api/cases/11111111-1111-4111-8111-111111111111/evidence?fileUrl=${encodeURIComponent(attachment.url)}`)
    expect(init.method).toBe('DELETE')
  })

  it('removes the attachment only once the route says it was deleted', async () => {
    fetchMock.mockResolvedValueOnce(wrapped({ deleted: true }))
    const onDeleteComplete = vi.fn()
    render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" existingAttachments={[attachment]} onDeleteComplete={onDeleteComplete} />)
    fireEvent.click(deleteButton())
    await waitFor(() => expect(onDeleteComplete).toHaveBeenCalledWith(attachment.url))
    await waitFor(() => expect(screen.queryByText('a.pdf')).toBeNull())
  })
})


describe('FileUpload: retained source and case context', () => {
  it('offers an authorized download and no delete operation for the retained original', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    const lease = `/api/documents/${documentId}/content?lease=signed`
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, data: { downloadUrl: lease } }) })
    render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" existingAttachments={[original]} />)
    expect(screen.getAllByRole('button')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`/api/documents/${documentId}/download`, { method: 'GET' }))
    await waitFor(() => expect(open).toHaveBeenCalledWith(lease, '_blank', 'noopener,noreferrer'))
    open.mockRestore()
  })

  it('opens nothing but the application byte route for a governed original, and says so in its own words', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ success: true, data: { downloadUrl: 'https://uestore.blob.core.windows.net/c/a.pdf?sig=secret' } }) })
    render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" existingAttachments={[original]} />)
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'File unavailable', description: 'The file link is unavailable.' })))
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })
  it('immediately drops completed local uploads when the case changes even if both use default attachment props', async () => {
    fetchMock.mockResolvedValueOnce(staged()).mockResolvedValueOnce(wrapped({ attachment: original }));
    const { container, rerender } = render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" />);
    pick(container); expect(await screen.findByText('a.pdf')).toBeInTheDocument();
    rerender(<FileUpload claimId="55555555-5555-4555-8555-555555555555" />);
    expect(screen.queryByText('a.pdf')).toBeNull();
  });
  it('does not attach a delayed acceptance to a newly selected case and aborts its old request', async () => {
    let finish: (value: unknown) => void = () => { throw new Error('acceptance not started') }
    fetchMock.mockResolvedValueOnce(staged()).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const callback = vi.fn(), { container, rerender } = render(<FileUpload claimId="11111111-1111-4111-8111-111111111111" onUploadComplete={callback} />)
    pick(container)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const signal = fetchMock.mock.calls[1][1].signal
    rerender(<FileUpload claimId="55555555-5555-4555-8555-555555555555" onUploadComplete={callback} />)
    expect(signal.aborted).toBe(true)
    finish(wrapped({ attachment: original }))
    await waitFor(() => expect(screen.queryByText('Uploading file...')).toBeNull())
    expect(callback).not.toHaveBeenCalled()
    expect(screen.queryByText('a.pdf')).toBeNull()
  })
})
