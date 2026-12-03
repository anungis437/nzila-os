/** Real withApi body validation; identity/storage collaborators are isolated. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const m = vi.hoisted(() => ({ create: vi.fn(), update: vi.fn(), get: vi.fn(), audit: vi.fn(),
  select: vi.fn(), insert: vi.fn(), write: vi.fn(), values: vi.fn(), set: vi.fn() }))
vi.mock('@/lib/api/framework', async () => ({ withApi: (await import('@/lib/api/with-api')).withApi,
  z: (await import('zod')).z, ApiError: (await import('@/lib/api/errors')).ApiError }))
vi.mock('@nzila/platform-auth/org-binding', () => ({ AuthOrgBindingError: class extends Error {} }))
vi.mock('@/lib/audit-logger', () => ({ AuditEventType: {}, AuditSeverity: {}, auditLog: vi.fn() }))
vi.mock('@/lib/auth/canonical-bootstrap', () => ({ currentStateContextEnabled: () => false }))
vi.mock('@/lib/api-auth-guard', () => ({ ROLE_HIERARCHY: { member: 10, steward: 30, officer: 50, admin: 90 },
  normalizeRole: (role: string) => role,
  getCurrentUser: async () => ({ id: 'test-user', role: 'admin', organizationId: 'test-org' }) }))
vi.mock('@/lib/organization-utils', () => ({ getOrganizationIdForUser: async () => 'test-org' }))
vi.mock('@/lib/auth/rbac-server', () => ({ getUserRole: async () => 'admin' }))
vi.mock('@/lib/rate-limiter', () => ({ checkRateLimit: async () => ({ allowed: true }),
  createRateLimitHeaders: () => ({}), RATE_LIMITS: { DEFAULT_API_ORG: {} } }))
vi.mock('@/services/platform-economics/entitlement-guard', () => ({ requireEntitlement: async () => undefined }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn(), debug: vi.fn() } }))
vi.mock('@/lib/services/voting-service', () => ({ createVotingSession: m.create, updateVotingSession: m.update,
  getVotingSessionById: m.get, listVotingSessions: vi.fn(), deleteVotingSession: vi.fn() }))
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: m.audit }))
vi.mock('@/lib/evidence', () => ({ buildUnionEvidencePack: async () => undefined }))
vi.mock('@/db/schema', () => ({ votingSessions: {}, votingOptions: {}, votes: {} }))
vi.mock('@/db/db', () => ({ db: {} }))
vi.mock('drizzle-orm', () => ({ eq: vi.fn(), and: vi.fn(), desc: vi.fn(), count: vi.fn(), inArray: vi.fn() }))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: async (...args: unknown[]) =>
  (args.at(-1) as (tx: unknown) => Promise<unknown>)({ select: m.select, insert: m.insert, update: m.write }) }))
const cases = [
  ['voting POST', 'POST', '/api/voting/sessions', () => import('../voting/sessions/route')],
  ['voting PATCH', 'PATCH', '/api/voting/sessions/s1', () => import('../voting/sessions/[id]/route')],
  ['governance POST', 'POST', '/api/governance/elections/sessions', () => import('../governance/elections/sessions/route')],
  ['governance PATCH', 'PATCH', '/api/governance/elections/sessions/s1', () => import('../governance/elections/sessions/[id]/route')],
] as const
const session = { id: 's1', organizationId: 'test-org', status: 'draft', voteCount: 0 }
describe('all current voting title HTTP writers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    m.create.mockResolvedValue(session); m.update.mockResolvedValue(session); m.get.mockResolvedValue(session)
    m.select.mockReturnValue({ from: () => ({ where: async () => [session] }) })
    m.values.mockReturnValue({ returning: async () => [session] }); m.insert.mockReturnValue({ values: m.values })
    m.set.mockReturnValue({ where: () => ({ returning: async () => [session] }) }); m.write.mockReturnValue({ set: m.set })
    m.audit.mockResolvedValue(undefined)
  })
  for (const [label, method, url, load] of cases) {
    const call = async (title: string) => {
      const route = await load()
      const handler = route[method as keyof typeof route] as (request: NextRequest, context: unknown) => Promise<Response>
      return handler(new NextRequest(`http://localhost${url}`, { method, headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ title, type: 'ratification', meetingType: 'ratification' }) }), { params: Promise.resolve({ id: 's1' }) })
    }
    const noStorage = () => {
      for (const mock of [m.create, m.update, m.get, m.select, m.insert, m.write, m.values, m.set, m.audit]) expect(mock).not.toHaveBeenCalled()
    }
    it(`${label}: returns a title validation400 at256 ASCII characters before handler storage`, async () => {
      const response = await call('A'.repeat(256))
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ code: 'VALIDATION_ERROR', message: 'Title must be at most 255 characters' })
      noStorage()
    })
    it(`${label}: accepts255 supplementary-plane characters without truncation`, async () => {
      const response = await call('🗳'.repeat(255))
      expect(response.status).toBe(method === 'POST' && label.startsWith('voting ') ? 201 : 200)
      expect(m.create.mock.calls.length + m.update.mock.calls.length + m.insert.mock.calls.length + m.write.mock.calls.length).toBe(1)
      const written = [...m.create.mock.calls.map(call => call[0].title), ...m.update.mock.calls.map(call => call[2].title),
        ...m.values.mock.calls.map(call => call[0].title), ...m.set.mock.calls.map(call => call[0].title)]
      expect(written).toEqual(['🗳'.repeat(255)])
    })
    it(`${label}: rejects256 supplementary-plane characters before handler storage`, async () => {
      expect((await call('🗳'.repeat(256))).status).toBe(400)
      noStorage()
    })
  }
})
