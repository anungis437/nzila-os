import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  attachAndReadAgreementSource,
  uploadAgreementDocument,
  type PendingAgreementSource,
} from './source-client'
const fetchMock = vi.fn()
const CBA = 'cccccccc-0000-4000-8000-000000000001',
  DOC = 'dddddddd-0000-4000-8000-000000000001',
  VERSION = 'dddddddd-0000-4000-8000-000000000002',
  INTAKE = 'dddddddd-0000-4000-8000-000000000003'
const source = {
  documentId: DOC,
  versionId: VERSION,
  versionNo: 1,
  intakeId: INTAKE,
  contentHash: 'a'.repeat(64),
  storageKeyDigest: 'b'.repeat(64),
  sizeBytes: 4,
  mimeType: 'application/pdf',
  scan: { status: 'clean', engine: 'clamav', scannedAt: '2026-11-29T22:00:00Z' },
  attachedBy: 'uploader',
  attachedAt: '2026-11-29T22:00:00Z',
}
const pending: PendingAgreementSource = {
  agreementId: CBA,
  expectedCbaVersion: 1,
  documentId: DOC,
  versionId: VERSION,
  filename: 'source.pdf',
}
const response = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const view = (over: Record<string, unknown> = {}) => ({
  success: true,
  data: { data: { agreementId: CBA, agreementVersion: 2, source, ...over } },
})
beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => vi.unstubAllGlobals())
describe('canonical agreement source client', () => {
  it('consumes server intake and repository identities, with an agreement-specific public link and no client hash/key/URL', async () => {
    fetchMock
      .mockResolvedValueOnce(
        response(
          {
            data: {
              intakeId: INTAKE,
              checksum: 'a'.repeat(64),
              size: 4,
              mimeType: 'application/pdf',
              filename: 'source.pdf',
              expiresAt: '2026-11-29T22:30:00Z',
            },
          },
          201,
        ),
      )
      .mockResolvedValueOnce(response({ data: { id: DOC, privacyLabel: 'public_internal' } }))
      .mockResolvedValueOnce(response({ data: { versions: [{ id: VERSION, versionNo: 1 }] } }))
    expect(
      await uploadAgreementDocument(
        { id: CBA, title: 'Synthetic agreement', cbaNumber: 'SYNTH', version: 1 },
        new File(['file'], 'source.pdf', { type: 'application/pdf' }),
        new AbortController().signal,
        'failed',
      ),
    ).toEqual(pending)
    const repository = JSON.parse(fetchMock.mock.calls[1][1].body)
    expect(repository).toMatchObject({
      intakeId: INTAKE,
      privacyLabel: 'public_internal',
      linkedEntityType: 'collective_agreement',
      linkedEntityId: CBA,
    })
    for (const field of ['fileUrl', 'storageKey', 'blobPath', 'contentHash'])
      expect(repository).not.toHaveProperty(field)
  })
  it('requires independent readback after source publication', async () => {
    fetchMock.mockResolvedValueOnce(response(view())).mockResolvedValueOnce(response(view()))
    expect(
      (await attachAndReadAgreementSource(pending, new AbortController().signal, 'failed')).source,
    ).toEqual(source)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `/api/cbas/${CBA}/source-document`,
      `/api/cbas/${CBA}/source-document`,
    ])
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      documentId: DOC,
      versionId: VERSION,
      expectedCbaVersion: 1,
    })
  })
  it('does not report success when publication readback names a different version or content', async () => {
    fetchMock
      .mockResolvedValueOnce(response(view()))
      .mockResolvedValueOnce(
        response(
          view({ source: { ...source, versionId: 'eeeeeeee-0000-4000-8000-000000000001' } }),
        ),
      )
    await expect(
      attachAndReadAgreementSource(pending, new AbortController().signal, 'failed'),
    ).rejects.toThrow('failed')
  })
  it('a refused scan leaves the persisted identifiers available for an identical attachment retry', async () => {
    fetchMock.mockResolvedValueOnce(response({ message: 'Scanner unavailable' }, 503))
    await expect(
      attachAndReadAgreementSource(pending, new AbortController().signal, 'failed'),
    ).rejects.toMatchObject({ status: 503 })
    fetchMock.mockResolvedValueOnce(response(view())).mockResolvedValueOnce(response(view()))
    expect(
      (await attachAndReadAgreementSource(pending, new AbortController().signal, 'failed'))
        .agreementVersion,
    ).toBe(2)
    expect(fetchMock.mock.calls.every(([url]) => url === `/api/cbas/${CBA}/source-document`)).toBe(
      true,
    )
    expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body)
  })
})
