/**
 * What the converged schema does for the statements the declarations generate (UE-CONV-H-007), on real PostgreSQL. The convergence ratchet
 * (schema-convergence.postgres.test.ts) proves the shape; this proves the behaviour that shape exists for, through the ORM the application uses:
 *   - an insert that omits id, timestamps and defaulted columns succeeds and the database fills them (platform 0063);
 *   - a key declared unique is unique, so a duplicate is refused and ON CONFLICT can infer it (platform 0064);
 *   - a provider-assigned event id is stored as the text it is, not forced into a uuid (platform 0063);
 *   - a text[] declaration round-trips through a real text[] column (platform 0063);
 *   - a declared enum default and a widened column accept what the declaration allows (platforms 0062, 0063).
 *
 * Skipped unless UE_AUTHORITY_COMBINED_URL points at an ADMIN connection to a disposable, fully bootstrapped database.
 */
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { assertCurrentSourceCommitments, type V2Plan } from '../../scripts/bootstrap-v2/source'
import packaged from '../../lib/operations/catalog-v2-decisions.json'
import { currentSelectedScalarDefault, currentSelectedVarcharWidth } from './canonical-schema-behaviour-source'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { organizations, pilotApplications, pilotMetrics, webhookEvents } from '../schema'

const URL = process.env.UE_AUTHORITY_COMBINED_URL

