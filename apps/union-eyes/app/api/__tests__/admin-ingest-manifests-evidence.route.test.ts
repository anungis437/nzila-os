import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ withApi: vi.fn(), declare: vi.fn(), verify: vi.fn(), crosswalk: vi.fn() }))

class TestApiError extends Error {
  constructor(readonly kind: string, message: string) { super(message) }
}

vi.mock('@/lib/api/framework', () => ({
  withApi: m.withApi,
  ApiError: {
    badRequest: (message: string) => new TestApiError('badRequest', message),
    notFound: (message: string) => new TestApiError('notFound', message),
    conflict: (message: string) => new TestApiError('conflict', message),
  },
  z: require('zod'),
  zUUID: require('zod').z.string().uuid(),
}))
vi.mock('@/lib/ingestion/source-manifest', () => ({ declareSourceManifest: m.declare }))
vi.mock('@/lib/ingestion/document-evidence', () => ({ verifyImportedDocumentContent: m.verify }))
vi.mock('@/lib/ingestion/person-identity', () => ({ declarePersonCrosswalk: m.crosswalk }))

const ORG = '11111111-1111-1111-1111-111111111111'
const DOC = '33333333-3333-4333-8333-333333333333'

describe('admin ingestion manifest and document evidence routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.withApi.mockImplementation((config: unknown, handler: (ctx: unknown) => Promise<unknown>) => Object.assign((ctx: unknown) => handler(ctx), { config }))
  })

  it('declares a manifest as the caller, in the caller\'s tenant transaction, and refuses a malformed declaration', async () => {
    const route = await import('../admin/ingest/manifests/route')
    expect((route.POST as unknown as { config: { auth: { minRole: string }; rlsOrgContext: boolean } }).config).toMatchObject({ auth: { minRole: 'admin' }, rlsOrgContext: true })
    m.declare.mockResolvedValue({ manifestId: 'm1', digest: 'a'.repeat(64) })
    const body = { source_system: 'legacy', case_ids: ['C-1'], expected_document_count: 1 }
    expect(await route.POST({ body, organizationId: ORG, userId: 'u1' } as never)).toEqual({ manifestId: 'm1', digest: 'a'.repeat(64) })
    expect(m.declare).toHaveBeenCalledWith({ organizationId: ORG, sourceSystem: 'legacy', caseIds: ['C-1'], expectedDocumentCount: 1, declaredBy: 'u1' })
    m.declare.mockRejectedValueOnce(new Error('SOURCE_MANIFEST_DUPLICATE_CASE_ID'))
    await expect(route.POST({ body, organizationId: ORG, userId: 'u1' } as never)).rejects.toMatchObject({ kind: 'badRequest' })
    await expect(route.POST({ body, userId: 'u1' } as never)).rejects.toThrow('Organization context required')
  })

  it('verifies supplied bytes against the declared digest and reports refusals, never a verification it did not record', async () => {
    const route = await import('../admin/ingest/documents/[documentId]/verify/route')
    const call = (content_base64: string, documentId = DOC) => route.POST({ body: { content_base64 }, params: { documentId }, organizationId: ORG, userId: 'u1' } as never)
    m.verify.mockResolvedValueOnce({ status: 'verified', state: 'digest_verified', digest: 'd', byteSize: 5 })
    expect(await call(Buffer.from('hello').toString('base64'))).toMatchObject({ status: 'verified' })
    const sent = m.verify.mock.calls[0][0]
    expect(sent).toMatchObject({ organizationId: ORG, documentId: DOC, verifiedBy: 'u1' })
    expect(Buffer.from(sent.bytes).toString()).toBe('hello')

    await expect(call('not base64!')).rejects.toMatchObject({ kind: 'badRequest' })
    await expect(call('aGVsbG8=', 'not-a-uuid')).rejects.toMatchObject({ kind: 'badRequest' })
    m.verify.mockResolvedValueOnce({ status: 'refused', reason: 'NOT_AN_IMPORTED_DOCUMENT' })
    await expect(call('aGVsbG8=')).rejects.toMatchObject({ kind: 'notFound' })
    m.verify.mockResolvedValueOnce({ status: 'refused', reason: 'SOURCE_DIGEST_REQUIRED', state: 'reference_only' })
    await expect(call('aGVsbG8=')).rejects.toMatchObject({ kind: 'conflict', message: 'SOURCE_DIGEST_REQUIRED' })
    m.verify.mockResolvedValueOnce({ status: 'mismatch', state: 'digest_mismatch', digest: 'x', byteSize: 5 })
    expect(await call('aGVsbG8=')).toMatchObject({ status: 'mismatch' })
  })

  it('declares a person crosswalk as the caller, in the tenant transaction, and requires the organization', async () => {
    const route = await import('../admin/ingest/person-crosswalk/route')
    expect((route.POST as unknown as { config: { auth: { minRole: string }; rlsOrgContext: boolean } }).config).toMatchObject({ auth: { minRole: 'admin' }, rlsOrgContext: true })
    m.crosswalk.mockResolvedValue({ declared: true })
    const body = { source_system: 'legacy', external_person_id: 'EXT-1', user_id: 'user-1' }
    expect(await route.POST({ body, organizationId: ORG, userId: 'u1' } as never)).toEqual({ declared: true })
    expect(m.crosswalk).toHaveBeenCalledWith({ organizationId: ORG, sourceSystem: 'legacy', externalPersonId: 'EXT-1', userId: 'user-1', declaredBy: 'u1' })
    await expect(route.POST({ body, userId: 'u1' } as never)).rejects.toThrow('Organization context required')
  })
})
