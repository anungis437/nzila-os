/** Controlled route transport/storage/authority ports only; no actual canonical, scanner or transaction qualification. */
import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { caller, declared, resetCaller } from './support/with-api-stub'

const TEST_ORG_ID = '00000000-0000-0000-0000-000000000001'
const TEST_USER_ID = 'user_test_001'
const INTAKE = '22222222-2222-4222-8222-222222222222',
  DOC = '33333333-3333-4333-8333-333333333333',
  VERSION = '44444444-4444-4444-8444-444444444444',
  CASE_ID = '00000000-0000-0000-0000-0000000000aa'
const BYTES = Buffer.from('Controlled source fixture bytes'),
  HASH = createHash('sha256').update(BYTES).digest('hex')

const m = vi.hoisted(() => {
  const state = {
    selectQueue: [] as unknown[][],
    blobInUse: false,
    // The stored links the read decision sees; a queued candidate row contributes the link it was joined with.
    linksById: new Map<string, Array<{ linkedEntityType: string; linkedEntityId: string }>>(),
  }

  // A queued result is consumed by the next statement; with none queued, a statement finds nothing, except that the stored file is
  // reported as held by another version while a test says it is.
  const nextSelect = () =>
    Promise.resolve(
      (state.selectQueue.length
        ? state.selectQueue.shift()!
        : state.blobInUse
          ? [{ id: 'v-other' }]
          : []) as unknown[],
    )

  const createSelectChain = () => {
    const chain = {
      from: vi.fn(() => chain),
      leftJoin: vi.fn(() => chain),
      where: vi.fn(() => chain),
      orderBy: vi.fn(() => chain),
      limit: vi.fn(() => chain),
      offset: vi.fn(() => chain),
      then: (resolve: (value: unknown[]) => unknown) => nextSelect().then(resolve),
    }
    return chain
  }

  return {
    state,
    hasMinRole: vi.fn(),
    caseReads: vi.fn(),
    invalidLinks: vi.fn(),
    caseRead: vi.fn(),
    resolveCaseLink: vi.fn(),
    requireCaseWrite: vi.fn(),
    requireExistingCaseWrite: vi.fn(),
    checkIntake: vi.fn(),
    bindIntake: vi.fn(),
    storageRead: vi.fn(),
    scan: vi.fn(),
    insertValues: vi.fn(),
    getEffectiveCaseAccess: vi.fn(),
    isDocumentVisibleByPolicy: vi.fn(),
    normalizeDocumentTitle: vi.fn(),
    toGovernanceLabel: vi.fn(),
    resolveStoredBlob: vi.fn(),
    persistAtomicAudit: vi.fn(),
    loadUploaderNames: vi.fn(),
    withRLSContext: vi.fn(),
    queueSelect: (...results: unknown[][]) => {
      for (const row of results.flat() as Array<{ id?: string; linkedEntityType?: string | null; linkedEntityId?: string | null }>) {
        if (row?.id && row.linkedEntityType && row.linkedEntityId)
          state.linksById.set(row.id, [...(state.linksById.get(row.id) ?? []), { linkedEntityType: row.linkedEntityType, linkedEntityId: row.linkedEntityId }])
      }
      return state.selectQueue.push(...results)
    },
    resetQueues: () => {
      state.selectQueue = []
      state.linksById = new Map()
    },
    createSelectChain,
  }
})

