/** Controlled HTTP receipts only; no scanner, storage, native authority or real delivery claim. */
import { it, expect, vi } from 'vitest'
import {
  submitFormalCaseDocumentFile,
  retryFormalCaseDocument,
} from './formal-case-document-client'
import {
  submitRepositoryDocumentFile,
  retryRepositoryDocumentFile,
} from './document-repository-client'
const CASE = '11111111-1111-4111-8111-111111111111',
  INTAKE = '22222222-2222-4222-8222-222222222222',
  DOC = '33333333-3333-4333-8333-333333333333',
  VERSION = '44444444-4444-4444-8444-444444444444'
const file = () => new File(['controlled bytes'], 'actual.pdf', { type: 'application/pdf' })
const reply = (data: unknown, status = 200) =>
  new Response(JSON.stringify({ success: status < 300, data }), { status })
const stage = () =>
  reply(
    {
      intakeId: INTAKE,
      checksum: 'a'.repeat(64),
      size: file().size,
      mimeType: file().type,
      filename: file().name,
      expiresAt: '2026-11-30T12:00:00Z',
    },
    201,
  )
const metadata = {
  title: 'Actual evidence',
  documentType: 'evidence' as const,
  privacyLabel: 'team_confidential' as const,
}
const formal = () => reply({ documentId: DOC, versionId: VERSION, grievanceId: CASE, replay: true })
const repository = () =>
  reply({
    id: DOC,
    versionId: VERSION,
    title: metadata.title,
    documentType: metadata.documentType,
    privacyLabel: metadata.privacyLabel,
    filename: file().name,
    mimeType: file().type,
    fileSize: file().size,
    replay: true,
  })