describe.skipIf(!URL)('converged schema behaviour', () => {
  let client: pg.Client
  let db: ReturnType<typeof drizzle>
  const org = randomUUID()
  const canonical = process.env.UE_CANONICAL_BOOTSTRAP_V2 === '1'
  let source: V2Plan | undefined
  const application = () => ({ organizationName: 'Synthetic source-default control', organizationType: 'local',
    contactName: 'Casey', contactEmail: 'casey@example.test', memberCount: 40, jurisdictions: ['ON'], sectors: ['health care'],
    challenges: ['synthetic shape control'], goals: ['case continuity'] })

  beforeAll(async () => {
    if (canonical) {
      source = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
      assertCurrentSourceCommitments(source)
      expect(createHash('sha256').update(JSON.stringify(source)).digest('hex')).toBe(packaged.currentSecurity.sourcePlanDigest)
    }
    client = new pg.Client({ connectionString: URL })
    await client.connect()
    db = drizzle(client)
    await client.query(
      `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
       VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
      [org, 'Convergence Local', `convergence-${org}`],
    )
  })
  afterAll(async () => {
    await client?.end()
  })

  it('fills the id, timestamps and defaults an insert omits', async () => {
    // The same generic schema invariant uses nonfinancial metadata. No financial
    // record is persisted or activated to prove UUID/time/default initialization.
    const [created] = await db.insert(pilotApplications).values(application()).returning()
    expect(created.id).toMatch(/^[0-9a-f-]{36}$/)
    expect(created.submittedAt).toBeInstanceOf(Date)
    expect(created.status).toBe('submitted')
    expect(created.responses).toEqual({})
    const timestamps = (await client.query('SELECT created_at,updated_at FROM pilot_applications WHERE id=$1', [created.id])).rows[0]
    expect(timestamps.created_at).toBeInstanceOf(Date)
    expect(timestamps.updated_at).toBeInstanceOf(Date)
    const [metric] = await db.insert(pilotMetrics).values({ pilotId: created.id, organizationId: org,
      enrollmentDate: new Date(), organizerAdoptionRate: '0', memberEngagementRate: '0', avgTimeToResolution: '0',
      healthScore: '0', milestones: [], daysActive: 0, casesManaged: 0, lastCalculated: new Date() }).returning()
    expect(metric.pilotId).toBe(created.id)

  })

  it('refuses a duplicate of a declared unique key', async () => {
    const slug = `slug-${randomUUID()}`
    const insertOrganization = (id: string) =>
      client.query(
        `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
         VALUES ($1,$2,$3,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
        [id, slug, slug],
      )
    await insertOrganization(randomUUID())
    await expect(insertOrganization(randomUUID())).rejects.toMatchObject({ code: '23505' })
    // The same declared unique key is inferred by an actual ON CONFLICT clause.
    const ignored = await client.query(`INSERT INTO organizations
      (id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
      VALUES($1,$2,$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)
      ON CONFLICT(slug) DO NOTHING RETURNING id`, [randomUUID(), slug])
    expect(ignored.rows).toEqual([])
    expect(Number((await client.query('SELECT count(*) AS n FROM organizations WHERE slug=$1', [slug])).rows[0].n)).toBe(1)
  })

  it('stores a provider-assigned event id as the text it is', async () => {
    const id = `evt_${randomUUID().replace(/-/g, '').slice(0, 24)}`
    const provider = webhookEvents.provider.enumValues[0]
    // Production storeEvent supplies status explicitly. Since the canonical constant-default contract (a729a77e2) the
    // model's processing-state constant is also the server default; it is not a governed decision column.
    const status = canonical ? currentSelectedScalarDefault(source!, 'webhook_events', 'status', 'apps/union-eyes/backend/core/models.py') : 'received'
    if (status !== 'received') throw Error('CURRENT_WEBHOOK_RECEIVED_DEFAULT_CHANGED')
    if (canonical) {
      const statusDefault = await client.query(`SELECT pg_get_expr(d.adbin,d.adrelid) AS expression
        FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid='public.webhook_events'::regclass AND a.attname='status' AND NOT a.attisdropped`)
      expect(statusDefault.rows).toEqual([{ expression: "'received'::character varying(63)" }])
      const omitted = 'evt_' + randomUUID()
      await db.insert(webhookEvents).values({ id: omitted, organizationId: org, provider, eventType: 'member.updated', payload: {} })
      expect((await client.query('SELECT status FROM webhook_events WHERE id=$1', [omitted])).rows).toEqual([{ status: 'received' }])
    }
    await db.insert(webhookEvents).values({ id, organizationId: org, provider, eventType: 'member.updated', payload: { ok: true }, ...(canonical ? { status } : {}) })
    const [stored] = await db.select().from(webhookEvents).where(eq(webhookEvents.id, id))
    expect(stored.id).toBe(id)
    expect(stored.status).toBe('received')
    await expect(db.insert(webhookEvents).values({ id, organizationId: org, provider, eventType: 'member.updated', payload: {}, ...(canonical ? { status } : {}) })).rejects.toMatchObject({ cause: { code: '23505' } })
  })

  it('round-trips a text[] declaration through a text[] column', async () => {
    const [created] = await db
      .insert(pilotApplications)
      .values({
        organizationName: 'Local 1',
        organizationType: 'local',
        contactName: 'Casey',
        contactEmail: 'casey@example.org',
        memberCount: 40,
        jurisdictions: ['ON', 'QC'],
        sectors: ['health care'],
        challenges: ['paper, "quoted" and {braced}'],
        goals: ['automation'],
      })
      .returning()
    expect(created.jurisdictions).toEqual(['ON', 'QC'])
    expect(created.challenges).toEqual(['paper, "quoted" and {braced}'])
    const type = await client.query(`SELECT data_type FROM information_schema.columns WHERE table_name = 'pilot_applications' AND column_name = 'jurisdictions'`)
    expect(type.rows[0].data_type).toBe('ARRAY')
    // The database can use the array as one: this fails on a text column that merely stores a literal.
    const hit = await db.execute(sql`SELECT 1 FROM pilot_applications WHERE ${created.id}::uuid = id AND 'QC' = ANY (jurisdictions)`)
    expect(hit.rows.length).toBe(1)
  })

  it('accepts the width a declaration allows', async () => {
    const expectedWidth = canonical ? currentSelectedVarcharWidth(source!, 'voting_sessions', 'title', 'apps/union-eyes/backend/unions/models.py') : 500
    const title = 'x'.repeat(expectedWidth)
    await client.query(`CREATE TEMP TABLE _widths AS SELECT title FROM voting_sessions WHERE false`)
    await client.query(`INSERT INTO _widths (title) VALUES ($1)`, [title])
    const width = await client.query(
      `SELECT character_maximum_length AS len FROM information_schema.columns WHERE table_name = 'voting_sessions' AND column_name = 'title'`,
    )
    if (canonical) {
      expect(Number(width.rows[0].len)).toBe(expectedWidth)
      await expect(client.query('INSERT INTO _widths (title) VALUES ($1)', [title + 'x'])).rejects.toMatchObject({ code: '22001' })
    } else expect(Number(width.rows[0].len)).toBeGreaterThanOrEqual(expectedWidth)
  })

  it('keeps the organization row the other cases used', async () => {
    const [row] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, org))
    expect(row.id).toBe(org)
  })
})
