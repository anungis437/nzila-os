import { withAdditionalHistoricalCase, closeAdditionalHistoricalCases } from './fixtures/additional-historical-case'
/**
 * CURRENT verifies independently selected source policy/privilege geometry and the unchanged tenant/reminder invariants below.
 * Current grant tests are metadata drift proofs; historical job/route grant compatibility is not claimed.
 * The five 0055/0079 migration protocols retain their original bodies but fail before fixture writes/DDL while their distinct source profiles
 * require their own independently published SOURCE profile before any protocol DDL. Mode0 and receipt absence confer no context.
 * Needs an owned disposable PostgreSQL target and its genuine source context; no staging/application/finance-feature proof is implied.
 */
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { setNativeBusinessContext, withNativeCanonicalActor } from '../../scripts/runtime/native-canonical-fixture'
import { nativeTenantReaderId, seedDeclaredCanonicalActor } from './native-declared-actor'
import { qualifyCurrentCensusContext, assertCurrentCensusPolicies, expectedCurrentCensusPrivileges, type CurrentCensusContext } from './fixtures/current-census-context'

const CURRENT_CONTEXT_TITLES = process.env.UE_CANONICAL_BOOTSTRAP_V2 === '1'
const URL = process.env.UE_AUTHORITY_COMBINED_URL
const APP_ROOT = join(__dirname, '..', '..')
const RUNTIME = 'union_eyes_runtime'
const SYSTEM = 'union_eyes_system'

const statementsOf = (file: string, directory: 'migrations-platform' | 'migrations-cache') =>
  readFileSync(join(APP_ROOT, 'db', directory, file), 'utf8')
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean)

type Row = Record<string, unknown>


/** The five released-protocol callbacks use a distinct SOURCE-qualified client.
 * These helpers do not switch the current file's client or business context. */
function historicalCensusTools(client: pg.Client, organizationId: string, sourceId?: string) {
  const rows = async (sql: string, parameters: unknown[] = []) => (await client.query(sql, parameters)).rows as Row[]
  const run = async (statements: string[]) => { for (const statement of statements) await client.query(statement) }
  const shapeOf = async (tables: string[]) => (await rows(`SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,COALESCE((SELECT array_agg(p.polname::text ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid=c.oid),'{}'::text[]) AS policies FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1) ORDER BY c.relname`, [tables])).map(row => ({ ...row, policies: (row.policies as string[]).filter(name => !name.startsWith('ue_v2_')) }))
  const sessionPolicies = async (tables: string[]) => rows(`SELECT c.relname,p.polname,p.polpermissive FROM pg_policy p JOIN pg_class c ON c.oid=p.polrelid WHERE c.relnamespace='public'::regnamespace AND c.relname=ANY($1) AND p.polname LIKE 'ue\\_v2\\_%' ORDER BY 1,2`, [tables])
  const indexDefinition = async () => (await rows(`SELECT pg_get_indexdef('public.deadline_reminders_pending_uidx'::regclass) AS definition`))[0].definition as string
  const reminder = async (offsetDays: number, status: string, hash = 'hash-a') => {
    if (!sourceId) throw new Error('Historical reminder source is required')
    return client.query(`INSERT INTO deadline_reminders(source_table,source_deadline_id,organization_id,offset_days,scheduled_for,recipient_role,recipient_email,recipient_email_hash,status) VALUES('grievance_deadlines',$1,$2,$3,now()+interval '5 days','grievor','g@example.test',$4,$5)`, [sourceId,organizationId,offsetDays,hash,status])
  }
  const codeOf = (work: Promise<unknown>) => work.then(() => null, (error: { code?: string }) => error.code ?? 'ERROR')
  return { rows, run, shapeOf, sessionPolicies, indexDefinition, reminder, codeOf }
}
function sourceOwnedHistoricalSessionPolicies(sourceProfile: unknown, tables: string[]) {
  const source = sourceProfile as { phases: Array<{ id: string; catalogue: Array<{ kind: string; id: string; definition: { permissive?: string } }> }> }
  const phase = source.phases.find(row => row.id === 'C0055_REAPPLY')
  if (!phase) throw new Error('Independent C0055 source phase is required')
  return phase.catalogue.filter(row => row.kind === 'policy').flatMap(row => {
    const [schema, table, policy] = row.id.split('.')
    return schema === 'public' && tables.includes(table) && policy?.startsWith('ue_v2_')
      ? [{ relname: table, polname: policy, polpermissive: row.definition.permissive === 'PERMISSIVE' }] : []
  }).sort((a,b) => a.relname.localeCompare(b.relname) || a.polname.localeCompare(b.polname))
}

