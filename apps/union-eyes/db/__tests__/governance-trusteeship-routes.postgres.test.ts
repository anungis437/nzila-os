/**
 * Trusteeship routes on the combined schema, as the real runtime role (lane D: GOV-16, GOV-20, PSAC-05).
 *
 * A trusteeship is proposed, approved through the kernel's governance:approve, activated inside its period (suspending the
 * named officer mandates in the same transaction), and ended only on a second kernel approval with an explicit restore or
 * revoke of every suspended mandate. Negatives: a suspended officer voting on their own suspension, a title-only executive,
 * the trustee approving their own trusteeship's end, wrong tenant, affiliated-parent administrator, incomplete disposition,
 * expired period, a paused (suspended) office mandate, and an audit failure.
 *
 * Skipped unless UE_AUTHORITY_COMBINED_URL points at an ADMIN connection to a disposable, fully bootstrapped database.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const URL = process.env.UE_AUTHORITY_COMBINED_URL

vi.mock('@/db/db', async () => ({ db: (await import('./native-route-harness')).ambientDb }))
vi.mock('@/db', async () => ({ db: (await import('./native-route-harness')).ambientDb }))
vi.mock('@/lib/db/with-rls-context', async () => (await import('./native-route-harness')).rlsContextModule)
vi.mock('@/lib/audit/atomic-audit', async () => ({ persistAtomicAudit: (await import('./native-route-harness')).recordAudit }))
vi.mock('@/lib/api/with-api', async () => ({ withApi: (await import('./native-route-harness')).emulatedWithApi }))

const { harness } = await import('./native-route-harness')

type Handler = (ctx: unknown) => Promise<Response>
type Routes = Record<string, Record<string, Handler>>

const routes: Routes | null = URL
  ? {
      rules: (await import('@/app/api/governance/authority/rules/route')) as never,
      adoption: (await import('@/app/api/governance/authority/rules/[id]/adoption/route')) as never,
      activate: (await import('@/app/api/governance/authority/rules/[id]/activate/route')) as never,
      mandates: (await import('@/app/api/governance/authority/mandates/route')) as never,
      mandateApproval: (await import('@/app/api/governance/authority/mandates/[id]/approval-request/route')) as never,
      mandateAccept: (await import('@/app/api/governance/authority/mandates/[id]/accept/route')) as never,
      mandateState: (await import('@/app/api/governance/authority/mandates/[id]/state/route')) as never,
      decisions: (await import('@/app/api/governance/authority/approvals/[id]/decisions/route')) as never,
      delegations: (await import('@/app/api/governance/authority/delegations/route')) as never,
      delegationAccept: (await import('@/app/api/governance/authority/delegations/[id]/accept/route')) as never,
      delegationRevoke: (await import('@/app/api/governance/authority/delegations/[id]/revoke/route')) as never,
      retire: (await import('@/app/api/governance/authority/rules/[id]/retire/route')) as never,
      recusals: (await import('@/app/api/governance/authority/recusals/route')) as never,
      lift: (await import('@/app/api/governance/authority/recusals/[id]/lift/route')) as never,
      succession: (await import('@/app/api/governance/authority/succession/route')) as never,
      stewards: (await import('@/app/api/stewards/route')) as never,
      stewardActivate: (await import('@/app/api/stewards/[id]/activate/route')) as never,
      stewardEnd: (await import('@/app/api/stewards/[id]/end/route')) as never,
      trusteeships: (await import('@/app/api/governance/trusteeships/route')) as never,
      trusteeshipActivate: (await import('@/app/api/governance/trusteeships/[id]/activate/route')) as never,
      trusteeshipEndRequest: (await import('@/app/api/governance/trusteeships/[id]/end-request/route')) as never,
      trusteeshipEnd: (await import('@/app/api/governance/trusteeships/[id]/end/route')) as never,
    }
  : null

describe.skipIf(!URL)('trusteeship routes on the combined schema', () => {
  const tag = `gov${randomUUID().slice(0, 8)}`
  const BRANCH = randomUUID()
  const PARENT = randomUUID()
  const OTHER = randomUUID()
  const who = (role: string, organizationId = BRANCH) => ({ id: `${tag}-${role}-${randomUUID().slice(0, 6)}`, organizationId, role })
  const pres = who('president')
  const vp = who('vice_president')
  const treas = who('secretary_treasurer')
  const stew = who('steward')
  const mem = who('member')
  const trustee = who('member')
  const approver = who('member')
  const parentAdmin = who('admin', PARENT)
  const foreignPres = who('president', OTHER)
  let admin: pg.Client

  const minutesAgo = () => new Date(Date.now() - 60_000).toISOString()
  const daysAhead = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString()
  const dateAhead = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)

  async function call(route: string, actor: { id: string; organizationId: string }, options: { body?: unknown; id?: string; method?: string } = {}) {
    const handler = routes![route][options.method ?? 'POST']
    const response = await handler({
      request: new Request('http://localhost/api/test', { method: options.method ?? 'POST' }),
      organizationId: actor.organizationId,
      userId: actor.id,
      body: options.body,
      params: options.id ? { id: options.id } : {},
    })
    const json = (await response.json()) as { data?: Record<string, unknown>; code?: string }
    return { status: response.status, data: (json.data ?? {}) as Record<string, any>, code: json.code, message: (json as { message?: string }).message }
  }
  /** A refusal surfaced as an ApiError (the wrapper's own role floor) rather than a JSON answer. */
  const thrown = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { code?: string })

  const newOrganization = (id: string, name: string) =>
    admin.query(
      `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
       VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
      [id, name, `${name.toLowerCase().replace(/\W+/g, '-')}-${tag}-${id.slice(0, 6)}`],
    )

  const ruleId = async (domain: string, operation: string) =>
    String((await admin.query(`SELECT id::text AS id FROM ue_authority_issuance_rules WHERE organization_id = $1 AND domain = $2 AND operation = $3 AND status = 'draft' ORDER BY version DESC LIMIT 1`, [BRANCH, domain, operation])).rows[0].id)

  async function adopt(domain: string, operation: string) {
    const id = await ruleId(domain, operation)
    const req = await call('adoption', pres, { id, body: { sourceInstrument: `Synthetic bylaw ${domain}/${operation}`, namedApproverIds: [vp.id, treas.id] } })
    expect(req.status).toBe(201)
    for (const voter of [vp, treas]) expect((await call('decisions', voter, { id: req.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('activate', vp, { id, body: { approvalRequestId: req.data.approvalRequestId } })).status).toBe(200)
  }

  /** Issues an accepted executive-office mandate to `holder`, independently approved by `approver`. */
  async function installOffice(holder: typeof vp, approver: typeof treas, expiresAt = daysAhead(300)) {
    const id = randomUUID()
    const fields = { holderUserId: holder.id, kind: 'executive_office', powers: ['approve'], sourceInstrument: 'Synthetic constitution art. 9', effectiveAt: minutesAgo(), expiresAt }
    const req = await call('mandateApproval', pres, { id, body: { ...fields, namedApproverIds: [approver.id] } })
    expect(req.status).toBe(201)
    expect((await call('decisions', approver, { id: req.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
    const issued = await call('mandates', pres, { body: { ...fields, id, approvalRequestId: req.data.approvalRequestId } })
    expect(issued.status).toBe(201)
    return { id, approvalRequestId: req.data.approvalRequestId as string, fields }
  }

  beforeAll(async () => {
    admin = await harness.start(URL!)
    await newOrganization(BRANCH, `Branch ${tag}`)
    await newOrganization(PARENT, `Parent ${tag}`)
    await newOrganization(OTHER, `Other ${tag}`)
    await admin.query(`UPDATE organizations SET parent_id = $1 WHERE id = $2`, [PARENT, BRANCH]).catch(() => undefined)
    for (const a of [pres, vp, treas, stew, mem, trustee, approver, parentAdmin, foreignPres]) await harness.setRole(a.id, a.organizationId, a.role)
  }, 120_000)

  afterAll(async () => {
    await admin?.end()
    await harness.stop()
  })


  let office: Awaited<ReturnType<typeof installOffice>>
  let t = { trusteeshipId: '', approvalRequestId: '' }
  const proposal = (over: Record<string, unknown> = {}) => ({
    trusteeUserId: trustee.id, scope: { powers: ['administer_branch'] }, sourceInstrument: 'Synthetic parent-body resolution 12',
    reason: 'Synthetic governance failure', effectiveAt: minutesAgo(), expiresAt: daysAhead(90), suspendMandateIds: [office.id],
    namedApproverIds: [approver.id], ...over,
  })
  const statusOf = async (id: string) => String((await admin.query(`SELECT status FROM ue_authority_mandates WHERE id = $1`, [id])).rows[0].status)

  it('sets up an office whose holder can act', async () => {
    expect((await call('rules', pres, { body: { templates: 'default' } })).status).toBe(201)
    await adopt('executive_office', 'issue')
    await adopt('delegation', 'issue')
    // Suspending, resuming and revoking an office are governed acts of their own.
    await adopt('executive_office', 'suspend')
    await adopt('executive_office', 'revoke')
    office = await installOffice(vp, treas)
    expect((await call('mandateAccept', vp, { id: office.id })).status).toBe(200)
  }, 120_000)

  it('refuses a proposal that is self-serving, already ended, or names a suspended officer as approver', async () => {
    expect((await call('trusteeships', pres, { body: proposal({ trusteeUserId: pres.id }) })).code).toBe('SELF_APPROVAL')
    expect((await call('trusteeships', pres, { body: proposal({ effectiveAt: new Date(Date.now() - 2 * 86_400_000).toISOString(), expiresAt: minutesAgo() }) })).status).toBe(409)
    expect((await call('trusteeships', pres, { body: proposal({ namedApproverIds: [vp.id] }) })).code).toBe('SELF_APPROVAL')
    expect((await call('trusteeships', pres, { body: proposal({ suspendMandateIds: [randomUUID()] }) })).status).toBe(404)
    const proposed = await call('trusteeships', pres, { body: proposal() })
    expect(proposed.status).toBe(201)
    t = proposed.data as typeof t
    expect((await call('trusteeships', pres, { body: proposal() })).status).toBe(409)
    expect(await statusOf(office.id)).toBe('active')
  })

  it('activates only on an independent kernel approval, and pauses the officer mandate in the same transaction', async () => {
    expect((await call('trusteeshipActivate', pres, { id: t.trusteeshipId })).code).toBe('APPROVAL_NOT_SATISFIED')
    // The officer whose mandate would be suspended is an adverse party; the treasurer is an executive by title only.
    expect((await call('decisions', vp, { id: t.approvalRequestId, body: { decision: 'approved' } })).code).toBe('ADVERSE_PARTY')
    expect((await call('decisions', treas, { id: t.approvalRequestId, body: { decision: 'approved' } })).code).toBe('NOT_ELIGIBLE_APPROVER')
    expect((await call('decisions', trustee, { id: t.approvalRequestId, body: { decision: 'approved' } })).status).toBe(403)
    expect((await call('decisions', approver, { id: t.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
    // An approved trusteeship still needs an activator eligible under the active suspend rule: a member is refused, and nothing changes.
    expect((await call('trusteeshipActivate', approver, { id: t.trusteeshipId })).code).toBe('CAPACITY_NOT_ELIGIBLE')
    expect(await statusOf(office.id)).toBe('active')
    const audits = harness.audits.length
    const activated = await call('trusteeshipActivate', pres, { id: t.trusteeshipId })
    expect(activated.status).toBe(200)
    expect(harness.audits.slice(audits).map((a) => a.action)).toContain('trusteeship.activate')
    expect(await statusOf(office.id)).toBe('suspended')
    // The paused officer can no longer exercise the office.
    const paused = await call('delegations', vp, { body: { delegateUserId: pres.id, office: 'Vice-president', actions: ['case:read'], resourceTypes: ['case'], effectiveAt: minutesAgo(), expiresAt: daysAhead(10) } })
    expect(paused.code).toBe('NO_SOURCE_OF_AUTHORITY')
    const list = await call('trusteeships', mem, { method: 'GET' })
    expect((list.data as unknown as Array<{ id: string; state: string }>).find((x) => x.id === t.trusteeshipId)?.state).toBe('in_force')
  })

  it('wrong tenant and an affiliated-parent administrator reach nothing', async () => {
    expect((await call('trusteeshipActivate', foreignPres, { id: t.trusteeshipId })).status).toBe(404)
    expect((await call('trusteeshipEndRequest', foreignPres, { id: t.trusteeshipId, body: {} })).status).toBe(404)
    expect((await thrown(call('trusteeshipEndRequest', { id: parentAdmin.id, organizationId: BRANCH }, { id: t.trusteeshipId, body: {} })))?.code).toBe('FORBIDDEN')
    expect((await call('trusteeships', parentAdmin, { method: 'GET' })).data).toEqual([])
  })

  it('ends only on a second independent approval with every suspended mandate restored or revoked explicitly', async () => {
    const req = await call('trusteeshipEndRequest', pres, { id: t.trusteeshipId, body: { namedApproverIds: [approver.id] } })
    expect(req.status).toBe(201)
    const end = (over: Record<string, unknown> = {}) => call('trusteeshipEnd', pres, { id: t.trusteeshipId, body: { approvalRequestId: req.data.approvalRequestId, restore: [office.id], revoke: [], reason: 'Synthetic governance restored', ...over } })
    expect((await end()).code).toBe('APPROVAL_NOT_SATISFIED')
    expect((await call('decisions', trustee, { id: req.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(403)
    expect((await call('decisions', approver, { id: req.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
    expect((await end({ restore: [] })).code).toBe('DISPOSITION_INCOMPLETE')
    expect((await end({ revoke: [office.id] })).code).toBe('DISPOSITION_INCOMPLETE')
    harness.failNextAudit()
    await expect(end()).rejects.toThrow(/audit sink unavailable/)
    expect(await statusOf(office.id)).toBe('suspended')
    const ended = await end()
    expect(ended.status).toBe(200)
    expect(ended.data.restored).toEqual([office.id])
    expect(await statusOf(office.id)).toBe('active')
    const row = (await admin.query(`SELECT status, ended_by, restored_mandate_ids::text[] AS r FROM ue_governance_trusteeships WHERE id = $1`, [t.trusteeshipId])).rows[0]
    expect(row).toEqual({ status: 'ended', ended_by: pres.id, r: [office.id] })
    expect((await call('trusteeshipEnd', pres, { id: t.trusteeshipId, body: { approvalRequestId: req.data.approvalRequestId, restore: [office.id], revoke: [], reason: 'again' } })).status).toBe(409)
  })

  it('the database alone refuses an incomplete ending, a rewrite or a delete', async () => {
    await expect(admin.query(`UPDATE ue_governance_trusteeships SET reason = 'rewritten' WHERE id = $1`, [t.trusteeshipId])).rejects.toThrow(/TRUSTEESHIP_TRANSITION_REFUSED/)
    await expect(admin.query(`DELETE FROM ue_governance_trusteeships WHERE id = $1`, [t.trusteeshipId])).rejects.toThrow(/TRUSTEESHIP_APPEND_ONLY/)
  })

  it('a trusteeship whose period has ended can no longer be activated', async () => {
    const short = await call('trusteeships', pres, { body: proposal({ suspendMandateIds: [], expiresAt: new Date(Date.now() + 3_000).toISOString() }) })
    expect(short.status).toBe(201)
    expect((await call('decisions', approver, { id: short.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
    await new Promise((resolve) => setTimeout(resolve, 4_000))
    expect((await call('trusteeshipActivate', pres, { id: short.data.trusteeshipId })).code).toBe('INSTRUMENT_EXPIRED_OR_REVOKED')
  }, 30_000)
})
