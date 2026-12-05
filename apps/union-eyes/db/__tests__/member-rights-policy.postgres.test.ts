/**
 * Member rights determination on the combined schema, as the real runtime role (G05: MEM-02, REP-22, AFP-06, GOV-05).
 *
 * The organization adopts its rights policy through the existing versioned governance instrument (append → kernel
 * approval → approve). The determination evaluates documentary facts and bargaining-unit employment under the CURRENT
 * approved version and never changes account, office or case authority.
 *
 * Negatives: no adopted policy, an adopted policy that conditions representation on good standing (invalid → fail closed),
 * a missing payroll deduction (not in standing) never removing representation, an attestation the system does not hold,
 * another member's rights, the wrong tenant.
 *
 * Voting (G15: AFP-08, AFP-06, AFP-07, GOV-05, GOV-19): a draft session's eligibility snapshot is derived at a cut-off by
 * bargaining unit under the policy adopted then, undecided members are escalated, the snapshot is taken once, an external
 * result is recorded provider-neutrally only for an externally conducted session, and the decision applies the adopted
 * threshold.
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
const routes = URL
  ? {
      versions: (await import('@/app/api/governance/instruments/[kind]/[key]/versions/route')) as unknown as Record<string, Handler>,
      approve: (await import('@/app/api/governance/instruments/[kind]/[key]/versions/[versionId]/approve/route')) as unknown as Record<string, Handler>,
      decisions: (await import('@/app/api/governance/authority/approvals/[id]/decisions/route')) as unknown as Record<string, Handler>,
      lifecycle: (await import('@/app/api/members/[id]/lifecycle/route')) as unknown as Record<string, Handler>,
      rights: (await import('@/app/api/members/[id]/rights/route')) as unknown as Record<string, Handler>,
      sessions: (await import('@/app/api/voting/sessions/route')) as unknown as Record<string, Handler>,
      eligibility: (await import('@/app/api/voting/sessions/[id]/eligibility/route')) as unknown as Record<string, Handler>,
      external: (await import('@/app/api/voting/sessions/[id]/external-result/route')) as unknown as Record<string, Handler>,
      results: (await import('@/app/api/voting/sessions/[id]/results/route')) as unknown as Record<string, Handler>,
    }
  : null

describe.skipIf(!URL)('member rights determination under an adopted policy', () => {
  const tag = `rgt${randomUUID().slice(0, 8)}`
  const BRANCH = randomUUID()
  const OTHER = randomUUID()
  const MEMBER_ROW = randomUUID()
  const PEER_ROW = randomUUID()
  const UNIT = randomUUID()
  const who = (role: string, organizationId = BRANCH) => ({ id: `${tag}-${role}-${randomUUID().slice(0, 6)}`, organizationId, role })
  const admin = who('admin')
  const vp = who('vice_president')
  const member = who('member')
  const peer = who('member')
  const foreignAdmin = who('admin', OTHER)
  let operator: pg.Client

  async function call(route: keyof NonNullable<typeof routes>, actor: { id: string; organizationId: string }, options: { method?: string; body?: unknown; params?: Record<string, string>; url?: string } = {}) {
    const method = options.method ?? 'POST'
    const response = await routes![route][method]({
      request: new Request(options.url ?? 'http://localhost/api/test', method === 'GET' ? { method } : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(options.body ?? {}) }),
      organizationId: actor.organizationId,
      userId: actor.id,
      body: options.body,
      params: options.params ?? {},
    })
    // A handler that returns a plain value is wrapped by production's withApi; the emulation hands it back unwrapped.
    if (!(response instanceof Response)) return { status: 200, data: response as unknown as Record<string, any>, code: undefined }
    const json = (await response.json()) as { data?: Record<string, any>; code?: string }
    return { status: response.status, data: (json.data ?? {}) as Record<string, any>, code: json.code }
  }
  const thrown = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { code?: string; statusCode?: number; status?: number })
  const KEY = { kind: 'policy', key: 'member-rights' }

  async function adopt(content: unknown) {
    const appended = await call('versions', admin, { params: KEY, body: { content, sourceInstrument: 'Synthetic bylaw: membership rights', namedApproverIds: [vp.id] } })
    expect(appended.status).toBe(201)
    expect((await call('decisions', vp, { params: { id: appended.data.approvalRequestId }, body: { decision: 'approved' } })).status).toBe(201)
    const approved = await call('approve', admin, { params: { ...KEY, versionId: appended.data.versionId } })
    expect(approved.status).toBe(200)
    return appended.data.version as number
  }
  async function fact(facet: string, value: string, expectedRevision = 0) {
    const r = await call('lifecycle', admin, {
      params: { id: MEMBER_ROW },
      body: { operationId: randomUUID(), facet, value, expectedRevision, effectiveFrom: '2026-01-01T00:00:00.000001Z', effectiveUntil: null, reviewState: 'documented', evidenceRef: 'Synthetic recorded source', note: null },
    })
    expect(r.status).toBe(200)
  }
  type Determination = { right: string; outcome: string; reasons: string[]; policyVersion: number | null }
  const rights = async (actor: typeof admin, row = MEMBER_ROW, url?: string) => {
    const r = await call('rights', actor, { method: 'GET', params: { id: row }, url })
    return { ...r, by: Object.fromEntries(((r.data.determinations ?? []) as Determination[]).map((d) => [d.right, d])) as Record<string, Determination> }
  }

  beforeAll(async () => {
    operator = await harness.start(URL!)
    for (const [id, name] of [[BRANCH, 'Branch'], [OTHER, 'Other']] as const)
      await operator.query(
        `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
         VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
        [id, `${name} ${tag}`, `${name.toLowerCase()}-${tag}-${id.slice(0, 6)}`],
      )
    for (const a of [admin, vp, member, peer, foreignAdmin]) await harness.setRole(a.id, a.organizationId, a.role)
    for (const [id, user] of [[MEMBER_ROW, member.id], [PEER_ROW, peer.id]])
      await operator.query(
        `INSERT INTO organization_members(id,organization_id,user_id,name,email,role,status,is_primary,exempt_from_per_capita,created_at,updated_at)
         VALUES($1,$2,$3,'Synthetic member',$4,'member','active',false,false,now(),now()) ON CONFLICT (id) DO NOTHING`,
        [id, BRANCH, user, `contact-${id}@example.test`],
      )
    const employer = randomUUID()
    await operator.query(`INSERT INTO employers(id, organization_id, name, employer_type) VALUES ($1,$2,'Synthetic employer','private')`, [employer, BRANCH])
    await operator.query(`INSERT INTO bargaining_units(id, organization_id, employer_id, name, unit_type) VALUES ($1,$2,$3,'Synthetic unit','full_time')`, [UNIT, BRANCH, employer])
    await operator.query(
      `INSERT INTO member_employment(organization_id, member_id, bargaining_unit_id, employment_status, hire_date, seniority_date, job_title)
       VALUES ($1,$2,$3,'active','2020-01-01','2020-01-01','Synthetic role')`,
      [BRANCH, MEMBER_ROW, UNIT],
    )
  }, 120_000)

  afterAll(async () => {
    await operator?.end()
    await harness.stop()
  })

  it('with no adopted policy nothing is presumed: every right reads no_adopted_policy', async () => {
    const r = await rights(admin)
    expect(r.status).toBe(200)
    expect(r.data.policy).toBeNull()
    expect(Object.values(r.by).map((d) => d.outcome)).toEqual(['no_adopted_policy', 'no_adopted_policy', 'no_adopted_policy', 'no_adopted_policy'])
  })

  it('a policy that makes representation depend on good standing cannot be proposed, so nothing is adopted', async () => {
    const refused = await call('versions', admin, { params: KEY, body: { content: { schema: 'ue.member-rights.v1', rights: { representation: { allOf: [{ kind: 'fact', facet: 'standing', anyOf: ['in_standing'] }] } } }, sourceInstrument: 'Synthetic bylaw: membership rights', namedApproverIds: [vp.id] } })
    expect(refused.status).toBe(400)
    expect(refused.code).toBe('INSTRUMENT_CONTENT_INVALID')
    const r = await rights(admin)
    expect(r.data.policy).toBeNull()
    expect(new Set(Object.values(r.by).map((d) => d.outcome))).toEqual(new Set(['no_adopted_policy']))
  })

  it('a missing payroll deduction never removes representation; each right is decided from its own facts', async () => {
    await adopt({
      schema: 'ue.member-rights.v1',
      rights: {
        representation: { allOf: [{ kind: 'fact', facet: 'represented_worker', anyOf: ['represented'] }] },
        democratic_vote: { allOf: [{ kind: 'fact', facet: 'membership_status', anyOf: ['active'] }, { kind: 'fact', facet: 'standing', anyOf: ['in_standing', 'exception_recorded'] }] },
        strike_ratification_vote: { allOf: [{ kind: 'bargaining_unit_employment' }, { kind: 'attestation', name: 'information_session' }] },
      },
    })
    await fact('represented_worker', 'represented')
    await fact('membership_status', 'active')
    await fact('standing', 'not_in_standing')
    const r = await rights(admin)
    expect(r.by.representation).toMatchObject({ outcome: 'eligible', reasons: [] })
    expect(r.by.democratic_vote).toMatchObject({ outcome: 'not_eligible', reasons: ['FACT_NOT_SATISFIED:standing=not_in_standing'] })
    // Employment in the unit is held; the information session is not recorded by the system: escalated, not inferred.
    expect(r.by.strike_ratification_vote).toMatchObject({ outcome: 'requires_review', reasons: ['ATTESTATION_REQUIRED:information_session'] })
    expect(r.by.office_candidacy).toMatchObject({ outcome: 'not_eligible', reasons: ['RIGHT_NOT_CONFERRED_BY_POLICY'] })
    // Another unit's vote: the member holds no employment there.
    const elsewhere = await rights(admin, MEMBER_ROW, `http://localhost/api/members/${MEMBER_ROW}/rights?unit=${randomUUID()}`)
    expect(elsewhere.by.strike_ratification_vote.reasons).toContain('NO_BARGAINING_UNIT_EMPLOYMENT')
    // A recorded exception restores the vote; the determination follows the facts, it never changed them.
    await fact('standing', 'exception_recorded', 1)
    expect((await rights(admin)).by.democratic_vote.outcome).toBe('eligible')
    expect((await operator.query('SELECT role, is_active FROM user_management.organization_users WHERE organization_id = $1 AND user_id = $2', [BRANCH, member.id])).rows)
      .toEqual([{ role: 'member', is_active: true }])
  })

  it('a draft session takes one eligibility snapshot at a cut-off, by unit, under the policy adopted then', async () => {
    const created = await call('sessions', admin, { body: { title: `Ratification ${tag}`, type: 'ratification', meetingType: 'ratification', allowAnonymous: true, governance: {
      decisionRule: { base: 'votes_cast', numerator: 2, denominator: 3, comparison: 'at_least', sourceInstrument: 'Synthetic bylaw art. 4' },
      conduct: { method: 'external', timeZone: 'America/Toronto', appealWindowDays: 14, tieRule: 'refer_to_adopted_procedure', acclamationWhenUnopposed: false },
    } } })
    expect(created.status).toBe(200)
    const sessionId = created.data.id as string
    // Before any rights policy was adopted nothing can be derived.
    const early = await thrown(call('eligibility', admin, { params: { id: sessionId }, body: { cutoffAt: '2020-01-01T00:00:00Z', right: 'strike_ratification_vote' } }))
    expect(early?.code).toMatch(/CONFLICT|NO_ADOPTED_RIGHTS_POLICY/)
    const snapshot = await call('eligibility', admin, { params: { id: sessionId }, body: { cutoffAt: new Date().toISOString(), right: 'democratic_vote', unitIds: [UNIT] } })
    expect(snapshot.data).toMatchObject({ eligible: 1, notEligible: 0, requiresReview: 0 })
    const stored = (await operator.query(`SELECT member_id::text, is_eligible, verification_status, voter_metadata->'snapshot'->>'outcome' AS outcome FROM voter_eligibility WHERE session_id = $1`, [sessionId])).rows
    expect(stored).toEqual([{ member_id: MEMBER_ROW, is_eligible: true, verification_status: 'verified', outcome: 'eligible' }])
    expect((await operator.query(`SELECT total_eligible_voters FROM voting_sessions WHERE id = $1`, [sessionId])).rows[0].total_eligible_voters).toBe(1)
    // Once per session.
    expect((await thrown(call('eligibility', admin, { params: { id: sessionId }, body: { cutoffAt: new Date().toISOString(), right: 'democratic_vote' } })))?.code).toMatch(/CONFLICT|ELIGIBILITY_ALREADY_RECORDED/)
    // The strike vote needs an information session the system does not hold: escalated, recorded undecided.
    const strike = await call('sessions', admin, { body: { title: `Strike ${tag}`, type: 'ratification', meetingType: 'ratification' } })
    const escalated = await call('eligibility', admin, { params: { id: strike.data.id }, body: { cutoffAt: new Date().toISOString(), right: 'strike_ratification_vote', unitIds: [UNIT] } })
    expect(escalated.data).toMatchObject({ eligible: 0, requiresReview: 1, escalations: [{ memberId: MEMBER_ROW, reasons: ['ATTESTATION_REQUIRED:information_session'] }] })
    expect((await operator.query(`SELECT is_eligible, verification_status FROM voter_eligibility WHERE session_id = $1`, [strike.data.id])).rows).toEqual([{ is_eligible: null, verification_status: 'pending' }])
    // An excluded unit removes the member from the snapshot entirely.
    const excluded = await call('sessions', admin, { body: { title: `Excluded ${tag}`, type: 'ratification', meetingType: 'ratification' } })
    expect((await call('eligibility', admin, { params: { id: excluded.data.id }, body: { cutoffAt: new Date().toISOString(), right: 'democratic_vote', excludeUnitIds: [UNIT] } })).data.eligible).toBe(0)
    // A member cannot take a snapshot; another organization cannot see the session.
    expect((await thrown(call('eligibility', member, { params: { id: excluded.data.id }, body: { cutoffAt: new Date().toISOString(), right: 'democratic_vote' } })))?.code).toMatch(/FORBIDDEN/)

    // The externally run ratification: certified counts only, decided against the adopted two-thirds threshold.
    const [yes, no] = ['Accept', 'Reject']
    const certified = { provider: 'Synthetic paper count', reference: 'COUNT-1', certifiedBy: 'Synthetic returning officer', certifiedAt: new Date(Date.now() - 60_000).toISOString(), eligibleVoters: 30, spoiledBallots: 0, evidenceRef: 'Synthetic count sheet', options: [{ label: yes, votes: 14 }, { label: no, votes: 7 }] }
    // A certification from the future is refused.
    expect((await thrown(call('external', admin, { params: { id: sessionId }, body: { ...certified, certifiedAt: new Date(Date.now() + 3_600_000).toISOString() } })))?.code).toMatch(/BAD_REQUEST|VALIDATION/)
    expect((await thrown(call('external', admin, { params: { id: strike.data.id }, body: certified })))?.code).toMatch(/CONFLICT|NOT_AN_EXTERNAL_SESSION/)
    const recorded = await call('external', admin, { params: { id: sessionId }, body: certified })
    expect(recorded.data).toMatchObject({ status: 'closed' })
    expect((await thrown(call('external', admin, { params: { id: sessionId }, body: certified })))?.code).toMatch(/CONFLICT|EXTERNAL_RESULT_ALREADY_RECORDED/)
    const results = await call('results', admin, { method: 'GET', params: { id: sessionId } })
    expect(results.data).toMatchObject({ certification: 'EXTERNALLY_CERTIFIED_RECORDED', decision: { outcome: 'carried', leadingOptionId: yes, thresholdMet: true, quorumMet: true } })
    expect(harness.audits.map((a) => a.action)).toEqual(expect.arrayContaining(['voting_session.eligibility_snapshot', 'voting_session.external_result_recorded']))
  })

  it('the member reads their own determination; another member and another organization cannot', async () => {
    expect((await rights(member)).status).toBe(200)
    const peerRead = await thrown(call('rights', peer, { method: 'GET', params: { id: MEMBER_ROW } }))
    expect(peerRead?.code ?? peerRead?.statusCode ?? peerRead?.status).toMatch(/FORBIDDEN|403/)
    const foreign = await thrown(call('rights', foreignAdmin, { method: 'GET', params: { id: MEMBER_ROW } }))
    expect(foreign?.code ?? foreign?.statusCode ?? foreign?.status).toMatch(/NOT_FOUND|404/)
  })

  it('a laid-off (workforce-adjusted) member votes in an event only under a policy adopted to admit that status', async () => {
    await operator.query(
      `INSERT INTO member_employment(organization_id, member_id, bargaining_unit_id, employment_status, hire_date, seniority_date, job_title)
       VALUES ($1,$2,$3,'layoff','2019-01-01','2019-01-01','Synthetic role')`,
      [BRANCH, PEER_ROW, UNIT],
    )
    const snapshotUnder = async (content: unknown, title: string) => {
      await adopt(content)
      const session = await call('sessions', admin, { body: { title: `${title} ${tag}`, type: 'ratification', meetingType: 'ratification' } })
      return (await call('eligibility', admin, { params: { id: session.data.id }, body: { cutoffAt: new Date().toISOString(), right: 'democratic_vote', unitIds: [UNIT] } })).data
    }
    expect(await snapshotUnder({ schema: 'ue.member-rights.v1', rights: { democratic_vote: { allOf: [{ kind: 'bargaining_unit_employment' }] } } }, 'Active only'))
      .toMatchObject({ eligible: 1, notEligible: 1 })
    expect(await snapshotUnder({ schema: 'ue.member-rights.v1', rights: { democratic_vote: { allOf: [{ kind: 'bargaining_unit_employment', admitStatuses: ['active', 'layoff'] }] } } }, 'Adjusted admitted'))
      .toMatchObject({ eligible: 2, notEligible: 0 })
  })

  it('a recorded member category decides an event under the adopted policy; an unrecorded category is escalated', async () => {
    await fact('membership_category', 'student')
    const policyFor = (anyOf: string[]) => ({ schema: 'ue.member-rights.v1', rights: { office_candidacy: { allOf: [{ kind: 'fact', facet: 'membership_category', anyOf }] } } })
    await adopt(policyFor(['regular']))
    expect((await rights(admin)).by.office_candidacy).toMatchObject({ outcome: 'not_eligible', reasons: ['FACT_NOT_SATISFIED:membership_category=student'] })
    await adopt(policyFor(['regular', 'student']))
    expect((await rights(admin)).by.office_candidacy.outcome).toBe('eligible')
    // The peer has no recorded category: never presumed either way.
    expect((await rights(admin, PEER_ROW)).by.office_candidacy).toMatchObject({ outcome: 'requires_review', reasons: ['FACT_MISSING:membership_category'] })
    // A value outside the category domain is refused by storage, not stored.
    const bad = await call('lifecycle', admin, { params: { id: MEMBER_ROW }, body: { operationId: randomUUID(), facet: 'membership_category', value: 'honorary', expectedRevision: 1,
      effectiveFrom: '2026-01-02T00:00:00.000001Z', effectiveUntil: null, reviewState: 'documented', evidenceRef: 'Synthetic recorded source', note: null } }).catch((e: { status?: number }) => ({ status: e.status ?? 400 }))
    expect(bad.status).toBeGreaterThanOrEqual(400)
  })
})

