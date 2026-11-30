import { NextRequest } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  db: { select: vi.fn() },
  selectQueue: [] as unknown[][],
  getEffectiveCaseAccess: vi.fn(),
  caseReads: vi.fn(),
  listCaseCollaborators: vi.fn(),
  isDocumentVisibleByPolicy: vi.fn(),
  toGovernanceLabel: vi.fn(),
  trackPilotEvent: vi.fn(),
  requireKernelCaseAction: vi.fn(),
  getCaseActor: vi.fn(),
}))

vi.mock(
  '@/lib/api/framework',
  async () => (await import('./support/with-api-stub')).frameworkModule,
)
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: async (a: any, b?: any) => {
    const fn = typeof a === 'function' ? a : b
    return fn({})
  },
  withSystemContext: async (fn: any) => fn({}),
}))

vi.mock('@/db/db', () => ({ db: m.db }))
vi.mock('@/lib/services/case-access-service', () => ({
  getEffectiveCaseAccess: m.getEffectiveCaseAccess,
  listCaseCollaborators: m.listCaseCollaborators,
}))
vi.mock('@/lib/documents/case-document-read', () => ({ caseDocumentReadDecisionsIn: m.caseReads }))
vi.mock('@/lib/services/document-governance-service', () => ({
  isDocumentVisibleByPolicy: m.isDocumentVisibleByPolicy,
  toGovernanceLabel: m.toGovernanceLabel,
}))
vi.mock('@/lib/services/pilot-tracking', () => ({ trackPilotEvent: m.trackPilotEvent }))
vi.mock('@/lib/cases/case-authorization', () => ({
  requireKernelCaseAction: m.requireKernelCaseAction,
  getCaseActor: m.getCaseActor,
}))

const { caller, declared, resetCaller } = await import('./support/with-api-stub')

async function loadRoute() {
  return import('../grievances/[id]/route')
}

const G = '22222222-2222-4222-8222-222222222222'