it('formal file intake is case-bound and metadata validity precedes byte staging', async () => {
  const fetchImpl = vi.fn().mockResolvedValueOnce(stage()).mockResolvedValueOnce(formal())
  const result = await submitFormalCaseDocumentFile(CASE, file(), metadata, fetchImpl)
  expect(result.accepted).toBe(true)
  expect(result.pending?.input.intakeId).toBe(INTAKE)
  const form = fetchImpl.mock.calls[0][1].body as FormData
  expect(form.get('grievanceId')).toBe(CASE)
  expect(form.get('caseId')).toBeNull()
  expect(form.get('operation')).toBe('create_document')
  expect(form.get('file')).toBeInstanceOf(File)
  expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({ ...metadata, intakeId: INTAKE })
  const invalid = vi.fn()
  expect(
    await submitFormalCaseDocumentFile(CASE, file(), { ...metadata, title: '' }, invalid),
  ).toMatchObject({ accepted: false, code: 'invalid_metadata' })
  expect(invalid).not.toHaveBeenCalled()
})
it('formal uncertain save retains identical receipt and retry never restages bytes', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(stage())
    .mockRejectedValueOnce(new Error('lost acknowledgement'))
  const first = await submitFormalCaseDocumentFile(CASE, file(), metadata, fetchImpl)
  expect(first).toMatchObject({
    accepted: false,
    code: 'unknown_acceptance',
    pending: { grievanceId: CASE, input: { intakeId: INTAKE } },
  })
  const retry = vi.fn().mockResolvedValueOnce(formal())
  const recovered = await retryFormalCaseDocument(first.pending!, retry)
  expect(recovered.accepted).toBe(true)
  expect(retry).toHaveBeenCalledTimes(1)
  expect(retry.mock.calls[0][0]).toBe(`/api/grievances/${CASE}/documents`)
  expect(retry.mock.calls[0][1].body).toBe(fetchImpl.mock.calls[1][1].body)
})
it('formal refuses foreign receipt and malformed stage without inventing successful acceptance', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(stage())
    .mockResolvedValueOnce(
      reply({ documentId: DOC, versionId: VERSION, grievanceId: DOC, replay: false }),
    )
  expect(await submitFormalCaseDocumentFile(CASE, file(), metadata, fetchImpl)).toMatchObject({
    accepted: false,
    code: 'confirmation_failed',
    pending: { grievanceId: CASE },
  })
  const wrong = vi.fn().mockResolvedValueOnce(
    reply({
      intakeId: INTAKE,
      filename: 'different.pdf',
      size: file().size,
      mimeType: file().type,
      checksum: 'a'.repeat(64),
      expiresAt: '2026-11-30T12:00:00Z',
    }),
  )
  expect(await submitFormalCaseDocumentFile(CASE, file(), metadata, wrong)).toMatchObject({
    accepted: false,
    code: 'stage_failed',
  })
  expect(wrong).toHaveBeenCalledTimes(1)
})
it('ordinary new document uses unbound create_document intake and actual receipt filename/mime, with no URL/hash body', async () => {
  const fetchImpl = vi.fn().mockResolvedValueOnce(stage()).mockResolvedValueOnce(repository())
  const result = await submitRepositoryDocumentFile(
    file(),
    { ...metadata, linkedEntityType: 'case', linkedEntityId: CASE },
    fetchImpl,
  )
  expect(result).toMatchObject({
    accepted: true,
    document: { id: DOC, versionId: VERSION },
    pendingDocument: { input: { intakeId: INTAKE } },
  })
  const form = fetchImpl.mock.calls[0][1].body as FormData
  expect(form.get('operation')).toBe('create_document')
  expect(form.get('caseId')).toBeNull()
  expect(form.get('grievanceId')).toBeNull()
  const body = JSON.parse(fetchImpl.mock.calls[1][1].body)
  expect(body).toEqual({
    ...metadata,
    linkedEntityType: 'case',
    linkedEntityId: CASE,
    intakeId: INTAKE,
    filename: file().name,
    mimeType: file().type,
  })
  for (const key of ['fileUrl', 'blobPath', 'contentHash', 'fileSize', 'organizationId'])
    expect(body).not.toHaveProperty(key)
})
it('ordinary creation retries exact intake after unknown final response without another stage', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(stage())
    .mockRejectedValueOnce(new Error('lost acknowledgement'))
  const first = await submitRepositoryDocumentFile(file(), metadata, fetchImpl)
  expect(first.pendingDocument).toBeDefined()
  const retry = vi.fn().mockResolvedValueOnce(repository())
  expect(await retryRepositoryDocumentFile(first.pendingDocument!, retry)).toMatchObject({
    accepted: true,
    document: { id: DOC, versionId: VERSION },
  })
  expect(retry).toHaveBeenCalledTimes(1)
  expect(retry.mock.calls[0][0]).toBe('/api/documents/repository')
  expect(retry.mock.calls[0][1].body).toBe(fetchImpl.mock.calls[1][1].body)
})
it('ordinary creation requires exact accepted metadata and version receipt, not a bare HTTP success', async () => {
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(stage())
    .mockResolvedValueOnce(reply({ id: DOC }))
  const result = await submitRepositoryDocumentFile(file(), metadata, fetchImpl)
  expect(result).toMatchObject({
    accepted: false,
    pendingDocument: { input: { intakeId: INTAKE } },
  })
  const wrong = vi
    .fn()
    .mockResolvedValueOnce(reply({ id: DOC, versionId: VERSION, title: 'wrong' }))
  expect(await retryRepositoryDocumentFile(result.pendingDocument!, wrong)).toMatchObject({
    accepted: false,
    pendingDocument: result.pendingDocument,
  })
})
it('refuses empty/oversized filename, unsupported or reserved member-purpose input before network', async () => {
  for (const selected of [
    new File([], 'empty.pdf', { type: 'application/pdf' }),
    new File(['x'], 'a'.repeat(256), { type: 'application/pdf' }),
    new File(['x'], 'fake.pdf', { type: 'application/unknown' }),
  ]) {
    const fetchImpl = vi.fn()
    expect(await submitRepositoryDocumentFile(selected, metadata, fetchImpl)).toMatchObject({
      accepted: false,
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  }
  const fetchImpl = vi.fn()
  expect(
    await submitRepositoryDocumentFile(
      file(),
      { ...metadata, documentType: 'member_submission' },
      fetchImpl,
    ),
  ).toMatchObject({ accepted: false })
  expect(fetchImpl).not.toHaveBeenCalled()
})

it('refuses a case-linked file above the actual10MiB case limit before unbound staging', async () => {
  const selected = file()
  Object.defineProperty(selected, 'size', { value: 11 * 1024 * 1024 })
  const fetchImpl = vi.fn()
  expect(
    await submitRepositoryDocumentFile(
      selected,
      { ...metadata, linkedEntityType: 'case', linkedEntityId: CASE },
      fetchImpl,
    ),
  ).toMatchObject({ accepted: false })
  expect(fetchImpl).not.toHaveBeenCalled()
})

it('shared create pipeline retains the exact staged receipt before its acceptance POST and supports existing agreement namespace', async () => {
  const keep = vi.fn()
  const fetchImpl = vi
    .fn()
    .mockResolvedValueOnce(stage())
    .mockImplementationOnce(async () => {
      expect(keep).toHaveBeenCalledTimes(1)
      throw new Error('lost acknowledgement')
    })
  const result = await submitRepositoryDocumentFile(
    file(),
    {
      ...metadata,
      documentType: 'collective_agreement',
      linkedEntityType: 'collective_agreement',
      linkedEntityId: CASE,
    },
    fetchImpl,
    keep,
  )
  expect(result.pendingDocument).toEqual(keep.mock.calls[0][0])
  expect(result.pendingDocument?.input.linkedEntityType).toBe('collective_agreement')
  expect(fetchImpl).toHaveBeenCalledTimes(2)
})
