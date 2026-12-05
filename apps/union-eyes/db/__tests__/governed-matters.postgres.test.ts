/**
 * Governed matters on the canonical schema, through the unmodified route handlers as the real runtime role.
 *
 * A confidential internal discipline matter: the handler opens it, the respondent becomes a party, a hearing is held on
 * evidence, a decision is refused without the adopted authority or the decider's own office mandate and recorded with
 * it, a revoked party loses the matter at once, and nobody outside the roster (another member, a steward, another
 * organization) can read or list it. A member's own release-from-duty request, a statutory notice that cannot be filed
 * before service, and storage that refuses every rewrite.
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
      decisions: (await import('@/app/api/governance/authority/approvals/[id]/decisions/route')) as never,
      versions: (await import('@/app/api/governance/instruments/[kind]/[key]/versions/route')) as never,
      approveVersion: (await import('@/app/api/governance/instruments/[kind]/[key]/versions/[versionId]/approve/route')) as never,
      matters: (await import('@/app/api/governed-matters/route')) as never,
      matter: (await import('@/app/api/governed-matters/[id]/route')) as never,
      acts: (await import('@/app/api/governed-matters/[id]/acts/route')) as never,
      investigations: (await import('@/app/api/investigations/route')) as never,
      report: (await import('@/app/api/governed-matters/report/route')) as never,
      bylaws: (await import('@/app/api/governance/bylaws/route')) as never,
    }
  : null

describe.skipIf(!URL)('governed matters on the canonical schema', () => {
  const tag = `gm${randomUUID().slice(0, 8)}`
  const BRANCH = randomUUID()
  const OTHER = randomUUID()
  const who = (role: string, organizationId = BRANCH) => ({ id: `${tag}-${role}-${randomUUID().slice(0, 6)}`, organizationId, role })
  const pres = who('president')
  const vp = who('vice_president')
  const treas = who('secretary_treasurer')
  const stew = who('steward')
  const mem = who('member')
  const other = who('member')
  const foreignPres = who('president', OTHER)
  let admin: pg.Client

  const minutesAgo = () => new Date(Date.now() - 60_000).toISOString()
  const daysAhead = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString()

  async function call(route: string, actor: { id: string; organizationId: string }, options: { body?: unknown; params?: Record<string, string>; method?: string; search?: string } = {}) {
    const handler = routes![route][options.method ?? 'POST']
    const response = await handler({
      request: new Request(`http://localhost/api/test${options.search ?? ''}`, { method: options.method ?? 'POST' }),
      organizationId: actor.organizationId,
      userId: actor.id,
      body: options.body,
      params: options.params ?? {},
    })
    const json = (await response.json()) as { data?: Record<string, unknown>; code?: string }
    return { status: response.status, data: (json.data ?? {}) as Record<string, any>, code: json.code }
  }

  const newOrganization = (id: string, name: string) =>
    admin.query(
      `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
       VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
      [id, name, `${name.toLowerCase().replace(/\W+/g, '-')}-${tag}-${id.slice(0, 6)}`],
    )

  async function adopt(domain: string, operation: string) {
    const id = String((await admin.query(`SELECT id::text AS id FROM ue_authority_issuance_rules WHERE organization_id = $1 AND domain = $2 AND operation = $3 AND status = 'draft' ORDER BY version DESC LIMIT 1`, [BRANCH, domain, operation])).rows[0].id)
    const req = await call('adoption', pres, { params: { id }, body: { sourceInstrument: `Synthetic bylaw ${domain}/${operation}`, namedApproverIds: [vp.id, treas.id] } })
    expect(req.status).toBe(201)
    for (const voter of [vp, treas]) expect((await call('decisions', voter, { params: { id: req.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('activate', vp, { params: { id }, body: { approvalRequestId: req.data.approvalRequestId } })).status).toBe(200)
  }

  let officeMandate = ''
  const open = (actor: typeof pres, body: Record<string, unknown>) => call('matters', actor, { body: { operationId: randomUUID(), ...body } })
  const act = (actor: typeof pres, matterId: string, expectedRevision: number, body: Record<string, unknown>) =>
    call('acts', actor, { params: { id: matterId }, body: { operationId: randomUUID(), expectedRevision, evidenceRef: null, decisionMandateId: null, payload: {}, ...body } })
  const read = (actor: typeof pres, matterId: string) => call('matter', actor, { method: 'GET', params: { id: matterId } })
  const list = async (actor: typeof pres) => ((await call('matters', actor, { method: 'GET' })).data as unknown as Array<{ id: string }>).map((m) => m.id)

  beforeAll(async () => {
    admin = await harness.start(URL!)
    await newOrganization(BRANCH, `Branch ${tag}`)
    await newOrganization(OTHER, `Other ${tag}`)
    for (const a of [pres, vp, treas, stew, mem, other, foreignPres]) await harness.setRole(a.id, a.organizationId, a.role)
    // The organization adopts its issuance rules and installs an accepted executive office for the vice-president.
    expect((await call('rules', pres, { body: { templates: 'default' } })).status).toBe(201)
    await adopt('executive_office', 'issue')
    officeMandate = randomUUID()
    const fields = { holderUserId: vp.id, kind: 'executive_office', powers: ['approve'], sourceInstrument: 'Synthetic constitution art. 9', effectiveAt: minutesAgo(), expiresAt: daysAhead(300) }
    const req = await call('mandateApproval', pres, { params: { id: officeMandate }, body: { ...fields, namedApproverIds: [treas.id] } })
    expect((await call('decisions', treas, { params: { id: req.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('mandates', pres, { body: { ...fields, id: officeMandate, approvalRequestId: req.data.approvalRequestId } })).status).toBe(201)
    expect((await call('mandateAccept', vp, { params: { id: officeMandate } })).status).toBe(200)
  }, 180_000)

  afterAll(async () => {
    await admin?.end()
    await harness.stop()
  })

  it('a decision is refused until the organization adopts who decides it', async () => {
    const opened = await open(pres, { matterType: 'internal_discipline', title: 'Conduct complaint', subjectMemberUserId: mem.id, opening: { charges: 'Breach of the code of conduct', constitutionalRefs: ['Art. 12'] } })
    expect(opened.status).toBe(201)
    const id = opened.data.id as string
    expect(opened.data.roster).toEqual([{ principalUserId: pres.id, role: 'handler' }, { principalUserId: mem.id, role: 'subject' }])
    expect((await act(pres, id, 2, { act: 'hearing_held', payload: { summary: 'Heard' }, evidenceRef: 'minutes-1' })).code).toBe('OUT_OF_SEQUENCE')
    expect((await act(pres, id, 2, { act: 'hearing_scheduled', payload: { hearingDay: '2026-06-01', bodyRef: 'Trial committee' } })).status).toBe(201)
    expect((await act(pres, id, 3, { act: 'hearing_held', payload: { summary: 'Heard both sides' } })).code).toBe('EVIDENCE_REQUIRED')
    expect((await act(pres, id, 3, { act: 'hearing_held', payload: { summary: 'Heard both sides' }, evidenceRef: 'minutes-1' })).status).toBe(201)
    const refused = await act(pres, id, 4, { act: 'decided', payload: { outcome: 'reprimand', reasons: 'Found on the evidence' }, decisionMandateId: officeMandate })
    expect(refused.code).toBe('DECISION_AUTHORITY_NOT_ADOPTED')
    // Adopt the governed-matters policy through the versioned instrument and its kernel approval.
    const content = { schema: 'ue.governed-matters.v1', types: {
      internal_discipline: { decisions: { decided: { mandateKind: 'executive_office', power: 'approve' } } },
      release_from_duty: { decisions: { decided: { mandateKind: 'executive_office', power: 'approve' } } },
    } }
    const appended = await call('versions', pres, { params: { kind: 'policy', key: 'governed-matters' }, body: { content, sourceInstrument: 'Synthetic executive resolution', namedApproverIds: [vp.id] } })
    expect(appended.status).toBe(201)
    expect((await call('decisions', vp, { params: { id: appended.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('approveVersion', pres, { params: { kind: 'policy', key: 'governed-matters', versionId: appended.data.versionId } })).status).toBe(200)
    // The handler holds no office mandate: refused. The vice-president, granted onto the roster, decides under theirs.
    expect((await act(pres, id, 4, { act: 'decided', payload: { outcome: 'reprimand', reasons: 'Found on the evidence' }, decisionMandateId: officeMandate })).code).toBe('DECISION_MANDATE_NOT_HELD')
    expect((await act(pres, id, 4, { act: 'party_granted', payload: { principalUserId: vp.id, role: 'body_member' } })).status).toBe(201)
    expect((await act(vp, id, 5, { act: 'decided', payload: { outcome: 'reprimand', reasons: 'Found on the evidence' } })).code).toBe('DECISION_MANDATE_REQUIRED')
    const decided = await act(vp, id, 5, { act: 'decided', payload: { outcome: 'reprimand', reasons: 'Found on the evidence' }, decisionMandateId: officeMandate })
    expect(decided.status).toBe(201)
    expect(decided.data.acts.at(-1)).toMatchObject({ act: 'decided', decisionMandateId: officeMandate, recordedBy: vp.id })
    // The respondent reads their own matter and may appeal; they never decide it.
    expect((await read(mem, id)).data.lastAct).toBe('decided')
    expect((await act(mem, id, 6, { act: 'appealed', payload: { grounds: 'The hearing refused my witness' } })).status).toBe(201)
    // A revoked party loses the matter at once.
    expect((await act(pres, id, 7, { act: 'party_revoked', payload: { principalUserId: vp.id, role: 'body_member' } })).status).toBe(201)
    expect((await read(vp, id)).status).toBe(404)
    expect(await list(vp)).not.toContain(id)
    // Nobody outside the roster reads or lists it: another member, a steward, another organization.
    for (const outsider of [other, stew, foreignPres]) {
      expect((await read(outsider, id)).status).toBe(404)
      expect(await list(outsider)).not.toContain(id)
    }
    expect(await list(mem)).toContain(id)
    // Storage refuses every rewrite, even by the database owner.
    await expect(admin.query(`UPDATE ue_governed_matter_acts SET payload='{}'::jsonb WHERE matter_id=$1`, [id])).rejects.toThrow(/GOVERNED_MATTER_APPEND_ONLY/)
    await expect(admin.query(`DELETE FROM ue_governed_matters WHERE id=$1`, [id])).rejects.toThrow(/GOVERNED_MATTER_APPEND_ONLY/)
  }, 120_000)

  it('a member opens only their own release request, and a party they name decides it under the adopted authority', async () => {
    expect((await open(mem, { matterType: 'release_from_duty', title: 'Union leave', subjectMemberUserId: other.id,
      opening: { fromDay: '2026-07-01', toDay: '2026-07-03', purpose: 'Convention delegate', policyRef: 'Leave policy 4' } })).code).toBe('OWN_REQUEST_ONLY')
    const opened = await open(mem, { matterType: 'release_from_duty', title: 'Union leave', subjectMemberUserId: mem.id,
      opening: { fromDay: '2026-07-01', toDay: '2026-07-03', purpose: 'Convention delegate', policyRef: 'Leave policy 4' } })
    expect(opened.status).toBe(201)
    const id = opened.data.id as string
    expect((await act(mem, id, 1, { act: 'decided', payload: { outcome: 'approved', reasons: 'Approving my own leave' }, decisionMandateId: officeMandate })).code).toBe('SELF_DECISION')
    expect((await act(mem, id, 1, { act: 'party_granted', payload: { principalUserId: vp.id, role: 'handler' } })).status).toBe(201)
    expect((await act(vp, id, 2, { act: 'decided', payload: { outcome: 'approved', reasons: 'Within the leave policy' }, decisionMandateId: officeMandate })).status).toBe(201)
    expect((await read(other, id)).status).toBe(404)
  }, 60_000)

  it('a statutory notice cannot be filed before service, and a stale revision is refused', async () => {
    const opened = await open(pres, { matterType: 'human_rights_notice', title: 'Notice to the commission', subjectMemberUserId: null,
      opening: { recipientRef: 'Commission', statuteRef: 'Human rights act s. 40', relatedMatterRef: null } })
    const id = opened.data.id as string
    expect((await act(pres, id, 1, { act: 'notice_filed', payload: { filedDay: '2026-05-02', forumRef: 'Commission' }, evidenceRef: 'filing-1' })).code).toBe('OUT_OF_SEQUENCE')
    expect((await act(pres, id, 1, { act: 'notice_served', payload: { servedDay: '2026-05-01', method: 'Registered mail' }, evidenceRef: 'receipt-1' })).status).toBe(201)
    expect((await act(pres, id, 1, { act: 'notice_filed', payload: { filedDay: '2026-05-02', forumRef: 'Commission' }, evidenceRef: 'filing-1' })).code).toBe('MATTER_CHANGED')
    const filed = await act(pres, id, 2, { act: 'notice_filed', payload: { filedDay: '2026-05-02', forumRef: 'Commission' }, evidenceRef: 'filing-1' })
    expect(filed.data.closed).toBe(true)
    expect((await act(pres, id, 3, { act: 'note_recorded', payload: { note: 'After filing' } })).code).toBe('MATTER_CLOSED')
  }, 60_000)

  it('democratic matters read the adopted parameters, and a person named in an act must be an active member', async () => {
    const content = { schema: 'ue.governed-matters.v1', types: {
      internal_discipline: { decisions: { decided: { mandateKind: 'executive_office', power: 'approve' } } },
      release_from_duty: { decisions: { decided: { mandateKind: 'executive_office', power: 'approve' } } },
      general_meeting: { decisions: {}, parameters: { noticeDays: 7, quorum: 25 } },
      office_vacancy: { decisions: { vacancy_declared: { mandateKind: 'executive_office', power: 'approve' } } },
    } }
    const appended = await call('versions', pres, { params: { kind: 'policy', key: 'governed-matters' }, body: { content, sourceInstrument: 'Synthetic executive resolution 2', namedApproverIds: [vp.id] } })
    expect(appended.status).toBe(201)
    expect((await call('decisions', vp, { params: { id: appended.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('approveVersion', pres, { params: { kind: 'policy', key: 'governed-matters', versionId: appended.data.versionId } })).status).toBe(200)
    const meeting = await open(pres, { matterType: 'general_meeting', title: 'Special meeting', subjectMemberUserId: null,
      opening: { meetingKind: 'special', meetingDay: '2026-06-20', noticeGivenDay: '2026-06-01', agendaItems: ['Strike mandate'] } })
    const mid = meeting.data.id as string
    const short = await act(pres, mid, 1, { act: 'quorum_recorded', payload: { present: '20' } })
    expect(short.code).toBe('PRECONDITION_FAILED')
    expect((await act(pres, mid, 1, { act: 'quorum_recorded', payload: { present: '30' } })).status).toBe(201)
    expect((await act(pres, mid, 2, { act: 'motion_recorded', payload: { agendaItem: 'Dues increase', motion: 'Raise dues', outcome: 'carried' } })).code).toBe('PRECONDITION_FAILED')
    expect((await act(pres, mid, 2, { act: 'motion_recorded', payload: { agendaItem: 'Strike mandate', motion: 'Authorize a strike vote', outcome: 'carried' } })).status).toBe(201)
    const vacancy = await open(pres, { matterType: 'office_vacancy', title: 'Treasurer vacancy', subjectMemberUserId: null, opening: { office: 'Treasurer', summary: 'Resignation received' } })
    const vid = vacancy.data.id as string
    expect((await act(pres, vid, 1, { act: 'party_granted', payload: { principalUserId: vp.id, role: 'body_member' } })).status).toBe(201)
    expect((await act(vp, vid, 2, { act: 'vacancy_declared', payload: { outcome: 'declared', reasons: 'The office holder resigned' }, decisionMandateId: officeMandate })).status).toBe(201)
    expect((await act(pres, vid, 3, { act: 'nomination_recorded', payload: { nomineeUserId: foreignPres.id, nominatorRef: 'Floor' } })).code).toBe('NOT_AN_ACTIVE_MEMBER')
    expect((await act(pres, vid, 3, { act: 'nomination_recorded', payload: { nomineeUserId: treas.id, nominatorRef: 'Floor' } })).status).toBe(201)
  }, 90_000)

  it('/api/investigations serves restricted investigations: opened by a handler, listed only to its roster', async () => {
    const opened = await call('investigations', pres, { body: { operationId: randomUUID(), title: 'Workplace investigation', subjectMemberUserId: mem.id,
      opening: { summary: 'Employer investigation interview', employerRef: 'Employer A' } } })
    expect(opened.status).toBe(201)
    expect(opened.data.matterType).toBe('restricted_investigation')
    const listed = async (actor: typeof pres) => ((await call('investigations', actor, { method: 'GET' })).data as unknown as Array<{ id: string; matterType: string }>)
    expect((await listed(mem)).map((m) => m.id)).toContain(opened.data.id)
    expect((await listed(pres)).every((m) => m.matterType === 'restricted_investigation')).toBe(true)
    expect((await listed(other)).map((m) => m.id)).not.toContain(opened.data.id)
    const id = opened.data.id as string
    expect((await act(mem, id, 2, { act: 'material_received', payload: { classification: 'classified', description: 'Investigation report' }, evidenceRef: 'doc-1' })).code).toBe('HANDLER_REQUIRED')
    expect((await act(pres, id, 2, { act: 'material_received', payload: { classification: 'classified', description: 'Investigation report' }, evidenceRef: 'doc-1' })).status).toBe(201)
  }, 60_000)

  it('a convention credentials only a delegate recorded eligible in the named snapshot, and a handler report is de-identified', async () => {
    const session = randomUUID()
    await admin.query(`INSERT INTO voting_sessions (id, organization_id, title, type, meeting_type, created_by) VALUES ($1, $2, 'Convention delegates', 'convention', 'convention', $3)`, [session, BRANCH, pres.id])
    // The snapshot names the member's roster row; the canonical identity the harness seeds has none, so the roster row is made here.
    const memberRow = (await admin.query(`INSERT INTO organization_members (organization_id, user_id, name, email, role, status) VALUES ($1, $2, 'Synthetic delegate', $3, 'member', 'active') RETURNING id`,
      [BRANCH, treas.id, `${treas.id}@example.test`])).rows[0].id
    await admin.query(`INSERT INTO voter_eligibility (session_id, member_id, is_eligible) VALUES ($1, $2, true)`, [session, memberRow])
    const convention = await open(pres, { matterType: 'convention', title: 'Biennial convention', subjectMemberUserId: null, opening: { conventionDay: '2026-09-20', agendaItems: ['Resolutions'] } })
    const cid = convention.data.id as string
    expect((await act(pres, cid, 1, { act: 'delegate_credentialed', payload: { delegateUserId: stew.id, seat: 'delegate', eligibilitySessionId: session }, evidenceRef: 'credential-1' })).code).toBe('NOT_IN_ELIGIBILITY_SNAPSHOT')
    expect((await act(pres, cid, 1, { act: 'delegate_credentialed', payload: { delegateUserId: treas.id, seat: 'delegate', eligibilitySessionId: session }, evidenceRef: 'credential-2' })).status).toBe(201)

    const accommodation = await open(pres, { matterType: 'accommodation', title: 'Workstation accommodation', subjectMemberUserId: mem.id,
      opening: { needSummary: 'Ergonomic workstation', restrictedMedicalDetail: 'Synthetic lumbar condition' } })
    expect(accommodation.status).toBe(201)
    const report = await call('report', pres, { method: 'GET', search: '?matterType=accommodation' })
    expect(report.status).toBe(200)
    expect(report.data).toMatchObject({ matterType: 'accommodation', open: 1, closed: 0 })
    const text = JSON.stringify(report.data)
    for (const secret of ['lumbar', mem.id, 'Workstation', accommodation.data.id as string]) expect(text.toLowerCase()).not.toContain(secret.toLowerCase())
    // The member it concerns reads their own matter but is no handler: their report counts nothing.
    expect((await call('report', mem, { method: 'GET', search: '?matterType=accommodation' })).data).toMatchObject({ total: 0 })
    expect((await call('report', other, { method: 'GET', search: '?matterType=accommodation' })).data).toMatchObject({ total: 0 })
  }, 60_000)

  it('an excluded-management appointment suspends the member\'s offices and title-gated routes until an empowered office reinstates them', async () => {
    // The secretary-treasurer receives an executive office of their own; the organization adopts the kernel suspend rule for offices.
    const treasOffice = randomUUID()
    const fields = { holderUserId: treas.id, kind: 'executive_office', powers: ['approve'], sourceInstrument: 'Synthetic constitution art. 10', effectiveAt: minutesAgo(), expiresAt: daysAhead(300) }
    const req = await call('mandateApproval', pres, { params: { id: treasOffice }, body: { ...fields, namedApproverIds: [vp.id] } })
    expect((await call('decisions', vp, { params: { id: req.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('mandates', pres, { body: { ...fields, id: treasOffice, approvalRequestId: req.data.approvalRequestId } })).status).toBe(201)
    expect((await call('mandateAccept', treas, { params: { id: treasOffice } })).status).toBe(200)
    await adopt('executive_office', 'suspend')
    const content = { schema: 'ue.governed-matters.v1', types: {
      excluded_management_appointment: { decisions: {
        offices_suspended: { mandateKind: 'executive_office', power: 'approve' },
        reinstated: { mandateKind: 'executive_office', power: 'approve' },
      } },
    } }
    const appended = await call('versions', pres, { params: { kind: 'policy', key: 'governed-matters' }, body: { content, sourceInstrument: 'Synthetic executive resolution 3', namedApproverIds: [vp.id] } })
    expect((await call('decisions', vp, { params: { id: appended.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('approveVersion', pres, { params: { kind: 'policy', key: 'governed-matters', versionId: appended.data.versionId } })).status).toBe(200)

    // A title-gated (steward) route: served, or refused with the wrapper's forbidden error.
    const bylaws = async (actor: typeof pres): Promise<string> => {
      try {
        await routes!.bylaws.GET({ request: new Request('http://localhost/api/test'), organizationId: actor.organizationId, userId: actor.id, params: {} })
        return 'served'
      } catch (error) {
        return String((error as { code?: string }).code ?? 'error')
      }
    }
    expect(await bylaws(vp)).toBe('served')
    expect((await open(pres, { matterType: 'excluded_management_appointment', title: 'Acting payroll manager', subjectMemberUserId: vp.id,
      opening: { position: 'Acting payroll manager', reason: 'Temporary vacancy in management', effectiveFromDay: '2026-08-01', effectiveUntilDay: '2026-07-01' } })).code).toBe('INVALID_OPENING')
    const opened = await open(pres, { matterType: 'excluded_management_appointment', title: 'Acting payroll manager', subjectMemberUserId: vp.id,
      opening: { position: 'Acting payroll manager', reason: 'Temporary vacancy in management', effectiveFromDay: '2026-07-01', effectiveUntilDay: '2026-09-30' } })
    expect(opened.status).toBe(201)
    const id = opened.data.id as string
    expect((await act(pres, id, 2, { act: 'party_granted', payload: { principalUserId: treas.id, role: 'body_member' } })).status).toBe(201)
    // Only an office the subject holds can be named; the decider needs the adopted power.
    expect((await act(treas, id, 3, { act: 'offices_suspended', payload: { officeMandateIds: [treasOffice], reasons: 'Appointment to excluded management' }, decisionMandateId: treasOffice })).code).toBe('NOT_AN_OFFICE_OF_THE_SUBJECT')
    expect((await act(pres, id, 3, { act: 'offices_suspended', payload: { officeMandateIds: [officeMandate], reasons: 'Appointment to excluded management' }, decisionMandateId: officeMandate })).code).toBe('DECISION_MANDATE_NOT_HELD')
    const suspended = await act(treas, id, 3, { act: 'offices_suspended', payload: { officeMandateIds: [officeMandate], reasons: 'Appointment to excluded management' }, decisionMandateId: treasOffice })
    expect(suspended.status).toBe(201)
    expect((await admin.query(`SELECT status FROM ue_authority_mandates WHERE id = $1`, [officeMandate])).rows[0].status).toBe('suspended')
    // The suspended officer's title opens no title-gated route; membership routes still serve them.
    expect(await bylaws(vp)).toBe('FORBIDDEN')
    expect(await bylaws(treas)).toBe('served')
    expect((await read(vp, id)).status).toBe(200)
    // The subject stays on the roster, cannot reinstate themselves, and a party without the adopted power cannot either.
    expect((await act(pres, id, 4, { act: 'party_revoked', payload: { principalUserId: vp.id, role: 'subject' } })).code).toBe('SUBJECT_IS_PERMANENT')
    expect((await act(vp, id, 4, { act: 'reinstated', payload: { reasons: 'My appointment ended' }, decisionMandateId: officeMandate })).code).toBe('SELF_DECISION')
    expect((await act(pres, id, 4, { act: 'reinstated', payload: { reasons: 'Appointment ended' }, decisionMandateId: treasOffice })).code).toBe('DECISION_MANDATE_NOT_HELD')
    const reinstated = await act(treas, id, 4, { act: 'reinstated', payload: { reasons: 'Appointment ended on schedule' }, decisionMandateId: treasOffice })
    expect(reinstated.status).toBe(201)
    expect(reinstated.data.closed).toBe(true)
    expect((await admin.query(`SELECT status FROM ue_authority_mandates WHERE id = $1`, [officeMandate])).rows[0].status).toBe('active')
    expect(await bylaws(vp)).toBe('served')
  }, 120_000)

  it('board and national-executive responsibilities are decided under distinct mandates, and the board reviews equity grants', async () => {
    // A board seat: a governance-review mandate for the steward, issued under the adopted rule with an independent approval.
    await adopt('governance_review', 'issue')
    const boardSeat = randomUUID()
    const fields = { holderUserId: stew.id, kind: 'governance_review', powers: ['issue_finding'], scope: { resourceIds: [BRANCH] }, sourceInstrument: 'Synthetic bylaw art. 20 (board)', effectiveAt: minutesAgo(), expiresAt: daysAhead(300) }
    const req = await call('mandateApproval', pres, { params: { id: boardSeat }, body: { ...fields, namedApproverIds: [vp.id] } })
    expect(req.status).toBe(201)
    expect((await call('decisions', vp, { params: { id: req.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('mandates', pres, { body: { ...fields, id: boardSeat, approvalRequestId: req.data.approvalRequestId } })).status).toBe(201)
    expect((await call('mandateAccept', stew, { params: { id: boardSeat } })).status).toBe(200)
    const propose = (decisions: Record<string, { mandateKind: string; power: string }>) =>
      call('versions', pres, { params: { kind: 'policy', key: 'governed-matters' }, body: { content: { schema: 'ue.governed-matters.v1', types: { board_resolution: { decisions } } }, sourceInstrument: 'Synthetic executive resolution 4', namedApproverIds: [vp.id] } })
    // One mandate kind for both responsibilities is refused before it can be proposed.
    const merged = await propose({ board_decided: { mandateKind: 'executive_office', power: 'approve' }, executive_decided: { mandateKind: 'executive_office', power: 'approve' } })
    expect(merged.status).toBe(400)
    expect(merged.code).toBe('INSTRUMENT_CONTENT_INVALID')
    const appended = await propose({ board_decided: { mandateKind: 'governance_review', power: 'issue_finding' }, executive_decided: { mandateKind: 'executive_office', power: 'approve' } })
    expect(appended.status).toBe(201)
    expect((await call('decisions', vp, { params: { id: appended.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    expect((await call('approveVersion', pres, { params: { kind: 'policy', key: 'governed-matters', versionId: appended.data.versionId } })).status).toBe(200)

    const resolution = async (responsibility: string, equityGrantRef: string | null = null) => {
      const opened = await open(pres, { matterType: 'board_resolution', title: `Resolution ${responsibility}`, subjectMemberUserId: null, opening: { responsibility, summary: 'Synthetic resolution', equityGrantRef } })
      expect(opened.status).toBe(201)
      const id = opened.data.id as string
      for (const party of [vp, stew]) expect((await act(pres, id, (await read(pres, id)).data.revision as number, { act: 'party_granted', payload: { principalUserId: party.id, role: 'body_member' } })).status).toBe(201)
      return id
    }
    const board = await resolution('board')
    // The executive title holds no board mandate: refused. The board seat decides.
    expect((await act(vp, board, 3, { act: 'board_decided', payload: { outcome: 'adopted', reasons: 'Executive attempt' }, decisionMandateId: officeMandate })).code).toBe('DECISION_MANDATE_NOT_HELD')
    expect((await act(stew, board, 3, { act: 'executive_decided', payload: { outcome: 'adopted', reasons: 'Wrong domain' }, decisionMandateId: boardSeat })).code).toBe('PRECONDITION_FAILED')
    expect((await act(stew, board, 3, { act: 'board_decided', payload: { outcome: 'adopted', reasons: 'Board resolution carried' }, decisionMandateId: boardSeat })).status).toBe(201)
    const executive = await resolution('national_executive')
    expect((await act(stew, executive, 3, { act: 'executive_decided', payload: { outcome: 'adopted', reasons: 'Board attempt' }, decisionMandateId: boardSeat })).code).toBe('DECISION_MANDATE_NOT_HELD')
    expect((await act(vp, executive, 3, { act: 'executive_decided', payload: { outcome: 'adopted', reasons: 'Executive decision' }, decisionMandateId: officeMandate })).status).toBe(201)
    const review = await resolution('equity_grant_review', 'equity-grant-synthetic-1')
    expect((await act(vp, review, 3, { act: 'board_decided', payload: { outcome: 'grant_continued', reasons: 'Executive attempt' }, decisionMandateId: officeMandate })).code).toBe('DECISION_MANDATE_NOT_HELD')
    expect((await act(stew, review, 3, { act: 'board_decided', payload: { outcome: 'grant_revoked', reasons: 'Purpose no longer met' }, decisionMandateId: boardSeat })).status).toBe(201)
  }, 120_000)
})
