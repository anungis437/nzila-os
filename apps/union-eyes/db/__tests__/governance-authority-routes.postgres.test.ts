/**
 * Governance authority routes on the combined schema, as the real runtime role (lane D: GOV-09, GOV-14, GOV-17, GOV-20).
 *
 * Every step goes through the unmodified route handlers (native-route-harness.ts): an organization adopts its own issuance
 * rules (two independent adopters), issues and accepts an office mandate under an independent approval, delegates,
 * recuses, lifts, appoints a steward through a kernel-decided approval, ends it, and runs an office succession. Nothing in
 * the authority path is stubbed: the kernel, its loaders and the database guards decide.
 *
 * Negatives: no active rule, a title-only actor (an executive by role with no office mandate), a recused approver, a
 * revoked and an expired mandate, the wrong tenant, and an affiliated-parent administrator.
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
      approvals: (await import('@/app/api/governance/authority/approvals/route')) as never,
      delegations: (await import('@/app/api/governance/authority/delegations/route')) as never,
      delegationAccept: (await import('@/app/api/governance/authority/delegations/[id]/accept/route')) as never,
      delegationRevoke: (await import('@/app/api/governance/authority/delegations/[id]/revoke/route')) as never,
      retire: (await import('@/app/api/governance/authority/rules/[id]/retire/route')) as never,
      recusals: (await import('@/app/api/governance/authority/recusals/route')) as never,
      lift: (await import('@/app/api/governance/authority/recusals/[id]/lift/route')) as never,
      succession: (await import('@/app/api/governance/authority/succession/route')) as never,
      dormant: (await import('@/app/api/governance/authority/dormant/route')) as never,
      stewards: (await import('@/app/api/stewards/route')) as never,
      stewardActivate: (await import('@/app/api/stewards/[id]/activate/route')) as never,
      stewardEnd: (await import('@/app/api/stewards/[id]/end/route')) as never,
    }
  : null

describe.skipIf(!URL)('governance authority routes on the combined schema', () => {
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
  const parentAdmin = who('admin', PARENT)
  const foreignPres = who('president', OTHER)
  let admin: pg.Client

  const minutesAgo = () => new Date(Date.now() - 60_000).toISOString()
  const daysAhead = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString()
  const dateAhead = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)

  async function call(route: string, actor: { id: string; organizationId: string }, options: { body?: unknown; id?: string; method?: string; search?: string } = {}) {
    const handler = routes![route][options.method ?? 'POST']
    const response = await handler({
      request: new Request(`http://localhost/api/test${options.search ?? ''}`, { method: options.method ?? 'POST' }),
      organizationId: actor.organizationId,
      userId: actor.id,
      body: options.body,
      params: options.id ? { id: options.id } : {},
    })
    const json = (await response.json()) as { data?: Record<string, unknown>; code?: string }
    return { status: response.status, data: (json.data ?? {}) as Record<string, any>, code: json.code }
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
    expect(issued.status, issued.code).toBe(201)
    return { id, approvalRequestId: req.data.approvalRequestId as string, fields }
  }

  beforeAll(async () => {
    admin = await harness.start(URL!)
    await newOrganization(BRANCH, `Branch ${tag}`)
    await newOrganization(PARENT, `Parent ${tag}`)
    await newOrganization(OTHER, `Other ${tag}`)
    await admin.query(`UPDATE organizations SET parent_id = $1 WHERE id = $2`, [PARENT, BRANCH]).catch(() => undefined)
    for (const a of [pres, vp, treas, stew, mem, parentAdmin, foreignPres]) await harness.setRole(a.id, a.organizationId, a.role)
  }, 120_000)

  afterAll(async () => {
    await admin?.end()
    await harness.stop()
  })

  it('with no active rule nothing is issued, whatever the title', async () => {
    const r = await call('mandates', pres, { body: { holderUserId: vp.id, kind: 'executive_office', powers: ['approve'], effectiveAt: minutesAgo(), expiresAt: daysAhead(30) } })
    expect(r.status).toBe(403)
    expect(r.code).toBe('NO_ACTIVE_ISSUANCE_RULE')
  })

  it('a steward cannot draft rules; an executive drafts them inactive; two independent adopters activate them', async () => {
    expect((await call('rules', stew, { body: { templates: 'default' } })).status).toBe(403)
    const drafted = await call('rules', pres, { body: { templates: 'default' } })
    expect(drafted.status).toBe(201)
    expect(drafted.data.ruleIds.length).toBeGreaterThan(5)
    // The drafter can never vote for their own rule.
    const id = await ruleId('executive_office', 'issue')
    const req = await call('adoption', pres, { id, body: { sourceInstrument: 'Synthetic bylaw 1', namedApproverIds: [vp.id, treas.id] } })
    // The register: every active member reads the organization's rules; another organization reads none of them.
    const rulesRead = await call('rules', mem, { method: 'GET' })
    expect(rulesRead.status).toBe(200)
    const listed = (rulesRead.data as unknown as Array<{ id: string; status: string; adoptionRequestId: string | null }>).find((r) => r.id === id)
    expect(listed).toMatchObject({ status: 'draft', adoptionRequestId: req.data.approvalRequestId })
    expect((await call('rules', foreignPres, { method: 'GET' })).data as unknown as unknown[]).toEqual([])
    // The approval queue: a named approver may decide; the requester sees it but may not; an unnamed member never sees it.
    type Queued = { id: string; relation: string; canDecide: boolean; status: string; denialReasons: string[] }
    const queue = async (actor: typeof vp) => (await call('approvals', actor, { method: 'GET' })).data as unknown as Queued[]
    expect((await queue(vp)).find((q) => q.id === req.data.approvalRequestId)).toMatchObject({ relation: 'named_approver', canDecide: true, status: 'open' })
    const asRequester = (await queue(pres)).find((q) => q.id === req.data.approvalRequestId)
    expect(asRequester).toMatchObject({ relation: 'proposer', canDecide: false })
    expect(asRequester!.denialReasons.length).toBeGreaterThan(0)
    expect((await queue(mem)).some((q) => q.id === req.data.approvalRequestId)).toBe(false)
    expect((await queue(foreignPres)).some((q) => q.id === req.data.approvalRequestId)).toBe(false)
    expect((await thrown(call('approvals', { id: parentAdmin.id, organizationId: BRANCH }, { method: 'GET' })))?.code).toBe('FORBIDDEN')
    expect((await call('decisions', pres, { id: req.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(403)
    expect((await call('activate', vp, { id, body: { approvalRequestId: req.data.approvalRequestId } })).status).toBe(409)
    for (const voter of [vp, treas]) expect((await call('decisions', voter, { id: req.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
    // Satisfied: it leaves the approvers' queue and stays with its requester, ready to be applied.
    expect((await queue(vp)).some((q) => q.id === req.data.approvalRequestId)).toBe(false)
    expect((await queue(pres)).find((q) => q.id === req.data.approvalRequestId)).toMatchObject({ status: 'satisfied', canDecide: false })
    expect((await call('activate', vp, { id, body: { approvalRequestId: req.data.approvalRequestId } })).status).toBe(200)
    expect(((await call('rules', mem, { method: 'GET' })).data as unknown as Array<{ id: string; status: string }>).find((r) => r.id === id)?.status).toBe('active')
    for (const [d, o] of [['executive_office', 'revoke'], ['delegation', 'issue'], ['delegation', 'revoke'], ['recusal', 'lift']]) await adopt(d, o)
  }, 120_000)

  let office: Awaited<ReturnType<typeof installOffice>>
  it('an office mandate needs an independent approval and only its holder may accept it', async () => {
    const id = randomUUID()
    const fields = { holderUserId: vp.id, kind: 'executive_office', powers: ['approve'], effectiveAt: minutesAgo(), expiresAt: daysAhead(300) }
    expect((await call('mandates', pres, { body: { ...fields, id } })).code).toBe('APPROVAL_NOT_SATISFIED')
    office = await installOffice(vp, treas)
    expect((await call('mandateAccept', pres, { id: office.id })).status).toBe(403)
    expect((await call('mandateAccept', vp, { id: office.id })).status).toBe(200)
    const own = await call('mandates', vp, { method: 'GET' })
    expect(own.status).toBe(200)
    expect((own.data as unknown as Array<{ id: string; effective: boolean }>).find((m) => m.id === office.id)?.effective).toBe(true)
  }, 60_000)

  it('wrong tenant and an affiliated-parent administrator reach nothing', async () => {
    // Another organization's president names this organization's mandate: it is not found in their organization.
    expect((await call('mandateState', foreignPres, { id: office.id, body: { change: 'revoke' } })).status).toBe(404)
    // The parent body's administrator holds no membership in the branch: refused before the handler.
    const refused = await thrown(call('mandateState', { id: parentAdmin.id, organizationId: BRANCH }, { id: office.id, body: { change: 'revoke' } }))
    expect(refused?.code).toBe('FORBIDDEN')
    // In its own organization the branch's mandate does not exist.
    expect((await call('mandateState', parentAdmin, { id: office.id, body: { change: 'revoke' } })).status).toBe(404)
    // Its own organization has adopted no rule, so it issues nothing there either.
    expect((await call('mandates', parentAdmin, { body: { holderUserId: vp.id, kind: 'executive_office', powers: ['approve'], effectiveAt: minutesAgo(), expiresAt: daysAhead(30) } })).status).toBe(403)
  })

  it('delegation needs a live office mandate: a title-only executive is refused, the office holder delegates, non-delegable actions are refused', async () => {
    const body = (over: Record<string, unknown> = {}) => ({ delegateUserId: treas.id, office: 'Vice-president', actions: ['governance:approve'], resourceTypes: ['approval_request'], effectiveAt: minutesAgo(), expiresAt: daysAhead(30), ...over })
    const titleOnly = await call('delegations', pres, { body: { ...body(), delegateUserId: vp.id } })
    expect(titleOnly.status).toBe(403)
    expect(titleOnly.code).toBe('NO_SOURCE_OF_AUTHORITY')
    expect((await call('delegations', vp, { body: body({ actions: ['finance:approve'] }) })).status).toBe(403)
    const ok = await call('delegations', vp, { body: body() })
    expect(ok.status).toBe(201)
    // Only the delegate accepts.
    expect((await call('delegationAccept', vp, { id: ok.data.delegationId })).status).toBe(403)
    expect((await call('delegationAccept', treas, { id: ok.data.delegationId })).status).toBe(200)
  })

  it('a delegation is revoked at once under the revoke rule; a member without the rule capacity and another organization cannot', async () => {
    const issued = await call('delegations', vp, { body: { delegateUserId: pres.id, office: 'Vice-president', actions: ['case:read'], resourceTypes: ['case'], effectiveAt: minutesAgo(), expiresAt: daysAhead(10) } })
    expect(issued.status).toBe(201)
    const id = issued.data.delegationId as string
    const steward = await call('delegationRevoke', stew, { id })
    expect(steward.status).toBe(403)
    expect(steward.code).toBe('CAPACITY_NOT_ELIGIBLE')
    expect((await call('delegationRevoke', foreignPres, { id })).status).toBe(404)
    expect((await admin.query(`SELECT revoked_at FROM ue_authority_delegations WHERE id = $1`, [id])).rows[0].revoked_at).toBeNull()
    const revoked = await call('delegationRevoke', vp, { id })
    expect(revoked.status).toBe(200)
    expect(revoked.data.status).toBe('revoked')
    expect((await admin.query(`SELECT revoked_at FROM ue_authority_delegations WHERE id = $1`, [id])).rows[0].revoked_at).not.toBeNull()
    // Revocation is terminal.
    expect((await call('delegationRevoke', vp, { id })).status).toBeGreaterThanOrEqual(400)
  })

  let appointment = { assignmentId: '', approvalRequestId: '' }
  it('steward appointment: an ineligible appointee is refused; a proposal confers nothing until the kernel approves it', async () => {
    const body = { stewardUserId: stew.id, stewardType: 'steward', startDate: dateAhead(0), endDate: dateAhead(365) }
    const ineligible = await call('stewards', pres, { body: { ...body, stewardUserId: mem.id } })
    expect(ineligible.code).toBe('CAPACITY_NOT_ELIGIBLE')
    expect((await call('stewards', pres, { body: { ...body, endDate: dateAhead(4000) } })).status).toBe(409)
    const proposed = await call('stewards', pres, { body })
    expect(proposed.status).toBe(201)
    appointment = proposed.data as typeof appointment
    expect((await admin.query(`SELECT status FROM steward_assignments WHERE id = $1`, [appointment.assignmentId])).rows[0].status).toBe('pending_approval')
    expect((await call('stewardActivate', pres, { id: appointment.assignmentId })).code).toBe('APPROVAL_NOT_SATISFIED')
    // Title-only: the treasurer is an executive by role but holds no office mandate and is not a named approver.
    expect((await call('decisions', treas, { id: appointment.approvalRequestId, body: { decision: 'approved' } })).code).toBe('NO_SOURCE_OF_AUTHORITY')
    // The appointee and the proposer never approve.
    expect((await call('decisions', stew, { id: appointment.approvalRequestId, body: { decision: 'approved' } })).status).toBe(403)
  })

  it('a recused approver is refused until another office lifts the recusal; the recused person cannot lift it', async () => {
    const recusal = await call('recusals', vp, { body: { resourceType: 'approval_request', resourceId: appointment.approvalRequestId, reason: 'Synthetic conflict of interest' } })
    expect(recusal.status).toBe(201)
    expect((await call('decisions', vp, { id: appointment.approvalRequestId, body: { decision: 'approved' } })).code).toBe('RECUSED')
    type Recusal = { id: string; reason: string | null; own: boolean; canLift: boolean }
    const recusals = async (actor: typeof vp) => (await call('recusals', actor, { method: 'GET' })).data as unknown as Recusal[]
    expect((await recusals(vp)).find((r) => r.id === recusal.data.recusalId)).toMatchObject({ own: true, canLift: false, reason: 'Synthetic conflict of interest' })
    // Another office that may lift it sees it without the declarer's reason; a member who may not lift it never sees it.
    expect((await recusals(pres)).find((r) => r.id === recusal.data.recusalId)).toMatchObject({ own: false, canLift: true, reason: null })
    expect((await recusals(mem)).some((r) => r.id === recusal.data.recusalId)).toBe(false)
    expect((await recusals(foreignPres)).some((r) => r.id === recusal.data.recusalId)).toBe(false)
    expect((await call('lift', vp, { id: recusal.data.recusalId })).status).toBe(403)
    expect((await call('lift', pres, { id: recusal.data.recusalId })).status).toBe(200)
    expect((await call('decisions', vp, { id: appointment.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
  })

  it('the approved appointment activates with its audit record; ending it needs an office mandate, and a failed audit leaves it in force', async () => {
    const audits = harness.audits.length
    expect((await call('stewardActivate', pres, { id: appointment.assignmentId })).status).toBe(200)
    expect((await admin.query(`SELECT status, appointed_by FROM steward_assignments WHERE id = $1`, [appointment.assignmentId])).rows[0])
      .toEqual({ status: 'active', appointed_by: `approval_request:${appointment.approvalRequestId}` })
    expect(harness.audits.slice(audits).map((a) => a.action)).toContain('stewards.appointment.activate')
    expect((await call('stewardEnd', mem, { id: appointment.assignmentId, body: { reason: 'not mine to end' } })).code).toBe('NO_SOURCE_OF_AUTHORITY')
    expect((await call('stewardEnd', pres, { id: appointment.assignmentId, body: { reason: 'title only' } })).code).toBe('NO_SOURCE_OF_AUTHORITY')
    harness.failNextAudit()
    await expect(call('stewardEnd', vp, { id: appointment.assignmentId, body: { reason: 'term ended early' } })).rejects.toThrow(/audit sink unavailable/)
    expect((await admin.query(`SELECT status FROM steward_assignments WHERE id = $1`, [appointment.assignmentId])).rows[0].status).toBe('active')
    const ended = await call('stewardEnd', vp, { id: appointment.assignmentId, body: { reason: 'term ended early' } })
    expect(ended.status).toBe(200)
    expect(ended.data.authority).toBe('office_mandate')
  })

  it('office succession revokes the outgoing mandates and delegations atomically; the revoked holder can no longer delegate', async () => {
    const id = randomUUID()
    const fields = { holderUserId: treas.id, kind: 'executive_office', powers: ['approve'], sourceInstrument: 'Synthetic election result', effectiveAt: minutesAgo(), expiresAt: daysAhead(300) }
    const req = await call('mandateApproval', pres, { id, body: { ...fields, namedApproverIds: [stew.id] } })
    expect((await call('decisions', stew, { id: req.data.approvalRequestId, body: { decision: 'approved' } })).status).toBe(201)
    const { holderUserId: _h, kind: _k, ...incoming } = fields
    const out = await call('succession', pres, { body: { outgoingUserId: vp.id, incoming: { ...incoming, id, holderUserId: treas.id, approvalRequestId: req.data.approvalRequestId } } })
    expect(out.status).toBe(201)
    expect(out.data.revokedMandates).toContain(office.id)
    expect(out.data.revokedDelegations.length).toBe(1)
    const live = await admin.query(`SELECT 1 FROM ue_authority_delegations WHERE organization_id = $1 AND delegator_user_id = $2 AND revoked_at IS NULL`, [BRANCH, vp.id])
    expect(live.rows).toHaveLength(0)
    const revoked = await call('delegations', vp, { body: { delegateUserId: pres.id, office: 'Vice-president', actions: ['case:read'], resourceTypes: ['case'], effectiveAt: minutesAgo(), expiresAt: daysAhead(10) } })
    expect(revoked.code).toBe('NO_SOURCE_OF_AUTHORITY')
    // Reinstatement never revives authority: what a membership end would leave dormant is counted from the kernel store.
    const { dormantAuthorityCount } = await import('@/lib/services/member-access-revocation-service')
    await harness.declareCaller(pres.id, BRANCH, 'president')
    expect(await dormantAuthorityCount(BRANCH, treas.id)).toBeGreaterThanOrEqual(1)
    const before = await dormantAuthorityCount(BRANCH, vp.id)
    const stored = Number((await admin.query(
      `SELECT ((SELECT count(*) FROM ue_authority_mandates WHERE organization_id=$1 AND principal_user_id=$2 AND revoked_at IS NULL AND status IN ('active','suspended') AND expires_at>now())
             + (SELECT count(*) FROM ue_authority_delegations WHERE organization_id=$1 AND (delegate_user_id=$2 OR delegator_user_id=$2) AND revoked_at IS NULL AND expires_at>now()))::int AS n`, [BRANCH, vp.id])).rows[0].n)
    expect(before).toBe(stored)
    // Another organization's store holds nothing of this one's (or its tenant transaction is refused outright).
    expect(['0', 'refused']).toContain(await dormantAuthorityCount(OTHER, treas.id).then(String, () => 'refused'))

  }, 60_000)

  it('an expired office mandate confers nothing', async () => {
    const short = await installOffice(vp, stew, new Date(Date.now() + 4_000).toISOString())
    expect((await call('mandateAccept', vp, { id: short.id })).status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 5_000))
    const expired = await call('delegations', vp, { body: { delegateUserId: pres.id, office: 'Vice-president', actions: ['case:read'], resourceTypes: ['case'], effectiveAt: minutesAgo(), expiresAt: daysAhead(10) } })
    expect(expired.code).toBe('NO_SOURCE_OF_AUTHORITY')
  }, 60_000)

  it('retiring a rule needs an adoption capacity and leaves its act failing closed', async () => {
    const draft = await ruleId('financial', 'issue')
    expect((await call('retire', stew, { id: draft })).status).toBe(403)
    expect((await call('retire', foreignPres, { id: draft })).status).toBe(404)
    const retired = await call('retire', pres, { id: draft })
    expect(retired.status).toBe(200)
    expect(retired.data.status).toBe('retired')
    expect((await call('retire', pres, { id: draft })).status).toBe(404)
    // Retire the ACTIVE recusal-lift rule: a recusal can then no longer be lifted by anyone.
    const active = String((await admin.query(`SELECT id::text AS id FROM ue_authority_issuance_rules WHERE organization_id = $1 AND domain = 'recusal' AND operation = 'lift' AND status = 'active'`, [BRANCH])).rows[0].id)
    expect((await call('retire', pres, { id: active })).status).toBe(200)
    const recusal = await call('recusals', stew, { body: { resourceType: 'approval_request', resourceId: appointment.approvalRequestId, reason: 'Synthetic conflict of interest' } })
    expect(recusal.status).toBe(201)
    const lift = await call('lift', pres, { id: recusal.data.recusalId })
    expect(lift.status).toBe(403)
    expect(lift.code).toBe('NO_ACTIVE_ISSUANCE_RULE')
  })

  it('the dormant-authority register lists what reinstatement counts, describes only what the caller may end, and each ending is governed', async () => {
    // The dormant-authority register lists exactly what reinstatement counts, and only while the membership is not active.
    const active = await call('dormant', pres, { method: 'GET', search: `?principalUserId=${encodeURIComponent(treas.id)}` })
    expect(active.status).toBe(200)
    expect(active.data).toMatchObject({ membershipActive: true, total: 0, items: [], withheld: 0 })
    await admin.query(`UPDATE user_management.organization_users SET is_active = false WHERE user_id = $1 AND organization_id = $2`, [treas.id, BRANCH])
    try {
      const { dormantAuthorityCount } = await import('@/lib/services/member-access-revocation-service')
      await harness.declareCaller(pres.id, BRANCH, 'president')
      const census = await dormantAuthorityCount(BRANCH, treas.id)
      const listed = await call('dormant', pres, { method: 'GET', search: `?principalUserId=${encodeURIComponent(treas.id)}` })
      expect(listed.status).toBe(200)
      expect(listed.data.membershipActive).toBe(false)
      expect(listed.data.total).toBe(census)
      expect(listed.data.items.length + listed.data.withheld).toBe(census)
      // A member with no issuing authority learns only how many there are, never what they are.
      const opaque = await call('dormant', mem, { method: 'GET', search: `?principalUserId=${encodeURIComponent(treas.id)}` })
      expect(opaque.data).toMatchObject({ total: census, items: [], withheld: census })
      // Each described item is ended through its own governed route, after which the census drops by one.
      const mandate = (listed.data.items as Array<{ id: string; disposition: string }>).find((x) => x.disposition === 'revoke_mandate')
      expect(mandate).toBeDefined()
      expect((await call('mandateState', pres, { id: mandate!.id, body: { change: 'revoke' } })).status).toBe(200)
      expect(await dormantAuthorityCount(BRANCH, treas.id)).toBe(census - 1)
      const after = await call('dormant', pres, { method: 'GET', search: `?principalUserId=${encodeURIComponent(treas.id)}` })
      expect(after.data.total).toBe(census - 1)
      expect((after.data.items as Array<{ id: string }>).some((x) => x.id === mandate!.id)).toBe(false)
      expect((await call('dormant', pres, { method: 'GET', search: '?principalUserId=' })).code).toBe('VALIDATION_ERROR')
    } finally {
      await admin.query(`UPDATE user_management.organization_users SET is_active = true WHERE user_id = $1 AND organization_id = $2`, [treas.id, BRANCH])
    }
  }, 60_000)

  it('a union signature needs a live, accepted signing delegation from a current executive office; a title alone signs nothing', async () => {
    const { signingDelegationRefusalIn } = await import('@/lib/representation-workflows/signing-delegation')
    const { withRLSContext } = await import('@/lib/db/with-rls-context')
    const check = async (who: typeof pres, id: unknown) => {
      await harness.declareCaller(who.id, BRANCH, who.role)
      return withRLSContext({ organizationId: BRANCH, userId: who.id }, (tx) => signingDelegationRefusalIn(tx as never, { organizationId: BRANCH, userId: who.id }, id))
    }
    // A fresh office holder, so the proof does not depend on the instruments earlier tests left behind.
    const officer = who('vice_president')
    await harness.setRole(officer.id, officer.organizationId, officer.role)
    const source = await installOffice(officer, stew)
    expect((await call('mandateAccept', officer, { id: source.id })).status).toBe(200)
    const issued = await call('delegations', officer, { body: { delegateUserId: treas.id, office: 'Vice-president', actions: ['case:sign_on_behalf'], resourceTypes: ['case'], effectiveAt: minutesAgo(), expiresAt: daysAhead(30) } })
    expect(issued.status).toBe(201)
    const id = issued.data.delegationId as string
    expect(await check(pres, undefined)).toBe('signing_delegation_required')
    expect(await check(pres, id)).toBe('signing_delegation_invalid')
    expect(await check(treas, id)).toBe('signing_delegation_invalid')
    expect((await call('delegationAccept', treas, { id })).status).toBe(200)
    expect(await check(treas, id)).toBeNull()
    expect((await call('delegationRevoke', officer, { id })).status).toBe(200)
    expect(await check(treas, id)).toBe('signing_delegation_invalid')
  }, 90_000)
})