describe.skipIf(!URL)('cache 0055, platform 0079 and the declared privileges, on real PostgreSQL', () => {
  const tag = randomUUID().slice(0, 8)
  const ORG_A = randomUUID()
  const ORG_B = randomUUID()
  let admin: pg.Client
  let currentContext: CurrentCensusContext | null = null

  const rows = async <T extends Row = Row>(query: string, params: unknown[] = []) => (await admin.query<T>(query, params)).rows
  /** One statement as a real role in an organization, in a transaction that is rolled back; resolves to the rows, or to the SQLSTATE the database refused it with. */
  // Canonical V2 admits a runtime statement in an organization only in a verified business session (ue_v2_verified_business_session): in
  // one of the seeded organizations it runs in the real session of that organization's declared administrator; anywhere else, with none.
  const sessionOrgs = new Set<string>()
  const as = async (role: string, organizationId: string | null, statement: string, params: unknown[] = []): Promise<{ rows?: Row[]; code?: string }> => {
    const attempt = async (binding?: Parameters<typeof setNativeBusinessContext>[1]) => {
      await admin.query('BEGIN')
      try {
        await admin.query(`SET LOCAL ROLE ${role}`)
        await admin.query(`SELECT set_config('app.current_org_id', $1, true)`, [organizationId ?? ''])
        if (binding) await setNativeBusinessContext(admin, binding)
        return { rows: (await admin.query(statement, params)).rows as Row[] }
      } catch (error) {
        return { code: (error as { code?: string }).code }
      } finally {
        await admin.query('ROLLBACK')
      }
    }
    if (role === RUNTIME && organizationId && sessionOrgs.has(organizationId))
      return withNativeCanonicalActor(nativeTenantReaderId(organizationId, 'admin'), organizationId, (binding) => attempt(binding))
    return attempt()
  }
  // A column grant is a privilege too: canonical V2 grants some reads as exact column SELECTs (currentSecurity.approvedColumnGrants).
  const privileges = async (role: string, table: string) =>
    (await Promise.all(['SELECT', 'INSERT', 'UPDATE', 'DELETE'].map(async (operation) => [operation, (await rows(operation === 'DELETE' ? `SELECT has_table_privilege($1, $2, $3) AS held` : `SELECT has_any_column_privilege($1, $2, $3) AS held`, [role, `public.${table}`, operation]))[0].held]))).filter(([, held]) => held).map(([operation]) => operation as string)
  // The shape the migrations own. Canonical V2 adds its RESTRICTIVE verified-business-session policy (it can only narrow) on the tenant
  // relations; sessionPolicies() states exactly where.
  const sessionPolicies = async (tables: string[]) =>
    (await rows(`SELECT c.relname, p.polname, p.polpermissive FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1) AND p.polname LIKE 'ue\\_v2\\_%' ORDER BY 1, 2`, [tables]))
  const shapeOf = async (tables: string[]) =>
    (await rows(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity, COALESCE((SELECT array_agg(p.polname::text ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid = c.oid), '{}'::text[]) AS policies
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1) ORDER BY c.relname`,
      [tables],
    )).map((row) => ({ ...row, policies: (row.policies as string[]).filter((name) => !name.startsWith('ue_v2_')) }))

  const TABLES_0055 = ['committee_memberships', 'integration_sync_logs', 'job_classifications', 'shopify_config']

  beforeAll(async () => {
    if (!URL) throw new Error('UE_AUTHORITY_COMBINED_URL is required: this proof runs on a native PostgreSQL database')
    admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    currentContext = await qualifyCurrentCensusContext(admin, URL)
    for (const [id, name] of [[ORG_A, 'A'], [ORG_B, 'B']] as const) {
      await admin.query(
        `INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
         VALUES ($1, $2, $3, 'local', '{}', 0, '{}', false, 0, 0, '{}', '{}', 'active', now(), now(), 1)`,
        [id, `Org ${name} ${tag}`, `m0055-${name.toLowerCase()}-${tag}`],
      )
      await seedDeclaredCanonicalActor(admin, nativeTenantReaderId(id, 'admin'), id, 'admin')
      sessionOrgs.add(id)
    }
  }, 120_000)

  afterAll(async () => {
    try { await admin?.end() } finally { await closeAdditionalHistoricalCases() }
  })

  describe('cache 0055', () => {
    const SHAPE = [
      { relname: 'committee_memberships', relrowsecurity: true, relforcerowsecurity: true, policies: ['ue_parent_org_isolation_v2', 'ue_system_full_access'] },
      { relname: 'integration_sync_logs', relrowsecurity: true, relforcerowsecurity: true, policies: ['ue_parent_org_isolation_v2', 'ue_system_full_access'] },
      { relname: 'job_classifications', relrowsecurity: true, relforcerowsecurity: true, policies: ['ue_org_isolation_delete', 'ue_org_isolation_insert', 'ue_org_isolation_select', 'ue_org_isolation_update', 'ue_system_full_access'] },
      { relname: 'shopify_config', relrowsecurity: true, relforcerowsecurity: true, policies: ['ue_system_full_access'] },
    ]
    let classification: string
    let committeeA: string
    let committeeB: string
    let integrationA: string

    beforeAll(async () => {
      classification = (await rows<{ id: string }>(`INSERT INTO job_classifications (organization_id, job_title, job_code) VALUES ($1, 'Welder A', 'A-1'), ($2, 'Welder B', 'B-1') RETURNING id::text AS id`, [ORG_A, ORG_B]))[0].id
      committeeA = (await rows<{ id: string }>(`INSERT INTO committees (organization_id, name, committee_type) VALUES ($1, 'Committee A', 'bargaining') RETURNING id::text AS id`, [ORG_A]))[0].id
      committeeB = (await rows<{ id: string }>(`INSERT INTO committees (organization_id, name, committee_type) VALUES ($1, 'Committee B', 'bargaining') RETURNING id::text AS id`, [ORG_B]))[0].id
      await admin.query(`INSERT INTO committee_memberships (committee_id, member_id, start_date) VALUES ($1, 'a', current_date), ($2, 'b', current_date)`, [committeeA, committeeB])
      integrationA = (await rows<{ id: string }>(`INSERT INTO api_integrations (organization_id, name, integration_type, connection_type, created_by, field_mapping) VALUES ($1, 'A', 'hris', 'api', 'seed', '{}'::jsonb) RETURNING id::text AS id`, [ORG_A]))[0].id
      const integrationB = (await rows<{ id: string }>(`INSERT INTO api_integrations (organization_id, name, integration_type, connection_type, created_by, field_mapping) VALUES ($1, 'B', 'hris', 'api', 'seed', '{}'::jsonb) RETURNING id::text AS id`, [ORG_B]))[0].id
      await admin.query(`INSERT INTO integration_sync_logs (integration_id, sync_type, direction, status) VALUES ($1, 'manual', 'inbound', 'success'), ($2, 'manual', 'inbound', 'success')`, [integrationA, integrationB])
      await admin.query(`INSERT INTO shopify_config (org_id, shop_domain, storefront_token_secret_ref, webhook_secret_ref) VALUES ($1, $2, 'r', 'r')`, [ORG_A, `s-${tag}.myshopify.com`])
    })

    it('has forced row-level security and exactly the policies each relation\'s class needs', async () => {
      if (currentContext) {
        await assertCurrentCensusPolicies(admin, currentContext, TABLES_0055)
        expect((await shapeOf(TABLES_0055)).map(({ policies: _, ...row }) => row))
          .toEqual(SHAPE.map(({ policies: _, ...row }) => row))
        // The complete set is the exact source above; canonical permissive policies share the ue_v2_ prefix, so the single
        // restrictive verified-session policy of each relation is selected by its restrictiveness.
        expect((await sessionPolicies(TABLES_0055)).filter((row) => row.polpermissive === false)).toEqual(['committee_memberships', 'integration_sync_logs', 'job_classifications'].map((relname) => ({ relname, polname: 'ue_v2_verified_business_session', polpermissive: false })))
      } else {
        expect(await shapeOf(TABLES_0055)).toEqual(SHAPE)
        expect(await sessionPolicies(TABLES_0055)).toEqual([])
      }
    })

    it('shows the runtime role only its own organization\'s rows, directly (job_classifications) and through the parent (the two parent-owned relations)', async () => {
      const count = async (organizationId: string, table: string) => Number((await as(RUNTIME, organizationId, `SELECT count(*)::int AS n FROM ${table}`)).rows![0].n)

      expect([await count(ORG_A, 'job_classifications'), await count(ORG_B, 'job_classifications')]).toEqual([1, 1])
      expect([await count(ORG_A, 'committee_memberships'), await count(ORG_B, 'committee_memberships')]).toEqual([1, 1])
      expect([await count(ORG_A, 'integration_sync_logs'), await count(ORG_B, 'integration_sync_logs')]).toEqual([1, 1])
      expect(await count(randomUUID(), 'job_classifications')).toBe(0)
      expect(await count(randomUUID(), 'committee_memberships')).toBe(0)
      expect((await as(RUNTIME, null, `SELECT count(*)::int AS n FROM integration_sync_logs`)).rows![0].n).toBe(0)
    })

    it('refuses the runtime role a job classification it names for another organization, and changes nothing of another organization\'s', async () => {
      expect((await as(RUNTIME, ORG_A, `INSERT INTO job_classifications (organization_id, job_title, job_code) VALUES ($1, 'Smuggled', 'X')`, [ORG_B])).code).toBe('42501')
      expect((await as(RUNTIME, ORG_A, `UPDATE job_classifications SET job_title = 'Changed' WHERE organization_id = $1 RETURNING id`, [ORG_B])).rows).toEqual([])
      expect((await as(RUNTIME, ORG_A, `UPDATE job_classifications SET job_title = 'Changed' WHERE id = $1 RETURNING job_title`, [classification])).rows).toEqual([{ job_title: 'Changed' }])
      expect((await as(RUNTIME, ORG_A, `DELETE FROM job_classifications WHERE id = $1`, [classification])).code).toBe('42501')
    })

    it('lets the system role read the shop configuration and refuses the runtime role and every write', async () => {
      expect((await as(SYSTEM, null, `SELECT org_id::text AS org FROM shopify_config WHERE lower(shop_domain) = $1`, [`s-${tag}.myshopify.com`])).rows).toEqual([{ org: ORG_A }])
      expect((await as(RUNTIME, ORG_A, `SELECT 1 FROM shopify_config`)).code).toBe('42501')
      expect((await as(SYSTEM, null, `UPDATE shopify_config SET shop_domain = 'x.myshopify.com'`)).code).toBe('42501')
      expect((await as(SYSTEM, null, `DELETE FROM shopify_config`)).code).toBe('42501')
    })

    it('rolls back to relations without row security and applies again to the same shape', async () => withAdditionalHistoricalCase("migration-0055-0079-census-closures.postgres.test.ts", "cache 0055, platform 0079 and the declared privileges, on real PostgreSQL cache 0055 rolls back to relations without row security and applies again to the same shape", async historical => {
      const { run, shapeOf, sessionPolicies } = historicalCensusTools(historical.client, ORG_A)
      await run(statementsOf('0055_census_ctx3_promoted_relations_rls_closure.rollback.sql', 'migrations-cache'))
      expect(await shapeOf(TABLES_0055)).toEqual(SHAPE.map((entry) => ({ ...entry, relrowsecurity: false, relforcerowsecurity: false, policies: [] })))

      await run(statementsOf('0055_census_ctx3_promoted_relations_rls_closure.sql', 'migrations-cache'))
      expect(await shapeOf(TABLES_0055)).toEqual(SHAPE)
      expect(await sessionPolicies(TABLES_0055)).toEqual(sourceOwnedHistoricalSessionPolicies(historical.sourceProfile, TABLES_0055))
    }))

    it('refuses to apply when a relation it closes is missing', async () => withAdditionalHistoricalCase("migration-0055-0079-census-closures.postgres.test.ts", "cache 0055, platform 0079 and the declared privileges, on real PostgreSQL cache 0055 refuses to apply when a relation it closes is missing", async historical => {
      const admin = historical.client
      const { run } = historicalCensusTools(historical.client, ORG_A)
      await admin.query('BEGIN')
      try {
        await admin.query('ALTER TABLE public.shopify_config RENAME TO shopify_config_gone')
        await expect(run(statementsOf('0055_census_ctx3_promoted_relations_rls_closure.sql', 'migrations-cache'))).rejects.toThrow(/public\.shopify_config does not exist/)
      } finally {
        await admin.query('ROLLBACK')
      }
    }))
  })

  describe('platform 0079', () => {
    const SOURCE = randomUUID()
    beforeAll(async () => {
      if (!currentContext) return
      // A real formal parent in the same organization satisfies the unchanged
      // source-kind/organization guard; this is an owned SQL index fixture.
      const grievance = randomUUID(), actor = nativeTenantReaderId(ORG_A, 'admin')
      await admin.query(`INSERT INTO public.grievances
        (id,organization_id,created_by,represented_member_user_id,grievance_number,type,status,priority,title,description,
         is_group_grievance,is_arbitration_eligible,has_legal_implications,is_confidential,created_at,updated_at)
        VALUES($1,$2,$3::text,$3::text,$4,'individual','filed','medium','Owned pending-key fixture','Synthetic schema protocol input',false,false,false,false,now(),now())`,
        [grievance, ORG_A, actor, 'census-' + grievance])
      await admin.query(`INSERT INTO public.grievance_deadlines
        (id,grievance_id,deadline_type,due_date,status,confirmation_status,confirmed_at,confirmed_by,created_at,updated_at)
        VALUES($1,$2,'response',now()+interval '5 days','pending','HUMAN_CONFIRMED',now(),$3,now(),now())`,
        [SOURCE, grievance, actor])
      expect((await rows(`SELECT d.id::text FROM public.grievance_deadlines d JOIN public.grievances g ON g.id=d.grievance_id WHERE d.id=$1 AND g.organization_id=$2`, [SOURCE, ORG_A]))).toEqual([{ id: SOURCE }])
    })
    const reminder = (offsetDays: number, status: string, hash = 'hash-a') =>
      admin.query(
        `INSERT INTO deadline_reminders (source_table, source_deadline_id, organization_id, offset_days, scheduled_for, recipient_role, recipient_email, recipient_email_hash, status)
         VALUES ('grievance_deadlines', $1, $2, $3, now() + interval '5 days', 'grievor', 'g@example.test', $4, $5)`,
        [SOURCE, ORG_A, offsetDays, hash, status],
      )
    const codeOf = (work: Promise<unknown>) => work.then(() => null, (error: { code?: string }) => error.code ?? 'ERROR')

    it('makes the pending-uniqueness index a partial unique index over pending reminders, tagged by the migration', async () => withAdditionalHistoricalCase("migration-0055-0079-census-closures.postgres.test.ts", "cache 0055, platform 0079 and the declared privileges, on real PostgreSQL platform 0079 makes the pending-uniqueness index a partial unique index over pending reminders, tagged by the migration", async historical => {
      const { indexDefinition, rows } = historicalCensusTools(historical.client, ORG_A, SOURCE)
      expect(await indexDefinition()).toMatch(/CREATE UNIQUE INDEX deadline_reminders_pending_uidx .*\(source_deadline_id, recipient_email_hash, offset_days, reminder_kind\) WHERE \(status = 'pending'::text\)/)
      expect((await rows(`SELECT obj_description('public.deadline_reminders_pending_uidx'::regclass, 'pg_class') AS tag`))[0].tag).toBe('platform-migration:deadline_reminders_pending_partial')
    }))

    it('lets a cancelled reminder\'s offset be scheduled again, and still refuses two pending reminders with one key', async () => {
      await reminder(7, 'pending')
      expect(await codeOf(reminder(7, 'pending'))).toBe('23505')

      await admin.query(`UPDATE deadline_reminders SET status = 'cancelled' WHERE source_deadline_id = $1 AND offset_days = 7`, [SOURCE])
      await reminder(7, 'pending')
      await reminder(7, 'cancelled')

      expect(await rows(`SELECT status, count(*)::int AS n FROM deadline_reminders WHERE source_deadline_id = $1 GROUP BY status ORDER BY status`, [SOURCE])).toEqual([{ status: 'cancelled', n: 2 }, { status: 'pending', n: 1 }])
    })

    it('rolls back only while no cancelled and pending reminder share a key, restoring the all-status index; applying again restores the partial one', async () => withAdditionalHistoricalCase("migration-0055-0079-census-closures.postgres.test.ts", "cache 0055, platform 0079 and the declared privileges, on real PostgreSQL platform 0079 rolls back only while no cancelled and pending reminder share a key, restoring the all-status index; applying again restores the partial one", async historical => {
      const admin = historical.client
      const { rows, run, indexDefinition, reminder, codeOf } = historicalCensusTools(historical.client, ORG_A, SOURCE)
      await historical.prepareReminderConflict({ organizationId: ORG_A, sourceId: SOURCE })
      const rollback = statementsOf('0079_deadline_reminders_pending_partial.rollback.sql', 'migrations-platform')
      await expect(run(rollback)).rejects.toThrow(/share a key/)
      expect(await indexDefinition()).toMatch(/WHERE \(status = 'pending'::text\)/)

      await admin.query(`DELETE FROM deadline_reminders WHERE source_deadline_id = $1`, [SOURCE])
      await run(rollback)
      expect(await indexDefinition()).not.toMatch(/WHERE/)
      await reminder(3, 'pending', 'hash-b')
      expect(await codeOf(reminder(3, 'pending', 'hash-b'))).toBe('23505')
      await admin.query(`DELETE FROM deadline_reminders WHERE source_deadline_id = $1`, [SOURCE])

      await run(statementsOf('0079_deadline_reminders_pending_partial.sql', 'migrations-platform'))
      expect(await indexDefinition()).toMatch(/WHERE \(status = 'pending'::text\)/)
      expect((await rows(`SELECT obj_description('public.deadline_reminders_pending_uidx'::regclass, 'pg_class') AS tag`))[0].tag).toBe('platform-migration:deadline_reminders_pending_partial')
    }))

    it('refuses to roll back an index this migration did not make', async () => withAdditionalHistoricalCase("migration-0055-0079-census-closures.postgres.test.ts", "cache 0055, platform 0079 and the declared privileges, on real PostgreSQL platform 0079 refuses to roll back an index this migration did not make", async historical => {
      const admin = historical.client
      const { run } = historicalCensusTools(historical.client, ORG_A, SOURCE)
      await admin.query(`COMMENT ON INDEX public.deadline_reminders_pending_uidx IS NULL`)
      try {
        await expect(run(statementsOf('0079_deadline_reminders_pending_partial.rollback.sql', 'migrations-platform'))).rejects.toThrow(/was not made by this migration/)
      } finally {
        await admin.query(`COMMENT ON INDEX public.deadline_reminders_pending_uidx IS 'platform-migration:deadline_reminders_pending_partial'`)
      }
    }))
  })

  describe('the privileges the census declared', () => {
    const SYSTEM_HELD: Record<string, string[]> = {
      grievances: ['SELECT'],
      grievance_deadlines: ['SELECT'],
      deadline_audit_events: ['INSERT'],
      in_app_notifications: ['SELECT', 'INSERT', 'DELETE'],
      newsletter_distribution_lists: ['SELECT'],
      newsletter_list_subscribers: ['SELECT', 'UPDATE'],
      platform_invoices: ['SELECT', 'INSERT', 'UPDATE'],
      payment_allocations: ['INSERT'],
      platform_invoice_line_items: ['INSERT'],
      org_subscriptions: ['SELECT', 'INSERT', 'UPDATE'],
      pilot_applications: ['SELECT', 'INSERT', 'UPDATE'],
      external_data_sync_log: ['SELECT', 'INSERT', 'UPDATE'],
      claim_deadlines: ['SELECT'],
      claim_updates: ['SELECT'],
      workbook_governance_lineage_entries: ['SELECT'],
      shopify_config: ['SELECT'],
      course_registrations: ['SELECT'],
      training_courses: ['SELECT'],
      course_sessions: ['SELECT'],
      member_certifications: ['SELECT'],
    }
    const RUNTIME_HELD: Record<string, string[]> = {
      course_registrations: ['SELECT', 'INSERT', 'UPDATE'],
      employer_contacts: ['SELECT', 'INSERT', 'UPDATE'],
      clause_comparisons: ['SELECT', 'INSERT'],
      user_signatures: ['SELECT', 'INSERT', 'UPDATE'],
      job_classifications: ['SELECT', 'INSERT', 'UPDATE'],
      committee_memberships: ['SELECT'],
      integration_sync_logs: ['SELECT'],
    }

    it.each(Object.entries(SYSTEM_HELD))(CURRENT_CONTEXT_TITLES ? 'matches selected current source system privileges on %s without claiming historical job compatibility' : 'gives the system role what the cross-organization jobs need on %s', async (table, held) => {
      const actual = await privileges(SYSTEM, table)
      if (currentContext) expect(actual).toEqual(expectedCurrentCensusPrivileges(currentContext, SYSTEM, table))
      else expect(actual).toEqual(expect.arrayContaining(held))
    })

    it.each(Object.entries(RUNTIME_HELD))(CURRENT_CONTEXT_TITLES ? 'matches selected current source runtime privileges on %s without claiming historical route compatibility' : 'gives the runtime role what the corrected routes need on %s', async (table, held) => {
      const actual = await privileges(RUNTIME, table)
      if (currentContext) expect(actual).toEqual(expectedCurrentCensusPrivileges(currentContext, RUNTIME, table))
      else expect(actual).toEqual(expect.arrayContaining(held))
    })

    it('lets the system role delete nothing of what this task changed but the delivery markers of in_app_notifications', async () => {
      const deleting = (await Promise.all(Object.keys(SYSTEM_HELD).map(async (table) => ((await privileges(SYSTEM, table)).includes('DELETE') ? table : null)))).filter(Boolean)
      expect(deleting).toEqual(['in_app_notifications'])
    })

    it('keeps the system role off what the retired staging proof harness would have needed: no write on grievances or grievance_deadlines, nothing on notifications', async () => {
      expect(await privileges(SYSTEM, 'grievances')).toEqual(['SELECT'])
      expect(await privileges(SYSTEM, 'grievance_deadlines')).toEqual(['SELECT'])
      expect(await privileges(SYSTEM, 'notifications')).toEqual([])
    })

    it('gives neither role any privilege on the reward ledgers the census once declared: canonical V2 contains them (no reward authority)', async () => {
      // catalog-v2-decisions: reward_budget_envelopes and reward_wallet_ledger are CONTAINED_NO_AUTHORITY; the reward routes answer 501.
      for (const table of ['reward_budget_envelopes', 'reward_wallet_ledger'])
        for (const role of [SYSTEM, RUNTIME]) expect(await privileges(role, table), `${role} on ${table}`).toEqual([])
    })

    it('gives the runtime role no privilege on the system-only relations this task closed', async () => {
      expect(await privileges(RUNTIME, 'shopify_config')).toEqual([])
    })
  })
})
