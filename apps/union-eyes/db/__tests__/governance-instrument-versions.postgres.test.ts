/**
 * Versioned governance instruments on the combined schema, as the real runtime role (lane D: GOV-03, GOV-17).
 *
 * Storage (platform 0093, RLS 0066): append-only versions, approve-once by someone other than the author, no approval of a
 * version older than an approved one, no delete. Routes: the organization policy / interpretation register (kernel-decided
 * approval) and the representation protocol (saving appends a version; the approved version stays in force).
 *
 * Negatives: wrong tenant, a title-only executive, an approver whose membership was revoked after voting, an
 * affiliated-parent administrator, self-approval, stale approval, and an audit failure (nothing written).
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
      protocol: (await import('@/app/api/admin/representation-protocol/route')) as unknown as Record<string, Handler>,
    }
  : null

describe.skipIf(!URL)('versioned governance instruments on the combined schema', () => {
  const tag = `ins${randomUUID().slice(0, 8)}`
  const BRANCH = randomUUID()
  const PARENT = randomUUID()
  const OTHER = randomUUID()
  const who = (role: string, organizationId = BRANCH) => ({ id: `${tag}-${role}-${randomUUID().slice(0, 6)}`, organizationId, role })
  const author = who('member')
  const pres = who('president')
  const vp = who('vice_president')
  const treas = who('secretary_treasurer')
  const adminA = who('admin')
  const adminB = who('admin')
  const parentAdmin = who('admin', PARENT)
  const foreignPres = who('president', OTHER)
  let admin: pg.Client
  const KEY = { kind: 'policy', key: `leave-policy-${tag.slice(3)}` }

  type Actor = { id: string; organizationId: string }
  async function call(route: keyof NonNullable<typeof routes>, method: string, actor: Actor, options: { body?: unknown; params?: Record<string, string> } = {}) {
    const response = await routes![route][method]({
      request: new Request('http://localhost/api/test', { method, ...(options.body !== undefined && method !== 'GET' ? { body: JSON.stringify(options.body), headers: { 'content-type': 'application/json' } } : {}) }),
      organizationId: actor.organizationId,
      userId: actor.id,
      body: options.body,
      params: options.params ?? {},
    })
    const json = (await response.json()) as Record<string, unknown>
    return { status: response.status, json, data: (json.data ?? {}) as Record<string, any>, code: json.code as string | undefined }
  }
  const thrown = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as { code?: string })
  const vote = (actor: Actor, id: string) => call('decisions', 'POST', actor, { params: { id }, body: { decision: 'approved' } })
  const append = (actor: Actor, content: Record<string, unknown>, named: string[]) =>
    call('versions', 'POST', actor, { params: KEY, body: { content, sourceInstrument: 'Synthetic executive resolution', namedApproverIds: named } })
  const approve = (actor: Actor, versionId: string) => call('approve', 'POST', actor, { params: { ...KEY, versionId } })
  const history = (actor: Actor) => call('versions', 'GET', actor, { params: KEY })

  const newOrganization = (id: string, name: string) =>
    admin.query(
      `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
       VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
      [id, name, `${name.toLowerCase().replace(/\W+/g, '-')}-${tag}-${id.slice(0, 6)}`],
    )

  beforeAll(async () => {
    admin = await harness.start(URL!)
    await newOrganization(BRANCH, `Branch ${tag}`)
    await newOrganization(PARENT, `Parent ${tag}`)
    await newOrganization(OTHER, `Other ${tag}`)
    for (const a of [author, pres, vp, treas, adminA, adminB, parentAdmin, foreignPres]) await harness.setRole(a.id, a.organizationId, a.role)
  }, 120_000)

  afterAll(async () => {
    await admin?.end()
    await harness.stop()
  })

  const ids: Record<string, { versionId: string; approvalRequestId: string }> = {}

  it('appending records version 1 unapproved with its approval request; nothing is in force yet', async () => {
    expect((await append(author, { text: 'v1' }, [author.id])).code).toBe('SELF_APPROVAL')
    const v1 = await append(author, { text: 'v1' }, [vp.id])
    expect(v1.status).toBe(201)
    expect(v1.data.version).toBe(1)
    ids.v1 = v1.data as never
    const h = await history(author)
    expect(h.data.current).toBeNull()
    expect(h.data.pending.map((v: { version: number }) => v.version)).toEqual([1])
  })

  it('a version is approved only through the kernel: not before the vote, not by a title-only executive', async () => {
    expect((await approve(author, ids.v1.versionId)).code).toBe('APPROVAL_NOT_SATISFIED')
    // The president is an executive by title only: not named, no office mandate.
    expect((await vote(pres, ids.v1.approvalRequestId)).code).toBe('NOT_ELIGIBLE_APPROVER')
    expect((await vote(author, ids.v1.approvalRequestId)).status).toBe(403)
    expect((await vote(vp, ids.v1.approvalRequestId)).status).toBe(201)
    const audits = harness.audits.length
    const ok = await approve(author, ids.v1.versionId)
    expect(ok.status).toBe(200)
    expect(ok.data.approvedBy).toBe(vp.id)
    expect(harness.audits.slice(audits).map((a) => a.action)).toContain('governance_instrument.policy.approve')
    expect((await approve(author, ids.v1.versionId)).status).toBe(409)
    expect((await history(author)).data.current.version).toBe(1)
  })

  it('saving a revision never overwrites the approved version', async () => {
    const v2 = await append(author, { text: 'v2' }, [treas.id])
    expect(v2.data.version).toBe(2)
    ids.v2 = v2.data as never
    const h = await history(author)
    expect(h.data.current.version).toBe(1)
    expect(h.data.current.content).toEqual({ text: 'v1' })
    expect(h.data.pending.map((v: { version: number }) => v.version)).toEqual([2])
  })

  it('an approver whose membership is revoked after voting no longer counts', async () => {
    expect((await vote(treas, ids.v2.approvalRequestId)).status).toBe(201)
    await admin.query(`UPDATE user_management.organization_users SET is_active = false WHERE user_id = $1 AND organization_id = $2`, [treas.id, BRANCH])
    expect((await approve(author, ids.v2.versionId)).code).toBe('APPROVAL_NOT_SATISFIED')
    await admin.query(`UPDATE user_management.organization_users SET is_active = true WHERE user_id = $1 AND organization_id = $2`, [treas.id, BRANCH])
  })

  it('the current version never moves backwards: an older pending version cannot be approved once a newer one is', async () => {
    const v3 = await append(author, { text: 'v3' }, [vp.id])
    expect((await vote(vp, v3.data.approvalRequestId)).status).toBe(201)
    expect((await approve(author, v3.data.versionId)).status).toBe(200)
    const stale = await approve(author, ids.v2.versionId)
    expect(stale.status).toBe(409)
    expect(stale.code).toBe('INSTRUMENT_VERSION_STALE')
    const h = await history(author)
    expect(h.data.current.version).toBe(3)
    expect(h.data.versions).toHaveLength(3)
  })

  it('wrong tenant and an affiliated-parent administrator reach nothing', async () => {
    expect((await approve(foreignPres, ids.v2.versionId)).status).toBe(404)
    expect((await history(foreignPres)).data.versions).toEqual([])
    expect((await thrown(history({ id: parentAdmin.id, organizationId: BRANCH }))))?.toMatchObject({ code: 'FORBIDDEN' })
    expect((await history(parentAdmin)).data.versions).toEqual([])
    expect((await call('versions', 'POST', author, { params: { kind: 'representation_protocol', key: 'default' }, body: { content: {} } })).status).toBe(400)
  })

  it('an audit failure leaves no version behind', async () => {
    harness.failNextAudit()
    await expect(append(author, { text: 'lost' }, [vp.id])).rejects.toThrow(/audit sink unavailable/)
    expect((await history(author)).data.versions).toHaveLength(3)
  })

  it('the database alone refuses rewriting, deleting, pre-approved or out-of-order versions', async () => {
    const q = (text: string, values: unknown[] = []) => admin.query(text, values)
    await expect(q(`UPDATE ue_governance_instrument_versions SET content = '{"text":"rewritten"}' WHERE id = $1`, [ids.v1.versionId])).rejects.toThrow(/INSTRUMENT_VERSION_ALREADY_APPROVED/)
    await expect(q(`UPDATE ue_governance_instrument_versions SET content = '{"text":"rewritten"}' WHERE id = $1`, [ids.v2.versionId])).rejects.toThrow(/INSTRUMENT_VERSION_APPEND_ONLY/)
    await expect(q(`DELETE FROM ue_governance_instrument_versions WHERE id = $1`, [ids.v2.versionId])).rejects.toThrow(/INSTRUMENT_VERSION_APPEND_ONLY/)
    const insert = (version: number, approved: boolean) => q(
      `INSERT INTO ue_governance_instrument_versions (organization_id, instrument_kind, instrument_key, version, content, content_sha256, authored_by, approved_by, approved_at)
       VALUES ($1,'policy',$2,$3,'{}',repeat('a',64),'x',$4,$5)`, [BRANCH, KEY.key, version, approved ? 'y' : null, approved ? new Date() : null])
    await expect(insert(4, true)).rejects.toThrow(/INSTRUMENT_VERSION_APPROVED_ON_INSERT/)
    await expect(insert(9, false)).rejects.toThrow(/INSTRUMENT_VERSION_NOT_NEXT/)
    await expect(q(`UPDATE ue_governance_instrument_versions SET approved_by = authored_by, approved_at = now() WHERE id = $1`, [ids.v2.versionId])).rejects.toThrow(/independent_ck|STALE/)
  })

  describe('representation protocol', () => {
    const protocol = (primaryRepresentative: string) => ({
      protocol: {
        version: 1,
        primaryRepresentative,
        stewardPermissions: { canFileGrievance: true, canRepresent: true, canBeAssigned: true, canContactEmployer: true, canEscalate: false },
        representativeLabel: 'Representative',
        stewardLabel: 'Steward',
        minimumFilingRole: 'steward',
        minimumRepresentationRole: 'steward',
      },
    })
    const read = async () => (await call('protocol', 'GET', adminA)).json as Record<string, any>

    it('a save is a pending version; its author cannot approve it; another administrator can', async () => {
      expect((await call('protocol', 'PUT', adminA, { body: protocol('steward') })).status).toBe(200)
      expect((await read()).execution.status).toBe('pending_approval')
      expect((await call('protocol', 'POST', adminA)).status).toBe(403)
      expect((await call('protocol', 'POST', adminB)).status).toBe(200)
      const r = await read()
      expect(r.execution.executable).toBe(true)
      expect(r.versions.current.version).toBe(1)
    })

    it('saving a revision keeps the approved version in force until the revision is approved', async () => {
      expect((await call('protocol', 'PUT', adminA, { body: protocol('lro') })).status).toBe(200)
      const during = await read()
      expect(during.execution.executable).toBe(true)
      expect(during.protocol.primaryRepresentative).toBe('steward')
      expect(during.versions.pending.map((v: { version: number }) => v.version)).toEqual([2])
      expect((await call('protocol', 'POST', adminB)).status).toBe(200)
      const after = await read()
      expect(after.protocol.primaryRepresentative).toBe('lro')
      expect(after.versions.current.version).toBe(2)
      expect(after.versions.versions).toBe(2)
    })

    it('a member cannot save or approve the protocol', async () => {
      expect((await thrown(call('protocol', 'PUT', author, { body: protocol('officer') })))?.code).toBe('FORBIDDEN')
      expect((await thrown(call('protocol', 'POST', author)))?.code).toBe('FORBIDDEN')
    })
  })
})
