// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { uploadCaseSubmission } from './case-submission-client'
const caseId = '11111111-1111-4111-8111-111111111111', intakeId = '22222222-2222-4222-8222-222222222222'
const documentId = '33333333-3333-4333-8333-333333333333', versionId = '44444444-4444-4444-8444-444444444444'
const file = () => new File(['x'], 'original.txt', { type: 'text/plain' })
const attachment = { url: `/api/documents/${documentId}/download`, documentId, versionId, retained: true, fileName: 'original.txt', fileSize: 1, fileType: 'text/plain', uploadedBy: 'member', uploadedAt: '2026-11-29T12:00:00Z', malwareScan: { status: 'clean', engine: 'clamav', scannedAt: '2026-11-29T12:00:00Z' } }
const response = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => ({ success: status < 400, data }) }) as Response
const staged = (overrides = {}) => response({ intakeId, operation: 'create_document', status: 'open', targetDocumentId: null, filename: 'original.txt', mimeType: 'text/plain', size: 1, checksum: 'a'.repeat(64), createdAt: '2026-11-29T12:00:00Z', expiresAt: '2026-11-29T13:00:00Z', acceptedDocumentId: null, acceptedVersionId: null, ...overrides })
describe('case submission client receipt boundary', () => {
  it('stages only file and public case identity, then accepts only the issued intake', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(staged()).mockResolvedValueOnce(response({ attachment, replay: false }))
    expect(await uploadCaseSubmission(file(), caseId, { fetchImpl })).toEqual(attachment)
    const [path, init] = fetchImpl.mock.calls[0]
    expect(path).toBe('/api/documents/intakes')
    expect([...init.body.keys()]).toEqual(['file', 'operation', 'caseId'])
    expect(init.body.get('caseId')).toBe(caseId)
    expect(fetchImpl.mock.calls[1]).toEqual([`/api/cases/${caseId}/evidence`, expect.objectContaining({ body: JSON.stringify({ intakeId }), method: 'POST' })])
  })
  it('retries an acceptance network failure with the same identity and no second upload', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(staged()).mockRejectedValueOnce(new Error('lost acceptance response')).mockResolvedValueOnce(response({ attachment, replay: true }))
    expect(await uploadCaseSubmission(file(), caseId, { fetchImpl })).toEqual(attachment)
    expect(fetchImpl).toHaveBeenCalledTimes(3)
    expect(fetchImpl.mock.calls[1]).toEqual(fetchImpl.mock.calls[2])
  })
  it('does not retry a refused acceptance or an explicitly aborted request', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(staged()).mockResolvedValueOnce({ ok: false, status: 409, json: async () => ({ message: 'Case retained' }) })
    await expect(uploadCaseSubmission(file(), caseId, { fetchImpl })).rejects.toThrow('Case retained')
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    const controller = new AbortController()
    const aborted = vi.fn().mockResolvedValueOnce(staged()).mockImplementationOnce(async () => { controller.abort(); throw new Error('aborted') })
    await expect(uploadCaseSubmission(file(), caseId, { fetchImpl: aborted, signal: controller.signal })).rejects.toThrow('aborted')
    expect(aborted).toHaveBeenCalledTimes(2)
  })
  it.each([{ size: 2 }, { mimeType: 'image/png' }, { filename: 'different.txt' }, { contentHash: 'client-owned' }])('rejects a mismatched or extra staged receipt before accepting %j', async bad => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(staged(bad))
    await expect(uploadCaseSubmission(file(), caseId, { fetchImpl })).rejects.toThrow()
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
  it.each([{ url: 'https://client.example/file' }, { fileSize: 9 }, { uploadedBy: '' }, { retained: false }, { metadata: {} }])('refuses a mismatched or untrusted acceptance receipt %j', async bad => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(staged()).mockResolvedValueOnce(response({ attachment: { ...attachment, ...bad } }))
    await expect(uploadCaseSubmission(file(), caseId, { fetchImpl })).rejects.toThrow()
  })
  it.each(['business-reference', ''])('does not contact storage for an invalid public case ID %s', async invalid => {
    const fetchImpl = vi.fn()
    await expect(uploadCaseSubmission(file(), invalid, { fetchImpl })).rejects.toThrow()
    expect(fetchImpl).not.toHaveBeenCalled()
  })
})
