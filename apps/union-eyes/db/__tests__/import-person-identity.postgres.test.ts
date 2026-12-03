/** Storage proof for imported identity evidence; these rows do not grant case authority. */
import { randomUUID } from 'node:crypto'
import pg from 'pg'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { sql, type SQL } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { installNativeBusinessContext, withNativeCanonicalActor } from '../../scripts/runtime/native-canonical-fixture'
import { seedDeclaredCanonicalActor } from './native-declared-actor'

const URL = process.env.UE_AUTHORITY_COMBINED_URL
const TABLES = ['ue_ingestion_person_crosswalk', 'ue_ingestion_person_resolutions', 'ue_ingestion_quarantined_records']

describe.skipIf(!URL)('imported person evidence under native tenant roles and FORCE RLS', () => {
  const organizations = [randomUUID(), randomUUID()]
  const batches = [randomUUID(), randomUUID()]
  const grievances = [randomUUID(), randomUUID()]
  const actor = `identity-storage-${randomUUID()}`
  let admin: pg.Client
  let client: ReturnType<typeof postgres>
  let db: ReturnType<typeof drizzle>

  const asRuntime = <T,>(organizationId: string, work: (tx: { execute: (query: SQL) => Promise<unknown> }) => Promise<T>) =>
    withNativeCanonicalActor(actor, organizationId, binding => db.transaction(async tx => {
      await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
      await installNativeBusinessContext(statement => tx.execute(statement), binding)
      return work(tx)
    }))
  const rows = async (organizationId: string, query: SQL) => {
    const result = await asRuntime(organizationId, tx => tx.execute(query))
    return Array.from(result as Iterable<Record<string, unknown>>)
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    client = postgres(URL!, { max: 2, onnotice: () => undefined })
    db = drizzle(client)
    for (const [index, organizationId] of organizations.entries()) {
      await admin.query(`INSERT INTO organizations
        (id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
        VALUES ($1,'Synthetic identity evidence',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,
      [organizationId, `identity-storage-${organizationId}`])
      await seedDeclaredCanonicalActor(admin, actor, organizationId, 'admin')
      await admin.query(`INSERT INTO grievances (id,organization_id,grievance_number,type,title,description,created_by)
        VALUES ($1,$2,$3,'individual','Synthetic identity case','Storage fixture',$4)`,
      [grievances[index], organizationId, `IDENTITY-${organizationId}`, actor])
      await admin.query(`INSERT INTO ingestion_batches (id,organization_id,source_system) VALUES ($1,$2,'synthetic-import')`,
        [batches[index], organizationId])
      await admin.query(`INSERT INTO ue_ingestion_batch_manifests
        (batch_id,organization_id,source_system,record_count,record_digest,mapping_digest)
        VALUES ($1,$2,'synthetic-import',1,$3,$4)`, [batches[index], organizationId, 'a'.repeat(64), 'b'.repeat(64)])
      await asRuntime(organizationId, async tx => {
        await tx.execute(sql`INSERT INTO ue_ingestion_person_crosswalk
          (organization_id,source_system,external_person_id,user_id,declared_by)
          VALUES (${organizationId}::uuid,'synthetic-import','person-001',${actor},${actor})`)
        await tx.execute(sql`INSERT INTO ue_ingestion_person_resolutions
          (organization_id,batch_id,grievance_id,external_case_id,person_role,user_id,method)
          VALUES (${organizationId}::uuid,${batches[index]}::uuid,${grievances[index]}::uuid,'case-001','member',${actor},'directory')`)
        await tx.execute(sql`INSERT INTO ue_ingestion_quarantined_records
          (organization_id,batch_id,record_index,external_case_id,person_role,reason_code,record_fingerprint)
          VALUES (${organizationId}::uuid,${batches[index]}::uuid,0,'case-unresolved','member','PERSON_UNRESOLVED',${'c'.repeat(64)})`)
      })
    }
  }, 120_000)

  afterAll(async () => {
    await client?.end({ timeout: 5 }).catch(() => undefined)
    await admin?.end().catch(() => undefined)
  })

  it('installs all three immutable evidence relations with ENABLE and FORCE RLS', async () => {
    const observed = (await admin.query(`SELECT c.relname,c.relrowsecurity,c.relforcerowsecurity,
      (SELECT count(*)::int FROM pg_trigger t JOIN pg_proc p ON p.oid=t.tgfoid
       WHERE t.tgrelid=c.oid AND NOT t.tgisinternal AND p.proname='ue_ingestion_immutable_guard' AND t.tgtype=27 AND t.tgenabled='O') AS immutable
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname=ANY($1::text[]) ORDER BY c.relname`, [TABLES])).rows
    expect(observed).toEqual(TABLES.slice().sort().map(relname => ({ relname, relrowsecurity: true, relforcerowsecurity: true, immutable: 1 })))
  })

  it('reads only its own evidence and rejects a foreign-tenant INSERT for every relation', async () => {
    for (const table of TABLES) {
      const identifier = sql.raw(table)
      expect(await rows(organizations[0], sql`SELECT count(*)::int AS n FROM ${identifier}`)).toEqual([{ n: 1 }])
      expect(await rows(organizations[0], sql`SELECT count(*)::int AS n FROM ${identifier} WHERE organization_id=${organizations[1]}::uuid`)).toEqual([{ n: 0 }])
      const recordType = sql.raw(`NULL::public.${table}`)
      const failure: unknown = await asRuntime(organizations[0], tx => tx.execute(sql`
        INSERT INTO ${identifier} SELECT (jsonb_populate_record(${recordType},to_jsonb(existing) || jsonb_build_object(
          'id',gen_random_uuid(),'organization_id',${organizations[1]}::text,'batch_id',${batches[1]}::text,
          'external_person_id','foreign-attempt','external_case_id','foreign-attempt','record_index',1))).*
        FROM ${identifier} existing LIMIT 1`)).then(() => null, error => error)
      const codes: unknown[] = []
      for (let error = failure as { code?: unknown; cause?: unknown } | null, depth = 0; error && depth < 8; depth += 1) {
        codes.push(error.code)
        error = error.cause as typeof error
      }
      expect(codes, `${table} must refuse through RLS, not a query or fixture error`).toContain('42501')
    }
  })

  it('refuses changes and deletion even by the fixture operator, preserving every evidence row', async () => {
    for (const [table, update] of [
      [TABLES[0], "declared_by='changed'"],
      [TABLES[1], "method='crosswalk'"],
      [TABLES[2], "reason_code='PERSON_CONFLICT'"],
    ]) {
      await expect(admin.query(`UPDATE ${table} SET ${update} WHERE organization_id=$1`, [organizations[0]]))
        .rejects.toThrow(/UE_INGESTION_RECORD_IMMUTABLE/)
      await expect(admin.query(`DELETE FROM ${table} WHERE organization_id=$1`, [organizations[0]]))
        .rejects.toThrow(/UE_INGESTION_RECORD_IMMUTABLE/)
      expect((await admin.query(`SELECT count(*)::int AS n FROM ${table} WHERE organization_id=$1`, [organizations[0]])).rows).toEqual([{ n: 1 }])
    }
  })
})
