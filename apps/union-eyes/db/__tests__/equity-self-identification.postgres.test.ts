/**
 * Equity self-identification on the canonical schema through the served routes (UEQ-SVC-04): voluntary and consent-bound,
 * readable only by the member, withdrawable with erasure, and disclosed only as suppressed aggregates under an explicit grant.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  // A disposable test key; the encryption service refuses a fallback key on a deployed runtime.
  process.env.FALLBACK_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')
})

const URL = process.env.UE_AUTHORITY_COMBINED_URL

vi.mock('@/db/db', async () => ({ db: (await import('./native-route-harness')).ambientDb }))
vi.mock('@/db', async () => ({ db: (await import('./native-route-harness')).ambientDb }))
vi.mock('@/lib/db/with-rls-context', async () => (await import('./native-route-harness')).rlsContextModule)
vi.mock('@/lib/audit/atomic-audit', async () => ({ persistAtomicAudit: (await import('./native-route-harness')).recordAudit }))
vi.mock('@/lib/api/with-api', async () => ({ withApi: (await import('./native-route-harness')).emulatedWithApi }))

const { harness } = await import('./native-route-harness')

type Handler = (ctx: unknown) => Promise<unknown>
const routes: Record<string, Record<string, Handler>> | null = URL
  ? {
      consent: (await import('@/app/api/equity/consent/route')) as never,
      selfIdentify: (await import('@/app/api/equity/self-identify/route')) as never,
      monitoring: (await import('@/app/api/equity/monitoring/route')) as never,
    }
  : null

describe.skipIf(!URL)('equity self-identification on the canonical schema', () => {
  const tag = randomUUID().slice(0, 8)
  const ORG = randomUUID()
  const OTHER = randomUUID()
  const member = { id: `eq-member-${tag}`, organizationId: ORG }
  const peer = { id: `eq-peer-${tag}`, organizationId: ORG }
  const officer = { id: `eq-officer-${tag}`, organizationId: ORG }
  const foreign = { id: `eq-foreign-${tag}`, organizationId: OTHER }
  let admin: pg.Client
  let noticeId = ''

  async function call(route: string, method: string, actor: { id: string; organizationId: string }, body?: unknown): Promise<{ ok: boolean; data?: any; code?: string }> {
    try {
      const data = await routes![route][method]({ organizationId: actor.organizationId, userId: actor.id, body, params: {} })
      return { ok: true, data }
    } catch (error) {
      return { ok: false, code: String((error as { code?: string }).code ?? (error as Error).message) }
    }
  }

  beforeAll(async () => {
    admin = await harness.start(URL!)
    for (const [id, name] of [[ORG, 'Equity local'], [OTHER, 'Other local']] as const)
      await admin.query(
        `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
         VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`, [id, name, `${name.toLowerCase().replace(/\W+/g, '-')}-${tag}`])
    await harness.setRole(member.id, ORG, 'member')
    await harness.setRole(peer.id, ORG, 'member')
    await harness.setRole(officer.id, ORG, 'officer')
    await harness.setRole(foreign.id, OTHER, 'member')
    await admin.query(`UPDATE equity_consent_notice_versions SET effective_until = now() WHERE purpose = 'equity_self_identification' AND status = 'reviewed' AND (effective_until IS NULL OR effective_until > now())`)
    noticeId = (await admin.query(`INSERT INTO equity_consent_notice_versions (purpose, version, notice, status, reviewed_by, reviewed_at, effective_from, retention_days)
      VALUES ('equity_self_identification', (SELECT coalesce(max(version), 0) + 1 FROM equity_consent_notice_versions WHERE purpose = 'equity_self_identification'),
              '{"en":"Synthetic reviewed notice","fr":"Avis synthétique révisé"}', 'reviewed', 'synthetic-reviewer', now(), now() - interval '1 minute', 365) RETURNING id`)).rows[0].id
  }, 180_000)

  afterAll(async () => {
    await admin?.end()
    await harness.stop()
  }, 60_000)

  it('stores nothing without consent, keeps each record to its member, and erases it on withdrawal', async () => {
    const identity = { genderIdentity: 'woman', racialized: true }
    expect((await call('selfIdentify', 'POST', member, identity)).code).toBe('FORBIDDEN')
    const consent = await call('consent', 'GET', member)
    expect(consent.data.notice.id).toBe(noticeId)
    expect(consent.data.consent).toBeNull()
    expect((await call('consent', 'POST', member, { noticeVersionId: noticeId, granted: true })).ok).toBe(true)
    expect((await call('selfIdentify', 'POST', member, identity)).data.status).toBe('stored')
    expect((await call('selfIdentify', 'GET', member)).data.data).toEqual(identity)
    // Nobody else reads it: another member of the organization, an officer, or a member of another organization.
    for (const other of [peer, officer, foreign]) expect((await call('selfIdentify', 'GET', other)).data.data).toBeNull()
    const stored = (await admin.query(`SELECT encrypted_payload::text AS payload FROM equity_self_identification_records WHERE subject_user_id = $1`, [member.id])).rows[0].payload
    expect(stored).not.toContain('woman')
    // Withdrawal erases the payload; the member reads nothing afterwards.
    expect((await call('consent', 'DELETE', member, { reason: 'I no longer consent' })).data).toMatchObject({ status: 'withdrawn', erasedRecords: 1 })
    expect((await admin.query(`SELECT encrypted_payload IS NULL AS erased, deleted_at IS NOT NULL AS deleted FROM equity_self_identification_records WHERE subject_user_id = $1`, [member.id])).rows[0])
      .toEqual({ erased: true, deleted: true })
    expect((await call('selfIdentify', 'GET', member)).data.data).toBeNull()
  }, 120_000)

  it('discloses only suppressed aggregates, and only to the holder of a live aggregate-only grant', async () => {
    expect((await call('consent', 'POST', peer, { noticeVersionId: noticeId, granted: true })).ok).toBe(true)
    expect((await call('selfIdentify', 'POST', peer, { genderIdentity: 'man', personWithDisability: true })).ok).toBe(true)
    expect((await call('monitoring', 'GET', officer)).code).toBe('FORBIDDEN')
    // A member holds no title for the monitoring route at all.
    expect((await call('monitoring', 'GET', peer)).code).toBe('FORBIDDEN')
    await admin.query(`INSERT INTO equity_disclosure_grants (organization_id, grantee_user_id, purpose, aggregate_only, minimum_cell_size, granted_by, expires_at)
      VALUES ($1, $2, 'equity_aggregate_monitoring', true, 10, 'synthetic-grantor', now() + interval '30 days')`, [ORG, officer.id])
    const disclosed = await call('monitoring', 'GET', officer)
    expect(disclosed.ok).toBe(true)
    // One contributing record is below the minimum cell: no count is disclosed.
    expect(disclosed.data.data.totalMembers).toBeNull()
    expect(disclosed.data.data.menCount).toBeNull()
    expect(disclosed.data.suppression.minimumCellSize).toBe(10)
    expect(JSON.stringify(disclosed.data)).not.toContain(peer.id)
    // A grant in this organization opens nothing in another one.
    await harness.setRole(officer.id, OTHER, 'officer')
    expect((await call('monitoring', 'GET', { id: officer.id, organizationId: OTHER })).code).toBe('FORBIDDEN')
    await admin.query(`UPDATE equity_disclosure_grants SET revoked_at = now() WHERE grantee_user_id = $1`, [officer.id])
    expect((await call('monitoring', 'GET', officer)).code).toBe('FORBIDDEN')
  }, 120_000)
})