// The ambient handle must never be reached by this route: a statement on it would run outside the organization's transaction.
const ambient = new Proxy(
  {},
  {
    get: () => {
      throw new Error('the ambient database handle was used')
    },
  },
)
vi.mock('@/db/db', () => ({ db: ambient }))
vi.mock('@/db', () => ({ db: ambient }))
vi.mock(
  '@/lib/api/framework',
  async () => (await import('./support/with-api-stub')).frameworkModule,
)
vi.mock('@/lib/documents/case-document-read', () => ({
  caseDocumentReadDecisionsIn: m.caseReads,
  caseDocumentReadAllowedIn: m.caseRead,
}))
vi.mock('@/lib/documents/case-document-write', () => ({
  resolveDocumentCaseLinkIn: m.resolveCaseLink,
  requireDocumentCaseWriteIn: m.requireCaseWrite,
  requireExistingCaseDocumentWriteIn: m.requireExistingCaseWrite,
}))
vi.mock('@/lib/documents/intake-lifecycle', () => ({
  checkIntakeForAcceptance: m.checkIntake,
  bindIntakeInTx: m.bindIntake,
  IntakeConflictError: class IntakeConflictError extends Error {},
}))
vi.mock('@/lib/documents/intake-storage', () => ({ blobIntakeStorage: { read: m.storageRead } }))
vi.mock('@/lib/security/clamav', () => ({ scanBufferWithClamAV: m.scan }))
vi.mock('@/lib/documents/case-document-target', async (original) => ({
  ...(await original<typeof import('@/lib/documents/case-document-target')>()),
  caseNamedNonCaseDocumentIds: m.invalidLinks,
}))
// The read-scope facts are this suite's stored links; the per-document decision itself is the real one.
vi.mock('@/lib/documents/document-read-scope', async (original) => {
  const actual = await original<typeof import('@/lib/documents/document-read-scope')>()
  return {
    ...actual,
    loadDocumentReadScopeIn: async (tx: unknown, actor: { organizationId: string; userId: string }, ids: string[]) => {
      const links = new Map(ids.map((id) => [id, m.state.linksById.get(id) ?? []]))
      const caseTyped = ids.filter((id) => links.get(id)!.some((link) => link.linkedEntityType === 'case' || link.linkedEntityType === 'grievance'))
      const nonCase = ids.filter((id) => !caseTyped.includes(id) && links.get(id)!.length > 0)
      const named: Set<string> = nonCase.length ? await m.invalidLinks(tx, actor.organizationId, nonCase) : new Set()
      const caseBound = new Set([...caseTyped, ...named])
      return { links, caseBound, caseReads: await m.caseReads(tx, actor, [...caseBound]), memberSubjects: new Set(), grants: new Map() }
    },
  }
})
vi.mock('@/lib/api-auth-guard', () => ({ hasMinRole: m.hasMinRole }))
vi.mock('@/lib/services/case-access-service', () => ({
  getEffectiveCaseAccess: m.getEffectiveCaseAccess,
}))
vi.mock('@/lib/services/document-governance-service', () => ({
  isDocumentVisibleByPolicy: m.isDocumentVisibleByPolicy,
  normalizeDocumentTitle: m.normalizeDocumentTitle,
  toGovernanceLabel: m.toGovernanceLabel,
}))
vi.mock('@/lib/services/document-blob-integrity-service', () => ({
  resolveStoredBlob: m.resolveStoredBlob,
  storedBlobFailure: (error: { code?: string; message?: string }) => ({
    status: error?.code === 'CONTENT_HASH_MISMATCH' ? 'conflict' : 'validation',
    message: error?.message ?? 'Invalid storage payload',
  }),
}))
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.persistAtomicAudit }))
vi.mock('@/lib/documents/uploader-names', () => ({ loadUploaderNames: m.loadUploaderNames }))
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: m.withRLSContext,
}))

async function loadRoute() {
  return import('../documents/repository/route')
}

