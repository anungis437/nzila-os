/**
 * The operational console's tenant-isolation probe (lib/operations/runtime-probes.ts) measured against the canonical schema as the runtime role:
 * a real tenant row stays invisible to an organization that does not exist, and a policy that admits it is reported as a leak.
 */
import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const URL = process.env.UE_AUTHORITY_COMBINED_URL

vi.mock('@/db/db', async () => ({ db: (await import('./native-route-harness')).ambientDb }))
vi.mock('@/db', async () => ({ db: (await import('./native-route-harness')).ambientDb }))

const { harness } = await import('./native-route-harness')
const { probeTenantIsolation, ISOLATION_SENTINEL_TABLES } = await import('@/lib/operations/runtime-probes')

describe.skipIf(!URL)('runtime tenant-isolation probe on the canonical schema', () => {
  const ORG = randomUUID()
  const user = randomUUID()
  let admin: pg.Client

  beforeAll(async () => {
    admin = await harness.start(URL!)
    await admin.query(
      `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
       VALUES ($1,'Probe local',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`, [ORG, `probe-${ORG.slice(0, 8)}`])
    await harness.setRole(user, ORG, 'president')
    await admin.query(`INSERT INTO organization_members (organization_id, user_id, name, email, role, status) VALUES ($1, $2, 'Synthetic member', $3, 'member', 'active')`,
      [ORG, user, `${user}@example.test`])
  }, 180_000)

  afterAll(async () => {
    await admin?.end()
    await harness.stop()
  }, 60_000)

  it('sees no tenant row from an organization that does not exist, though the owning organization sees its row', async () => {
    const result = await probeTenantIsolation()
    expect(result).toMatchObject({ state: 'ok', visibleRows: 0 })
    expect(result.tables).toBeGreaterThanOrEqual(5)
    expect(result.tables).toBeLessThanOrEqual(ISOLATION_SENTINEL_TABLES.length)
    // The zero is meaningful: the same runtime role bound to the owning organization sees the seeded row.
    const own = await harness.tenant('union_eyes_runtime', ORG, user, (tx) => tx.execute(sql`SELECT count(*)::int AS n FROM organization_members`))
    expect(Number((own as unknown as { rows: Array<{ n: number }> }).rows[0].n)).toBeGreaterThan(0)
  })

  it('reports a table whose row-level security was switched off as a failed probe', async () => {
    // This database is this file's disposable clone; the misconfiguration is undone before the probe is measured again.
    await admin.query(`ALTER TABLE public.organization_members DISABLE ROW LEVEL SECURITY`)
    try {
      const result = await probeTenantIsolation()
      expect(result.state).toBe('fail')
      expect(result.visibleRows).toBeGreaterThan(0)
    } finally {
      await admin.query(`ALTER TABLE public.organization_members ENABLE ROW LEVEL SECURITY`)
    }
    expect((await probeTenantIsolation()).state).toBe('ok')
  })
})