describe('grievances/[id] route', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetCaller()
    caller.params = { id: G }
    m.selectQueue = []
    m.getEffectiveCaseAccess.mockResolvedValue({
      canViewCase: true,
      canManageAssignments: true,
      isPrimaryOwner: true,
      canViewPrivateDocuments: true,
    })
    m.listCaseCollaborators.mockResolvedValue([{ id: 'k1', userId: 'u1', relation: 'assignee' }])
    m.isDocumentVisibleByPolicy.mockReturnValue(true)
    m.caseReads
      .mockReset()
      .mockImplementation(
        async (_tx, _actor, ids: string[]) => new Map(ids.map((id) => [id, { effect: 'allow' }])),
      )
    m.toGovernanceLabel.mockReturnValue('internal')
    m.trackPilotEvent.mockResolvedValue(undefined)
    m.requireKernelCaseAction.mockResolvedValue(undefined)
    m.getCaseActor.mockResolvedValue({ userId: 'u1', organizationId: 'org_1', role: 'steward' })

    const createSelectChain = () => {
      const chain: any = {
        from: vi.fn(() => chain),
        where: vi.fn(() => chain),
        innerJoin: vi.fn(() => chain),
        orderBy: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        then: (resolve: (value: unknown[]) => unknown, reject: (reason: unknown) => unknown) =>
          Promise.resolve((m.selectQueue.shift() ?? []) as unknown[]).then(resolve, reject),
      }
      return chain
    }

    m.db.select = vi.fn().mockImplementation(() => createSelectChain())
  })

  it('declares what it asks of the wrapper: a member, the case-suite entitlement and a tenant transaction', async () => {
    await loadRoute()
    const config = declared.find(
      (entry) =>
        entry.openapi?.summary === 'Fetch a grievance with its events and governed documents',
    )
    expect(config?.auth).toEqual({ required: true, minRole: 'member' })
    expect(config?.entitlement).toBe('grievance_case_suite')
    expect(config?.rlsOrgContext).toBe(true)
  })

  it('returns validation error when the id is not a uuid, without querying', async () => {
    caller.params = { id: 'x' }
    const { GET } = await loadRoute()
    const response = await GET(new NextRequest('http://localhost/api/grievances/x'))
    expect(response.status).toBe(400)
    expect(m.db.select).not.toHaveBeenCalled()
  })

  it('returns forbidden below the member role', async () => {
    caller.role = 'guest'
    const { GET } = await loadRoute()
    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))
    expect(response.status).toBe(403)
    expect(m.db.select).not.toHaveBeenCalled()
  })

  it('returns not found when the grievance is missing', async () => {
    const { GET } = await loadRoute()
    m.selectQueue = [[]]

    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))

    expect(response.status).toBe(404)
  })

  it('returns grievance details payload', async () => {
    const { GET } = await loadRoute()
    m.selectQueue = [
      [{ id: G, createdBy: 'u1', unionRepId: 'u1', organizationId: 'org_1' }],
      [],
      [],
      [],
      [],
    ]

    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))
    const payload = await response.json()

    expect(response.status).toBe(200)
    expect(payload.data).toMatchObject({ id: G, createdBy: 'u1', primaryLroId: 'u1' })
    expect(m.listCaseCollaborators).toHaveBeenCalled()
    expect(m.trackPilotEvent).not.toHaveBeenCalled()
  })

  it('projects live authorized actions using stored facts and prevents caching that authority', async () => {
    const { GET } = await loadRoute()
    const old = new Date(Date.now() - 9 * 86400000)
    m.getEffectiveCaseAccess.mockResolvedValue({
      canViewCase: true,
      canTransition: true,
      ownerOnly: { canCloseCase: true },
    })
    m.selectQueue = [
      [
        {
          id: G,
          status: 'settled',
          createdAt: old,
          updatedAt: new Date(),
          priority: 'medium',
          description: 'Recorded synthetic resolution documentation.',
          unionRepId: 'u1',
        },
      ],
      [],
      [],
      [],
    ]
    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))
    expect(response.status).toBe(200)
    expect((await response.json()).data.allowedStatuses).toContain('closed')
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  })

  it('returns forbidden for a steward-level user with no ownership, grant or authorship', async () => {
    const { GET } = await loadRoute()

    // Seniority must not open the file.
    m.getEffectiveCaseAccess.mockResolvedValueOnce({
      canViewCase: false,
      canManageAssignments: false,
      isPrimaryOwner: false,
      canViewPrivateDocuments: false,
    })
    m.selectQueue = [
      [{ id: G, createdBy: 'other_user', unionRepId: 'u2', organizationId: 'org_1' }],
    ]
    const { ApiError } = await import('@/lib/api/errors')
    m.requireKernelCaseAction.mockRejectedValueOnce(ApiError.forbidden())

    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))

    expect(response.status).toBe(403)
    expect(m.selectQueue).toHaveLength(0)
    expect(m.trackPilotEvent).not.toHaveBeenCalled()
  })

  it('returns represented-member progress after a kernel allow without staff notes, working documents or strategy', async () => {
    const { GET } = await loadRoute()
    m.getEffectiveCaseAccess.mockResolvedValueOnce({
      canViewCase: false,
      isPrimaryOwner: false,
      canViewPrivateDocuments: false,
    })
    m.selectQueue = [
      [
        {
          id: G,
          createdBy: 'staff-converter',
          grievantId: 'u1',
          organizationId: 'org_1',
          title: 'Synthetic case',
          description: 'Own submission',
          background: 'Internal strategy',
        },
      ],
      [
        {
          id: 'event-1',
          eventType: 'note_added',
          actorUserId: 'staff',
          notes: 'Internal staff note',
          createdAt: '2026-11-14',
        },
      ],
      [],
      [],
    ]
    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data).toMatchObject({
      title: 'Synthetic case',
      events: [{ notes: null }],
      documents: [],
      collaborators: [],
      effectiveAccess: { canViewCase: true, canViewInternal: false },
    })
    expect(body.data).not.toHaveProperty('background')
    expect(JSON.stringify(body)).not.toContain('Internal staff note')
    expect(m.requireKernelCaseAction).toHaveBeenCalledWith(
      expect.anything(),
      { userId: 'u1', organizationId: 'org_1' },
      G,
      'case:read',
    )
  })

  it('withholds even self-authored internal notes after a converter loses case authority', async () => {
    const { GET } = await loadRoute()
    m.getEffectiveCaseAccess.mockResolvedValueOnce({
      canViewCase: false,
      isPrimaryOwner: false,
      canViewPrivateDocuments: false,
    })
    m.selectQueue = [
      [
        {
          id: G,
          createdBy: 'u1',
          grievantId: 'represented-member',
          organizationId: 'org_1',
          title: 'Converted case',
        },
      ],
      [
        {
          id: 'private-event',
          eventType: 'status_changed',
          actorUserId: 'u1',
          notes: 'INTERNAL prior representative strategy',
          createdAt: '2026-11-14',
        },
      ],
      [],
      [],
    ]
    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.effectiveAccess.canViewInternal).toBe(false)
    expect(body.data.events).toEqual([
      { id: 'private-event', eventType: 'status_changed', createdAt: '2026-11-14', notes: null },
    ])
    expect(JSON.stringify(body)).not.toContain('INTERNAL prior representative strategy')
    expect(m.requireKernelCaseAction).toHaveBeenCalled()
  })

  it('uses actual typed per-document decisions, withholds denied records and never returns stored URLs or keys', async () => {
    const { GET } = await loadRoute()
    m.selectQueue = [
      [{ id: G, organizationId: 'org_1', createdBy: 'u2' }],
      [],
      [
        {
          id: 'doc-1',
          title: 'Allowed source',
          privacyLabel: 'team_confidential',
          uploadedBy: 'staff',
          fileUrl: 'https://secret.invalid/never-issue',
          storageKey: undefined,
        },
        {
          id: 'doc-2',
          title: 'Withheld medical source',
          privacyLabel: 'case_restricted',
          fileUrl: 'https://secret.invalid/withheld',
        },
      ],
    ]
    m.caseReads.mockResolvedValueOnce(
      new Map([
        ['doc-1', { effect: 'allow' }],
        ['doc-2', { effect: 'deny' }],
      ]),
    )
    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data.governedDocuments).toEqual([
      expect.objectContaining({ id: 'doc-1', fileUrl: '/api/documents/doc-1/download' }),
    ])
    expect(body.data.documents).toEqual(body.data.governedDocuments)
    expect(JSON.stringify(body)).not.toContain('secret.invalid')
    expect(JSON.stringify(body)).not.toContain('Withheld medical source')
    expect(m.caseReads).toHaveBeenCalledWith(
      expect.anything(),
      { organizationId: 'org_1', userId: 'u1' },
      ['doc-1', 'doc-2'],
    )
    expect(m.isDocumentVisibleByPolicy).not.toHaveBeenCalled()
    expect(m.trackPilotEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        eventType: 'document_accessed',
        metadata: { grievanceId: G, governedCount: 1 },
      }),
    )
  })
  it('does not treat an unavailable canonical document reader as an empty successful file', async () => {
    const { GET } = await loadRoute()
    m.selectQueue = [
      [{ id: G, organizationId: 'org_1' }],
      [],
      [{ id: 'doc-1', fileUrl: 'https://secret.invalid' }],
    ]
    m.caseReads.mockRejectedValueOnce(new Error('Controlled canonical document reader unavailable'))
    expect((await GET(new NextRequest(`http://localhost/api/grievances/${G}`))).status).toBe(500)
    expect(m.trackPilotEvent).not.toHaveBeenCalled()
  })

  it('returns internal error when query execution fails', async () => {
    const { GET } = await loadRoute()
    m.db.select.mockImplementationOnce(() => {
      throw new Error('db failure')
    })

    const response = await GET(new NextRequest(`http://localhost/api/grievances/${G}`))

    expect(response.status).toBe(500)
  })
})
