import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Actual route exports and withApi authentication; only identity and effect ports are controlled.
 * A bypass reaches a throwing effect port and fails, rather than simulating an authenticated handler. */
const ports = vi.hoisted(() => ({
  identity: vi.fn(),
  database: vi.fn(() => { throw Error('Unexpected database access before authorization') }),
  transaction: vi.fn<(_scope: unknown, _work: () => unknown) => unknown>(() => { throw Error('Unexpected transaction before authorization') }),
  mutation: vi.fn(() => { throw Error('Unexpected business effect before authorization') }),
  entitlement: vi.fn(),
  limiter: vi.fn(async () => ({ allowed: true })),
}))
vi.mock('@/lib/api-auth-guard', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api-auth-guard')>(), getCurrentUser: ports.identity,
}))
vi.mock('@/db/db', () => ({ db: {
  select: ports.database, insert: ports.database, update: ports.database,
  delete: ports.database, execute: ports.database, transaction: ports.database,
} }))
vi.mock('@/lib/db/with-rls-context', () => ({
  withRLSContext: ports.transaction, withSystemContext: ports.database, validateRLSContext: ports.database,
}))
vi.mock('@/db/tenant-context-storage', () => ({ getActiveTenantDb: () => undefined }))
vi.mock('@/lib/rate-limiter', () => ({
  checkRateLimit: ports.limiter, createRateLimitHeaders: () => ({}), RATE_LIMITS: { DEFAULT_API_ORG: {} },
}))
vi.mock('@/services/platform-economics/entitlement-guard', () => ({
  requireEntitlement: ports.entitlement, PLATFORM_MODULES: {},
}))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/operations/incident-control', () => ({ changeOperationalIncident: ports.mutation }))
vi.mock('@/lib/procedural-rules/grievance-procedure', () => ({
  computeGrievanceDeadline: ports.mutation, resolveProceduralException: ports.mutation,
  voidProceduralFact: ports.mutation, recordProceduralFact: ports.mutation,
}))
vi.mock('@/lib/services/deadline-confirmation-service', () => ({
  confirmDeadline: ports.mutation, overrideDeadline: ports.mutation, supersedeDeadline: ports.mutation,
}))
vi.mock('@/lib/representation-workflows/external-recipient-link-service', () => ({
  recordExternalRecipientLink: ports.mutation, readExternalRecipientContext: ports.mutation,
  readExternalRecipientLink: ports.mutation, listExternalRecipientLinks: ports.mutation,
}))
vi.mock('@/lib/representation-workflows/external-recipient-service', () => ({
  createExternalRecipientCode: ports.mutation, readExternalRecipientCode: ports.mutation,
  listExternalRecipientCodes: ports.mutation, revokeExternalRecipientCode: ports.mutation,
}))
vi.mock('@/lib/health-safety/workflows', () => ({
  handleCommitteeContext: ports.mutation, listCommitteeContexts: ports.mutation,
  proposeCommitteeContext: ports.mutation, handleIntakeFollowup: ports.mutation,
}))
vi.mock('@/lib/representation-workflows/external-packet-prepare-service', () => ({
  prepareExternalPacket: ports.mutation, externalPacketChoices: ports.mutation,
}))
vi.mock('@/lib/representation-workflows/external-packet-lifecycle-service', () => ({
  listExternalPackets: ports.mutation, readExternalPacket: ports.mutation,
  consentExternalPacket: ports.mutation, approveExternalPacket: ports.mutation,
  issueExternalPacket: ports.mutation, revokeExternalPacket: ports.mutation,
  acknowledgeExternalPacket: ports.mutation,
}))
vi.mock('@/lib/representation-workflows/external-packet-release-service', () => ({ releaseExternalPacket: ports.mutation }))
vi.mock('@/lib/platform/platform-staff', () => ({ requirePlatformStaffAuthority: ports.mutation }))
vi.mock('@/lib/institution-exit/service', () => ({
  InstitutionExitError: class extends Error {},
  openInstitutionExitIn: ports.mutation, listInstitutionExitsIn: ports.mutation,
  readInstitutionExitIn: ports.mutation, assessInstitutionExitIn: ports.mutation,
  checkpointInstitutionExitIn: ports.mutation, recordSelectedCaseReceiptIn: ports.mutation,
  cancelInstitutionExitIn: ports.mutation, observeInstitutionExitCaseIn: ports.mutation,
}))