describe('documents/repository route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetCaller()
    caller.userId = TEST_USER_ID
    caller.organizationId = TEST_ORG_ID
    caller.role = 'member'
    m.resetQueues()
    m.state.blobInUse = false
    m.hasMinRole.mockResolvedValue(true)
    m.invalidLinks.mockReset().mockResolvedValue(new Set())
    m.caseRead.mockReset().mockResolvedValue(true)
    m.bindIntake.mockReset().mockResolvedValue(undefined)
    m.insertValues.mockClear()
    m.requireCaseWrite.mockReset().mockResolvedValue(undefined)
    m.requireExistingCaseWrite.mockReset().mockResolvedValue(null)
    m.resolveCaseLink
      .mockReset()
      .mockImplementation(
        async (_tx, _actor, link: { linkedEntityType?: string; linkedEntityId?: string }) =>
          link.linkedEntityId &&
          (link.linkedEntityType === 'case' || link.linkedEntityType === 'grievance')
            ? {
                kind: link.linkedEntityType === 'case' ? 'claim' : 'grievance',
                id: link.linkedEntityId,
              }
            : null,
      )
    m.checkIntake.mockReset().mockResolvedValue({
      ok: true,
      intake: {
        id: INTAKE,
        storageKey: `documents/${TEST_ORG_ID}/intake/${INTAKE}/owned`,
        contentHash: HASH,
        originalFilename: 'doc1.pdf',
        mimeType: 'application/pdf',
        sizeBytes: BYTES.length,
      },
    })
    m.storageRead.mockReset().mockResolvedValue(Buffer.from(BYTES))
    m.scan
      .mockReset()
      .mockResolvedValue({ status: 'clean', engine: 'clamav', scannedAt: '2026-11-30T00:00:00Z' })
    m.caseReads
      .mockReset()
      .mockImplementation(
        async (_tx, _actor, ids: string[]) => new Map(ids.map((id) => [id, { effect: 'allow' }])),
      )
    m.getEffectiveCaseAccess.mockResolvedValue({
      isPrimaryOwner: true,
      canViewCase: true,
      canViewPrivateDocuments: true,
      canUploadDocuments: true,
    })
    m.toGovernanceLabel.mockImplementation(
      ({ privacyLabel }: { privacyLabel?: string }) => privacyLabel ?? 'team_confidential',
    )
    m.isDocumentVisibleByPolicy.mockReturnValue(true)
    m.normalizeDocumentTitle.mockImplementation(
      (row: { title?: string; name?: string }) => row.title ?? row.name ?? 'Untitled',
    )
    m.resolveStoredBlob.mockResolvedValue({
      fileUrl: 'https://blob.example/test.pdf',
      blobPath: 'org/documents/test.pdf',
      contentHash: 'sha256:test',
    })
    m.persistAtomicAudit.mockResolvedValue(undefined)
    m.loadUploaderNames.mockResolvedValue({})

    m.withRLSContext.mockImplementation(
      async (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
        let insertCall = 0
        const tx = {
          select: vi.fn(() => m.createSelectChain()),
          insert: vi.fn(() => ({
            values: vi.fn((values: unknown) => {
              m.insertValues(values)
              insertCall += 1
              if (insertCall === 1) {
                return {
                  returning: vi.fn(async () => [
                    {
                      id: DOC,
                      title: 'Doc One',
                      filename: 'doc1.pdf',
                      mimeType: 'application/pdf',
                      fileSize: BYTES.length,
                      privacyLabel: 'team_confidential',
                      documentType: 'policy',
                      fileUrl: 'https://private.invalid/never-return',
                      storageKey: 'private-storage-key',
                    },
                  ]),
                }
              }
              if (insertCall === 2) {
                return { returning: vi.fn(async () => [{ id: VERSION }]) }
              }
              return Promise.resolve(undefined)
            }),
          })),
        }
        return fn(tx)
      },
    )
  })

  it('declares a member floor and the case-suite entitlement, and holds no transaction of its own across storage checks', async () => {
    await loadRoute()
    expect(declared.map((options) => options.auth?.minRole)).toEqual(['member', 'member'])
    expect(declared.map((options) => options.entitlement)).toEqual([
      'grievance_case_suite',
      'grievance_case_suite',
    ])
    expect(declared.map((options) => Boolean(options.rlsOrgContext))).toEqual([false, false])
  })

  it('returns forbidden on GET when caller lacks member role', async () => {
    const { GET } = await loadRoute()
    caller.role = 'guest'

    const response = await GET(new NextRequest('http://localhost/api/documents/repository'))

    expect(response.status).toBe(403)
    expect(m.withRLSContext).not.toHaveBeenCalled()
  }, 60000)

  it('returns only visible documents after policy checks', async () => {
    const { GET } = await loadRoute()
    m.queueSelect([
      {
        id: 'doc-1',
        title: 'Doc One',
        name: 'Doc One',
        filename: 'doc1.pdf',
        documentType: 'policy',
        privacyLabel: 'team_confidential',
        uploadedBy: TEST_USER_ID,
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
        updatedAt: new Date('2026-06-01T00:00:00.000Z'),
        linkedEntityType: 'grievance',
        linkedEntityId: '00000000-0000-0000-0000-0000000000aa',
      },
      {
        id: 'doc-2',
        title: 'Doc Two',
        name: 'Doc Two',
        filename: 'doc2.pdf',
        documentType: 'policy',
        privacyLabel: 'highly_sensitive',
        uploadedBy: TEST_USER_ID,
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
        updatedAt: new Date('2026-06-01T00:00:00.000Z'),
        linkedEntityType: 'grievance',
        linkedEntityId: '00000000-0000-0000-0000-0000000000bb',
      },
    ])
    m.caseReads.mockResolvedValueOnce(
      new Map([
        ['doc-1', { effect: 'allow' }],
        ['doc-2', { effect: 'deny' }],
      ]),
    )

    const response = await GET(new NextRequest('http://localhost/api/documents/repository'))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.success).toBe(true)
    expect(payload.data).toHaveLength(1)
    expect(payload.data[0]).toMatchObject({ id: 'doc-1', title: 'Doc One' })
    // Role seniority is not an input to document visibility.
    for (const call of m.isDocumentVisibleByPolicy.mock.calls) {
      expect(call[1]).not.toHaveProperty('isStewardPlus')
    }
  })

  it('names the uploader of each document for a representative, and gives no name for someone who is no longer a member', async () => {
    const { GET } = await loadRoute()
    const row = (id: string, uploadedBy: string) => ({
      id,
      title: id,
      name: id,
      filename: `${id}.pdf`,
      documentType: 'policy',
      privacyLabel: 'team_confidential',
      uploadedBy,
      createdAt: new Date('2026-06-01T00:00:00.000Z'),
      updatedAt: new Date('2026-06-01T00:00:00.000Z'),
      linkedEntityType: null,
      linkedEntityId: null,
    })
    m.queueSelect([row('doc-1', 'u-known'), row('doc-2', 'u-gone')])
    m.loadUploaderNames.mockResolvedValue({ 'u-known': 'Alice Steward' })

    const payload = await (
      await GET(new NextRequest('http://localhost/api/documents/repository'))
    ).json()

    expect(m.loadUploaderNames).toHaveBeenCalledWith(TEST_ORG_ID, ['u-known', 'u-gone'])
    expect(payload.data).toMatchObject([
      { id: 'doc-1', uploadedBy: 'u-known', uploadedByName: 'Alice Steward' },
      { id: 'doc-2', uploadedBy: 'u-gone', uploadedByName: null },
    ])
  })

  it('shows a member neither the uploader id nor a name, and does not look the names up', async () => {
    const { GET } = await loadRoute()
    m.hasMinRole.mockResolvedValue(false)
    m.queueSelect([
      {
        id: 'doc-1',
        title: 'Doc One',
        name: 'Doc One',
        filename: 'doc1.pdf',
        documentType: 'policy',
        privacyLabel: 'team_confidential',
        uploadedBy: 'u-other',
        createdAt: new Date('2026-06-01T00:00:00.000Z'),
        updatedAt: new Date('2026-06-01T00:00:00.000Z'),
        linkedEntityType: null,
        linkedEntityId: null,
      },
    ])

    const payload = await (
      await GET(new NextRequest('http://localhost/api/documents/repository'))
    ).json()

    expect(m.loadUploaderNames).not.toHaveBeenCalled()
    expect(payload.data[0]).not.toHaveProperty('uploadedBy')
    expect(payload.data[0]).not.toHaveProperty('uploadedByName')
  })

  it('answers an unknown label filter as a bad request, not as a database error', async () => {
    const { GET } = await loadRoute()

    const response = await GET(
      new NextRequest('http://localhost/api/documents/repository?label=not_a_label'),
    )

    expect(response.status).toBe(400)
    expect(m.withRLSContext).not.toHaveBeenCalled()
  })

  it('passes the entire case-document page to the canonical per-document reader in one scope', async () => {
    const { GET } = await loadRoute()
    const row = (id: string) => ({
      id,
      title: id,
      name: id,
      filename: `${id}.pdf`,
      documentType: 'policy',
      privacyLabel: 'team_confidential',
      uploadedBy: TEST_USER_ID,
      createdAt: new Date('2026-06-01T00:00:00.000Z'),
      updatedAt: new Date('2026-06-01T00:00:00.000Z'),
      linkedEntityType: 'grievance',
      linkedEntityId: '00000000-0000-0000-0000-0000000000aa',
    })
    m.queueSelect([row('doc-1'), row('doc-2'), row('doc-3')])

    const response = await GET(new NextRequest('http://localhost/api/documents/repository'))

    expect(response.status).toBe(200)
    expect((await response.json()).data).toHaveLength(3)
    expect(m.caseReads).toHaveBeenCalledTimes(1)
    expect(m.caseReads).toHaveBeenCalledWith(
      expect.anything(),
      { organizationId: TEST_ORG_ID, userId: TEST_USER_ID },
      ['doc-1', 'doc-2', 'doc-3'],
    )
  })

  it('list decides an inherited non-case label naming a case by that case, never by organization-level visibility', async () => {
    const { GET } = await loadRoute()
    const mislabelled = () => m.queueSelect([
      {
        id: 'bad-link',
        title: 'Case record under another label',
        linkedEntityType: 'other',
        linkedEntityId: CASE_ID,
        privacyLabel: 'public_internal',
        uploadedBy: TEST_USER_ID,
      },
    ])
    mislabelled()
    m.invalidLinks.mockResolvedValue(new Set(['bad-link']))
    m.caseReads.mockResolvedValueOnce(new Map([['bad-link', { effect: 'deny' }]]))
    const refused = await GET(new NextRequest('https://app.example.test/api/documents/repository'))
    expect(refused.status).toBe(200)
    expect((await refused.json()).data).toEqual([])
    expect(m.invalidLinks).toHaveBeenCalledWith(expect.anything(), TEST_ORG_ID, ['bad-link'])
    expect(m.caseReads).toHaveBeenLastCalledWith(expect.anything(), { organizationId: TEST_ORG_ID, userId: TEST_USER_ID }, ['bad-link'])
    expect(m.isDocumentVisibleByPolicy).not.toHaveBeenCalled()
    m.resetQueues()
    mislabelled()
    const allowed = await GET(new NextRequest('https://app.example.test/api/documents/repository'))
    expect((await allowed.json()).data).toMatchObject([{ id: 'bad-link' }])
    expect(m.isDocumentVisibleByPolicy).not.toHaveBeenCalled()
  })

  it('lists a document joined to two links once, decided on both', async () => {
    const { GET } = await loadRoute()
    const OTHER_CASE = '00000000-0000-0000-0000-0000000000bb'
    const row = (linkedEntityId: string) => ({
      id: 'two-cases', title: 'Two cases', name: 'Two cases', filename: 'two.pdf', documentType: 'evidence',
      privacyLabel: 'case_restricted', uploadedBy: TEST_USER_ID, linkedEntityType: 'case', linkedEntityId,
    })
    m.queueSelect([row(CASE_ID), row(OTHER_CASE)])
    m.caseReads.mockResolvedValueOnce(new Map([['two-cases', { effect: 'allow' }]]))
    const payload = await (await GET(new NextRequest('https://app.example.test/api/documents/repository'))).json()
    expect(payload.data).toHaveLength(1)
    expect(m.caseReads).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), ['two-cases'])
  })

  const body = {
    title: 'Doc One',
    filename: 'doc1.pdf',
    intakeId: INTAKE,
    documentType: 'policy',
    privacyLabel: 'team_confidential',
  }
  const create = (changes: Record<string, unknown> = {}) =>
    new NextRequest('http://localhost/api/documents/repository', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ...changes }),
    })
  it('refuses reserved own-submission type, raw URLs/blob references and fake inline checksum before admission', async () => {
    const { POST } = await loadRoute()
    for (const changes of [
      { documentType: 'member_submission' },
      { intakeId: undefined, fileUrl: 'https://owned.invalid/file.pdf' },
      { intakeId: undefined, blobPath: 'documents/owned/file.pdf' },
      { contentHash: 'manual:123' },
      { intakeId: INTAKE, fileUrl: 'https://owned.invalid/file.pdf' },
    ])
      expect((await POST(create(changes))).status).toBe(400)
    expect(m.checkIntake).not.toHaveBeenCalled()
    expect(m.persistAtomicAudit).not.toHaveBeenCalled()
  })
  it('requires member floor and validates metadata before authority or byte ports', async () => {
    const { POST } = await loadRoute()
    caller.role = 'guest'
    expect((await POST(create())).status).toBe(403)
    caller.role = 'member'
    expect((await POST(create({ title: '' }))).status).toBe(400)
    expect(m.checkIntake).not.toHaveBeenCalled()
    expect(m.storageRead).not.toHaveBeenCalled()
  })
  it('propagates intake ownership/expiry refusal without scanning or storing a document', async () => {
    const { POST } = await loadRoute()
    m.checkIntake.mockResolvedValueOnce({ ok: false, kind: 'not_found' })
    expect((await POST(create())).status).toBe(404)
    m.checkIntake.mockResolvedValueOnce({ ok: false, kind: 'expired' })
    expect((await POST(create())).status).toBe(409)
    expect(m.scan).not.toHaveBeenCalled()
    expect(m.insertValues).not.toHaveBeenCalled()
  })
  it('rejects actual readback bytes that do not match the source tuple', async () => {
    const { POST } = await loadRoute()
    m.storageRead.mockResolvedValueOnce(Buffer.from('changed'))
    expect((await POST(create())).status).toBe(409)
    expect(m.scan).not.toHaveBeenCalled()
    expect(m.bindIntake).not.toHaveBeenCalled()
    expect(m.persistAtomicAudit).not.toHaveBeenCalled()
  })
  it.each([
    ['infected', 400],
    ['unavailable', 503],
  ] as const)('fails closed for controlled %s scanner result', async (status, code) => {
    const { POST } = await loadRoute()
    m.scan.mockResolvedValueOnce({ status, engine: 'clamav' })
    expect((await POST(create())).status).toBe(code)
    expect(m.insertValues).not.toHaveBeenCalled()
    expect(m.bindIntake).not.toHaveBeenCalled()
  })
  it('refuses storage object reuse instead of creating a second document', async () => {
    const { POST } = await loadRoute()
    m.state.blobInUse = true
    expect((await POST(create())).status).toBe(409)
    expect(m.insertValues).not.toHaveBeenCalled()
    expect(m.persistAtomicAudit).not.toHaveBeenCalled()
  })
  it('passes typed target authority both before storage and in the write TX, records actual tuple and projects only safe metadata', async () => {
    const { POST } = await loadRoute()
    const response = await POST(
      create({
        linkedEntityType: 'grievance',
        linkedEntityId: CASE_ID,
        mimeType: 'text/plain',
        filename: 'client-claim.txt',
      }),
    )
    expect(response.status).toBe(200)
    const json = await response.json()
    expect(json.data).toMatchObject({
      id: DOC,
      versionId: VERSION,
      replay: false,
      filename: 'doc1.pdf',
      mimeType: 'application/pdf',
      fileSize: BYTES.length,
    })
    for (const key of ['fileUrl', 'storageKey', 'blobPath'])
      expect(json.data).not.toHaveProperty(key)
    expect(m.requireCaseWrite).toHaveBeenCalledTimes(2)
    for (const call of m.requireCaseWrite.mock.calls)
      expect(call.slice(1)).toEqual([
        { organizationId: TEST_ORG_ID, userId: TEST_USER_ID },
        { kind: 'grievance', id: CASE_ID },
      ])
    const auditTx = m.persistAtomicAudit.mock.calls[0][0]
    expect(m.requireCaseWrite.mock.calls[1][0]).toBe(auditTx)
    expect(m.bindIntake).toHaveBeenCalledWith(auditTx, {
      organizationId: TEST_ORG_ID,
      userId: TEST_USER_ID,
      intakeId: INTAKE,
      documentId: DOC,
      versionId: VERSION,
    })
    expect(m.insertValues.mock.calls[0][0]).toMatchObject({
      filename: 'doc1.pdf',
      mimeType: 'application/pdf',
      fileSize: BYTES.length,
    })
    expect(m.insertValues.mock.calls[1][0]).toMatchObject({
      documentId: DOC,
      versionNo: 1,
      contentHash: HASH,
    })
  })
  it('denied preflight does not reach byte/scanner ports or writes', async () => {
    const { POST } = await loadRoute()
    const { ApiError } = await import('@/lib/api/errors')
    m.requireCaseWrite.mockRejectedValueOnce(ApiError.notFound('Case'))
    expect((await POST(create({ linkedEntityType: 'case', linkedEntityId: CASE_ID }))).status).toBe(
      404,
    )
    expect(m.checkIntake).not.toHaveBeenCalled()
    expect(m.storageRead).not.toHaveBeenCalled()
    expect(m.insertValues).not.toHaveBeenCalled()
  })
  it('rechecks final action after scanning and stops if authority changed', async () => {
    const { POST } = await loadRoute()
    const { ApiError } = await import('@/lib/api/errors')
    m.requireCaseWrite
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(ApiError.forbidden('Action revoked during storage checks'))
    expect((await POST(create({ linkedEntityType: 'case', linkedEntityId: CASE_ID }))).status).toBe(
      403,
    )
    expect(m.scan).toHaveBeenCalledTimes(1)
    expect(m.requireCaseWrite.mock.invocationCallOrder[1]).toBeGreaterThan(
      m.scan.mock.invocationCallOrder[0],
    )
    expect(m.insertValues).not.toHaveBeenCalled()
    expect(m.bindIntake).not.toHaveBeenCalled()
  })
  it('does not reinterpret another entity label as a case alias even when the actor could upload to that case', async () => {
    const { POST } = await loadRoute()
    const { ApiError } = await import('@/lib/api/errors')
    for (const linkedEntityType of [
      'member',
      'other',
      'policy_library',
      'template_library',
      'collective_agreement',
    ]) {
      m.resolveCaseLink.mockRejectedValueOnce(
        ApiError.badRequest('Matching typed public case identifier required'),
      )
      expect((await POST(create({ linkedEntityType, linkedEntityId: CASE_ID }))).status).toBe(400)
    }
    expect(m.checkIntake).not.toHaveBeenCalled()
    expect(m.requireCaseWrite).not.toHaveBeenCalled()
  })
  it('preserves valid unlinked creation without a fictional case target', async () => {
    const { POST } = await loadRoute()
    expect((await POST(create())).status).toBe(200)
    expect(m.requireCaseWrite).not.toHaveBeenCalled()
    expect(m.bindIntake).toHaveBeenCalledTimes(1)
  })
  it('replays same accepted version/current typed link after fresh action and read checks, without duplicate scan/insert/audit', async () => {
    const { POST } = await loadRoute()
    const intake = {
      id: INTAKE,
      storageKey: 'owned-intake-key',
      contentHash: HASH,
      acceptedDocumentId: DOC,
      acceptedVersionId: VERSION,
    }
    m.checkIntake.mockResolvedValueOnce({ ok: true, replay: true, intake })
    m.state.linksById.set(DOC, [{ linkedEntityType: 'grievance', linkedEntityId: CASE_ID }])
    m.queueSelect(
      [{ id: VERSION }],
      [{ type: 'grievance', id: CASE_ID }],
      [
        {
          id: DOC,
          title: 'Doc One',
          filename: 'doc1.pdf',
          mimeType: 'application/pdf',
          fileSize: BYTES.length,
          privacyLabel: 'team_confidential',
          documentType: 'policy',
        },
      ],
    )
    const response = await POST(create({ linkedEntityType: 'grievance', linkedEntityId: CASE_ID }))
    expect(response.status).toBe(200)
    expect((await response.json()).data).toMatchObject({
      id: DOC,
      versionId: VERSION,
      replay: true,
    })
    // The replay is authorized on the committed document's own case link, not on the replayed payload.
    expect(m.requireExistingCaseWrite).toHaveBeenLastCalledWith(
      expect.anything(),
      { organizationId: TEST_ORG_ID, userId: TEST_USER_ID },
      DOC,
      'upload',
    )
    expect(m.caseReads).toHaveBeenLastCalledWith(expect.anything(), { organizationId: TEST_ORG_ID, userId: TEST_USER_ID }, [DOC])
    expect(m.scan).not.toHaveBeenCalled()
    expect(m.insertValues).not.toHaveBeenCalled()
    expect(m.persistAtomicAudit).not.toHaveBeenCalled()
  })
  it('does not reuse an accepted receipt with missing version/changed context and propagates real port infrastructure errors', async () => {
    const { POST } = await loadRoute()
    m.checkIntake.mockResolvedValueOnce({
      ok: true,
      replay: true,
      intake: { acceptedDocumentId: DOC, acceptedVersionId: VERSION },
    })
    m.queueSelect([])
    expect((await POST(create())).status).toBe(409)
    m.checkIntake.mockRejectedValueOnce(new Error('Controlled reader unavailable'))
    expect((await POST(create())).status).toBe(503)
    expect(m.insertValues).not.toHaveBeenCalled()
  })
})
