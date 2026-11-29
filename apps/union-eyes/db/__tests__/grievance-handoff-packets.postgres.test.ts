/**
 * Handoff packet storage (platform 0097, RLS scoped 0070) on real PostgreSQL, as the tenant runtime role.
 *
 * Under FORCE row-level security: the table forces RLS with tenant policies; an organization records and reads its own
 * packets and none of another organization's; a packet naming another organization or its grievance is refused; the
 * recipient cannot be the assembler; packets are append-only (a no-op update passes, any change or delete is refused).
 *
 * Skipped unless UE_AUTHORITY_COMBINED_URL points at an ADMIN connection to a disposable, fully bootstrapped database.
 */
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql, type SQL } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { nativeActionUrl, installNativeBusinessContext, withNativeCanonicalActor } from '../../scripts/runtime/native-canonical-fixture'
import { seedMembership, type Db } from './authority-kernel-harness'

const URL = process.env.UE_AUTHORITY_COMBINED_URL
const DIGEST = 'a'.repeat(64)

describe.skipIf(!URL)('handoff packet storage under FORCE RLS, as the runtime role', () => {
  const ORG_A = randomUUID()
  const ORG_B = randomUUID()
  const actor = (org: string) => `handoff-actor-${org}`
  let admin: pg.Client
  let client: ReturnType<typeof postgres>
  let db: ReturnType<typeof drizzle>
  const grievance: Record<string, string> = {}

  type Tx = { execute: (query: SQL) => Promise<unknown> }
  const rows = async <T>(tx: Tx, query: SQL) => {
    const result = (await tx.execute(query)) as unknown
    return (Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])) as T[]
  }
  async function asRuntime<T>(organizationId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return withNativeCanonicalActor(actor(organizationId), organizationId, (binding) =>
      db.transaction(async (tx) => {
        await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
        await installNativeBusinessContext((statement) => tx.execute(statement), binding)
        return work(tx as unknown as Tx)
      }),
    )
  }
  const packet = (org: string, grievanceId: string, recipient = 'national-recipient') => sql`INSERT INTO grievance_handoff_packets
    (organization_id, grievance_id, recipient_user_id, assembled_by, manifest, content, packet_sha256, included_documents, withheld_documents)
    VALUES (${org}::uuid, ${grievanceId}::uuid, ${recipient}, ${actor(org)}, '{"withheld":[]}'::jsonb, '{}'::jsonb, ${DIGEST}, 1, 0) RETURNING id::text`

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    client = postgres(nativeActionUrl('union_eyes_runtime', URL), { max: 2, onnotice: () => undefined })
    db = drizzle(client)
    const sfx = randomUUID().slice(0, 8)
    for (const org of [ORG_A, ORG_B]) {
      await admin.query(
        `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
         VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
        [org, `Handoff Fixture ${org.slice(0, 6)}`, `handoff-${sfx}-${org.slice(0, 6)}`],
      )
      const seed: Db = { exec: (text) => admin.query(text), query: (text, params) => admin.query(text, params) }
      await seedMembership(seed, actor(org), org, 'officer')
      grievance[org] = randomUUID()
      await admin.query(
        `INSERT INTO grievances (id, organization_id, grievance_number, type, title, description, created_by) VALUES ($1,$2,$3,'individual','Synthetic grievance','d',$4)`,
        [grievance[org], org, `GR-HO-${org.slice(0, 8)}`, actor(org)],
      )
    }
    await admin.query(`INSERT INTO grievance_handoff_packets (organization_id, grievance_id, recipient_user_id, assembled_by, manifest, content, packet_sha256, included_documents, withheld_documents)
      VALUES ($1,$2,'b-recipient','b-assembler','{}','{}',$3,0,0)`, [ORG_B, grievance[ORG_B], DIGEST])
  }, 120_000)

  afterAll(async () => {
    await client?.end({ timeout: 5 }).catch(() => undefined)
    await admin?.end().catch(() => undefined)
  })

  it('forces row-level security with tenant policies', async () => {
    const r = await admin.query(`SELECT c.relforcerowsecurity, (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid)::int AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'grievance_handoff_packets'`)
    expect(r.rows).toEqual([{ relforcerowsecurity: true, policies: expect.any(Number) }])
    expect(r.rows[0].policies).toBeGreaterThan(0)
  })

  it('records and reads its own packet, and none of the other organization', async () => {
    const [p] = await asRuntime(ORG_A, (tx) => rows<{ id: string }>(tx, packet(ORG_A, grievance[ORG_A])))
    expect(p.id).toMatch(/^[0-9a-f-]{36}$/)
    const seen = await asRuntime(ORG_A, (tx) => rows<{ organization_id: string }>(tx, sql`SELECT organization_id::text FROM grievance_handoff_packets`))
    expect(seen.map((r) => r.organization_id)).toEqual([ORG_A])
    expect(await asRuntime(ORG_A, (tx) => rows(tx, sql`SELECT 1 FROM grievance_handoff_packets WHERE organization_id = ${ORG_B}::uuid`))).toEqual([])
  })

  it('refuses a packet naming another organization or its grievance, and a recipient who is the assembler', async () => {
    await expect(asRuntime(ORG_A, (tx) => tx.execute(packet(ORG_B, grievance[ORG_B])))).rejects.toThrow()
    await expect(asRuntime(ORG_A, (tx) => tx.execute(packet(ORG_A, grievance[ORG_B])))).rejects.toThrow()
    await expect(asRuntime(ORG_A, (tx) => tx.execute(packet(ORG_A, grievance[ORG_A], actor(ORG_A))))).rejects.toThrow()
    expect((await admin.query(`SELECT count(*)::int AS n FROM grievance_handoff_packets WHERE grievance_id = $1`, [grievance[ORG_B]])).rows[0].n).toBe(1)
  })

  it('is append-only: a no-op update passes, a change or delete is refused', async () => {
    await admin.query(`UPDATE grievance_handoff_packets SET recipient_user_id = recipient_user_id WHERE organization_id = $1`, [ORG_A])
    await expect(admin.query(`UPDATE grievance_handoff_packets SET recipient_user_id = 'x' WHERE organization_id = $1`, [ORG_A])).rejects.toThrow(/append-only/)
    await expect(admin.query(`DELETE FROM grievance_handoff_packets WHERE organization_id = $1`, [ORG_A])).rejects.toThrow(/append-only/)
  })
})