const id = '11111111-1111-4111-8111-111111111111'
const org = '22222222-2222-4222-8222-222222222222'
type Handler = (request: NextRequest, context?: { params: Promise<Record<string, string>> }) => Promise<Response>
type RouteCase = { path: string; method: string; load: () => Promise<Handler> }
const mutations: RouteCase[] = [
  { path: `admin/operations/incidents/${id}`, method: 'POST', load: async () => (await import('../admin/operations/incidents/[id]/route')).POST },
  { path: `cases/${id}/procedure/calculate`, method: 'POST', load: async () => (await import('../cases/[caseId]/procedure/calculate/route')).POST },
  { path: `cases/${id}/procedure/exceptions/${id}`, method: 'POST', load: async () => (await import('../cases/[caseId]/procedure/exceptions/[exceptionId]/route')).POST },
  { path: `cases/${id}/procedure/facts/${id}/void`, method: 'POST', load: async () => (await import('../cases/[caseId]/procedure/facts/[factId]/void/route')).POST },
  { path: `cases/${id}/procedure/facts`, method: 'POST', load: async () => (await import('../cases/[caseId]/procedure/facts/route')).POST },
  { path: `claim-deadlines/${id}/confirmation`, method: 'POST', load: async () => (await import('../claim-deadlines/[id]/confirmation/route')).POST },
  { path: `grievances/${id}/external-recipients`, method: 'POST', load: async () => (await import('../grievances/[id]/external-recipients/route')).POST },
  { path: `health-safety/committee-contexts/${id}`, method: 'PATCH', load: async () => (await import('../health-safety/committee-contexts/[id]/route')).PATCH },
  { path: 'health-safety/committee-contexts', method: 'POST', load: async () => (await import('../health-safety/committee-contexts/route')).POST },
  { path: `health-safety/intake-followups/${id}`, method: 'PATCH', load: async () => (await import('../health-safety/intake-followups/[id]/route')).PATCH },
  { path: 'representation/recipient-code', method: 'POST', load: async () => (await import('../representation/recipient-code/route')).POST },
  { path: 'representation/recipient-code', method: 'DELETE', load: async () => (await import('../representation/recipient-code/route')).DELETE },
  { path: 'institution-exit/requests', method: 'POST', load: async () => (await import('../institution-exit/requests/route')).POST },
  { path: `institution-exit/requests/${id}/assess`, method: 'POST', load: async () => (await import('../institution-exit/requests/[id]/assess/route')).POST },
  { path: `institution-exit/requests/${id}/cancel`, method: 'POST', load: async () => (await import('../institution-exit/requests/[id]/cancel/route')).POST },
  { path: `institution-exit/requests/${id}/checkpoint`, method: 'POST', load: async () => (await import('../institution-exit/requests/[id]/checkpoint/route')).POST },
  { path: `institution-exit/requests/${id}/observe-case`, method: 'POST', load: async () => (await import('../institution-exit/requests/[id]/observe-case/route')).POST },
  { path: `institution-exit/requests/${id}/selected-receipt`, method: 'POST', load: async () => (await import('../institution-exit/requests/[id]/selected-receipt/route')).POST },
]
const externalPackets: RouteCase[] = [
  { path: `grievances/${id}/external-packets`, method: 'GET', load: async () => (await import('../grievances/[id]/external-packets/route')).GET },
  { path: `grievances/${id}/external-packets`, method: 'POST', load: async () => (await import('../grievances/[id]/external-packets/route')).POST },
  { path: 'representation/external-packets', method: 'GET', load: async () => (await import('../representation/external-packets/route')).GET },
  { path: `representation/external-packets/${id}`, method: 'GET', load: async () => (await import('../representation/external-packets/[id]/route')).GET },
  { path: `representation/external-packets/${id}/actions`, method: 'POST', load: async () => (await import('../representation/external-packets/[id]/actions/route')).POST },
  { path: `representation/external-packets/${id}/download`, method: 'POST', load: async () => (await import('../representation/external-packets/[id]/download/route')).POST },
]
const request = (row: RouteCase, headers: Record<string, string> = {}) => new NextRequest(`http://localhost/api/${row.path}`, {
  method: row.method, headers: { 'content-type': 'application/json', origin: 'http://localhost', ...headers },
  ...(row.method === 'GET' ? {} : { body: JSON.stringify({ operationId: id }) }),
})
const parameters = () => ({ params: Promise.resolve({ id, caseId: id, factId: id, exceptionId: id }) })
const noEffects = () => {
  expect(ports.database).not.toHaveBeenCalled()
  expect(ports.transaction).not.toHaveBeenCalled()
  expect(ports.mutation).not.toHaveBeenCalled()
  expect(ports.entitlement).not.toHaveBeenCalled()
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
  ports.identity.mockResolvedValue(null)
  ports.transaction.mockImplementation(() => { throw Error('Unexpected transaction before authorization') })
})
afterEach(() => vi.unstubAllEnvs())

