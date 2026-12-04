import { beforeEach, describe, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({
  options: [] as Array<Record<string, unknown>>,
  execute: vi.fn(),
  rls: vi.fn(),
}))

vi.mock('@/lib/api/framework', async () => ({
  withApi:(options:Record<string,unknown>,handler:(ctx:any)=>unknown)=>{m.options.push(options);return (ctx:any)=>handler({...ctx,userId:'hs-reader',request:new Request(ctx.request.url)})},
  ApiError:(await import('@/lib/api/errors')).ApiError,
}))
vi.mock('@/lib/authority/store/route-adapter',()=>({decideCase:vi.fn()}))
vi.mock('@/lib/health-safety/incident-authority',async()=>({...await vi.importActual<typeof import('@/lib/health-safety/incident-authority')>('@/lib/health-safety/incident-authority'),requireIncidentProgram:vi.fn(async()=>undefined)}))
vi.mock('@/lib/audit/atomic-audit',()=>({persistAtomicAudit:vi.fn(async()=>undefined)}))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.rls }))
vi.mock('drizzle-orm', () => ({
  sql: (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings: [...strings], values }),
}))

beforeEach(() => {
  m.options.length = 0
  vi.resetModules()
  m.execute.mockReset().mockResolvedValue([{ date: '2026-10-01', minor: '1', major: '0', critical: '0', total: '1' }])
  m.rls.mockReset().mockImplementation(async (_context: unknown, operation: (tx: unknown) => Promise<unknown>) => operation({ execute: m.execute }))
})

describe('incident trend tenant boundary (DEF-0B8-HS-TRENDS-ORGANIZATION-FROM-QUERY-AND-NO-PREDICATE-WHEN-ABSENT)', () => {
  it('requires authenticated membership', async () => {
    await import('../health-safety/incidents/trends/route')
    expect(m.options).toHaveLength(1)
    expect(m.options[0]).toMatchObject({ auth: { required: true } })
    expect(m.options[0].auth).not.toHaveProperty('minRole')
  })

  it.each(['30d', '12m'])('binds the authenticated tenant and restricted case predicate for %s', async (period) => {
    const { GET } = await import('../health-safety/incidents/trends/route')
    const rows = await (GET as any)({
      organizationId: 'org-authenticated',
      request: { url: `http://localhost/api/health-safety/incidents/trends?period=${period}` },
    })
    expect(m.rls).toHaveBeenCalledTimes(1)
    expect(m.rls.mock.calls[0][0]).toEqual({ organizationId: 'org-authenticated',userId:'hs-reader' })
    expect(m.execute).toHaveBeenCalledTimes(1)
    const query = m.execute.mock.calls[0][0] as { strings: string[]; values: unknown[] }
    expect(query.strings.join('')).toContain('WHERE organization_id = ')
    expect(query.values).toContain('org-authenticated')
    expect(query.values).not.toContain('org-foreign')
    expect(query.strings.join('')).toContain("public.ue_hs_incident_authorized(organization_id,id,'case:read_third_party_restricted')")
    expect(rows).toEqual({scope:'current_restricted_case_authority',points:[{ date: '2026-10-01', minor: 1, major: 0, critical: 0, total: 1 }]})
  })

  it('refuses a stale client organization before reading or opening a tenant context',async()=>{
    const {GET}=await import('../health-safety/incidents/trends/route');await expect((GET as any)({organizationId:'org-authenticated',request:{url:'http://localhost/api/health-safety/incidents/trends?organizationId=foreign'}})).rejects.toMatchObject({code:'CONFLICT'});expect(m.rls).not.toHaveBeenCalled();expect(m.execute).not.toHaveBeenCalled();
  })
  it('refuses a missing active organization without touching the database', async () => {
    const { GET } = await import('../health-safety/incidents/trends/route')
    await expect((GET as any)({
      organizationId: null,
      request: { url: 'http://localhost/api/health-safety/incidents/trends' },
    })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(m.rls).not.toHaveBeenCalled()
    expect(m.execute).not.toHaveBeenCalled()
  })

  it('rejects unsupported time periods rather than silently changing the requested window', async () => {
    const { GET } = await import('../health-safety/incidents/trends/route')
    await expect((GET as any)({
      organizationId: 'org-authenticated',
      request: { url: 'http://localhost/api/health-safety/incidents/trends?period=all-time' },
    })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(m.rls).not.toHaveBeenCalled()
  })
})