describe('actual mutation routes refuse absent canonical authority', () => {
  it.each(mutations)('$method $path refuses an unauthenticated caller before any effect', async row => {
    const response = await (await row.load())(request(row), parameters())
    expect(response.status).toBe(401)
    expect(ports.identity).toHaveBeenCalledOnce()
    expect((await response.json()).code).toBe('AUTH_REQUIRED')
    noEffects()
  })
  it.each(mutations)('$method $path refuses a caller without an organization before any effect', async row => {
    ports.identity.mockResolvedValue({ id: 'canonical-person', organizationId: null, role: 'president' })
    const response = await (await row.load())(request(row), parameters())
    expect(response.status).toBe(403)
    expect(ports.identity).toHaveBeenCalledOnce()
    noEffects()
  })
})

describe('institution-exit factory transport denial through actual HTTP exports', () => {
  it.each(mutations.filter(row => row.path.startsWith('institution-exit/')))('$method $path refuses cross-site input before its service transaction', async row => {
    ports.identity.mockResolvedValue({ id: 'canonical-person', organizationId: org, role: 'president' })
    // Allow the ordinary outer framework scope; a second service scope is forbidden by this request.
    ports.transaction.mockImplementation(async (_scope: unknown, work: () => unknown) => work())
    const response = await (await row.load())(request(row, { origin: 'https://foreign.example' }), parameters())
    expect(response.status).toBe(403)
    expect(ports.transaction).toHaveBeenCalledOnce()
    expect(ports.database).not.toHaveBeenCalled()
    expect(ports.mutation).not.toHaveBeenCalled()
  })
})


describe('actual external packet route exports preserve canonical identity and tenant denials', () => {
  it.each(externalPackets)('$method $path refuses absent identity before data, entitlement or purpose effects', async row => {
    const response = await (await row.load())(request(row), parameters())
    expect(response.status).toBe(401)
    expect(ports.identity).toHaveBeenCalledOnce()
    expect((await response.json()).code).toBe('AUTH_REQUIRED')
    noEffects()
  })
  it.each(externalPackets)('$method $path refuses an identity without a current organization before effects', async row => {
    ports.identity.mockResolvedValue({ id: 'canonical-person', organizationId: null, role: 'president' })
    const response = await (await row.load())(request(row), parameters())
    expect(response.status).toBe(403)
    expect(ports.identity).toHaveBeenCalledOnce()
    noEffects()
  })
})
