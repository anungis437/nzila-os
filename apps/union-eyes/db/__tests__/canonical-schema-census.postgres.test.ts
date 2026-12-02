/**
 * Canonical-schema census (UE-CONV-H-007).
 *
 * The Django-created relations the runtime writes were authored as stubs, and the Drizzle declarations the
 * application queries describe a different shape. This compares every Drizzle table declaration with the REAL
 * schema produced by Django `migrate` plus the approved bootstrap, and classifies each difference that would make a
 * runtime read or write fail:
 *
 *   TABLE_ABSENT          the declared relation does not exist
 *   COLUMNS_MISSING       the declaration selects or writes columns the relation lacks
 *   REQUIRED_UNDECLARED   the relation has a NOT NULL column with no default that the declaration cannot supply,
 *                         so every INSERT through the declaration fails
 *
 * Skipped unless UE_CENSUS_URL points at a disposable database prepared as in UE-FINAL-CONVERGENCE-CHECKPOINT-3.
 * The committed baseline is a ratchet: a table may leave it, never join it or gain a new defect. Regenerate with
 * UE_CENSUS_WRITE=1 only after fixing defects, so the baseline can only shrink.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { createHash } from 'node:crypto'
import * as canonicalAuthDeclarations from '../../../../packages/db/src/schema/auth'
import { assertCurrentSourceCommitments, type V2Plan } from '../../scripts/bootstrap-v2/source'
import packagedSource from '../../lib/operations/catalog-v2-decisions.json'
import { nativeActionUrl } from '../../scripts/runtime/native-canonical-fixture'
import { projectCanonicalCensus, type CensusShape } from './canonical-census-source-projection'
import { describe, expect, it } from 'vitest'
import { getTableConfig, PgTable } from 'drizzle-orm/pg-core'
import { is } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/node-postgres'
import * as declarations from '../schema'
import { duesTransactions } from '../schema/domains/finance/dues'
import { duesTransactions as queryDuesTransactions } from '../schema/dues-transactions-schema'

const URL = process.env.UE_CENSUS_URL
const BASELINE = path.resolve(__dirname, '../../../../docs/union-eyes/convergence/register/ue-canonical-schema-census.json')

type Defect = 'TABLE_ABSENT' | 'COLUMNS_MISSING' | 'REQUIRED_UNDECLARED'
interface Entry { table: string; defects: Defect[]; columnsMissing: string[]; requiredUndeclared: string[] }

async function census(client: pg.Client) {
  const extensions = new Set((await client.query<{ extname: string }>('SELECT extname FROM pg_extension')).rows.map((r) => r.extname))
  const rows = (
    await client.query<{ table_schema: string; table_name: string; column_name: string; is_nullable: string; column_default: string | null; is_generated: string; is_identity: string }>(
      `SELECT table_schema, table_name, column_name, is_nullable, column_default, is_generated, is_identity
         FROM information_schema.columns WHERE table_schema NOT IN ('pg_catalog', 'information_schema')`,
    )
  ).rows
  const live = new Map<string, typeof rows>()
  for (const r of rows) {
    const key = r.table_schema === 'public' ? r.table_name : `${r.table_schema}.${r.table_name}`
    live.set(key, [...(live.get(key) ?? []), r])
  }
  const seen = new Set<string>()
  const out: Entry[] = []
  for (const value of Object.values(declarations as Record<string, unknown>)) {
    if (!is(value, PgTable)) continue
    const config = getTableConfig(value)
    const qualified = config.schema && config.schema !== 'public' ? `${config.schema}.${config.name}` : config.name
    if (seen.has(qualified)) continue
    seen.add(qualified)
    const cols = live.get(qualified)
    if (!cols) {
      out.push({ table: qualified, defects: ['TABLE_ABSENT'], columnsMissing: [], requiredUndeclared: [] })
      continue
    }
    const liveNames = new Set(cols.map((c) => c.column_name))
    // A column whose type an optional extension provides (pgvector) is created by platform 0063 where the server offers the extension, and is not a
    // divergence where it does not.
    const needsMissingExtension = (c: { getSQLType(): string }) => /^vector\b/i.test(c.getSQLType()) && !extensions.has('vector')
    const declared = new Set(config.columns.filter((c) => !needsMissingExtension(c)).map((c) => c.name))
    const columnsMissing = [...declared].filter((c) => !liveNames.has(c)).sort()
    const requiredUndeclared = cols
      .filter((c) => c.is_nullable === 'NO' && c.column_default === null && c.is_generated === 'NEVER' && c.is_identity === 'NO' && !declared.has(c.column_name))
      .map((c) => c.column_name)
      .sort()
    const defects: Defect[] = []
    if (columnsMissing.length) defects.push('COLUMNS_MISSING')
    if (requiredUndeclared.length) defects.push('REQUIRED_UNDECLARED')
    if (defects.length) out.push({ table: qualified, defects, columnsMissing, requiredUndeclared })
  }
  return { findings: out.sort((a, b) => a.table.localeCompare(b.table)), physical: [...live].map(([table, columns]) => ({ table, columns: columns.map(column => column.column_name) })) }
}

describe.skipIf(!URL)('canonical schema census against the real Django plus bootstrap schema', () => {
  it('records every declaration the real schema cannot serve, and no table gains a defect', async () => {
    const client = new pg.Client({ connectionString: URL })
    await client.connect()
    try {
      const observed = await census(client)
      const current = observed.findings
      if (process.env.UE_CANONICAL_BOOTSTRAP_V2 === '1') {
        if (process.env.UE_CENSUS_WRITE === '1') throw Error('CURRENT_SOURCE_CENSUS_MUST_NOT_GROW_HISTORICAL_BASELINE')
        const plan = JSON.parse(readFileSync(path.resolve(__dirname, '../../../../docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
        assertCurrentSourceCommitments(plan)
        expect(createHash('sha256').update(JSON.stringify(plan)).digest('hex')).toBe(packagedSource.currentSecurity.sourcePlanDigest)
        const shapes = (source: Record<string, unknown>): CensusShape[] => {
          const result = new Map<string, CensusShape>()
          for (const value of Object.values(source)) if (is(value, PgTable)) {
            const config = getTableConfig(value)
            const table = config.schema && config.schema !== 'public' ? `${config.schema}.${config.name}` : config.name
            if (!result.has(table)) result.set(table, { table, columns: config.columns.map(column => column.name) })
          }
          return [...result.values()]
        }
        const canonicalAuth = shapes(canonicalAuthDeclarations)
        for (const shape of canonicalAuth) {
          const replacement = plan.tables.find(table => table.name === shape.table)
          if (replacement) expect(replacement.source).toBe('packages/db/src/schema/auth.ts')
        }
        const projected = projectCanonicalCensus({ findings: current, declared: shapes(declarations), physical: observed.physical,
          plannedTables: plan.tables.map(table => table.name), exclusions: plan.exclusions, canonicalAuth })
        console.warn('[ue-current-census]', JSON.stringify({ raw: current.length, rawFindings: current, sourceAccounted: projected.accounted.length, accounted: projected.accounted,
          unexpected: projected.unexpected, integrity: projected.integrity }))
        expect(projected.integrity).toEqual([])
        expect(projected.unexpected).toEqual([])
        return
      }
      if (process.env.UE_CENSUS_WRITE === '1') {
        const lines = current.map((e) => '    ' + JSON.stringify(e)).join(',\n')
        writeFileSync(BASELINE, `{\n  "schemaVersion": 1,\n  "note": "Ratchet: entries may only be removed. See UE-CONV-H-007.",\n  "entries": [\n${lines}\n  ]\n}\n`)
        return
      }
      const baseline = new Map<string, Entry>((JSON.parse(readFileSync(BASELINE, 'utf8')).entries as Entry[]).map((e) => [e.table, e]))
      const regressions: string[] = []
      for (const e of current) {
        const b = baseline.get(e.table)
        if (!b) { regressions.push(`${e.table}: new defect ${e.defects.join(',')}`); continue }
        for (const d of e.defects) if (!b.defects.includes(d)) regressions.push(`${e.table}: new defect ${d}`)
        for (const c of e.columnsMissing) if (!b.columnsMissing.includes(c)) regressions.push(`${e.table}: column ${c} missing`)
        for (const c of e.requiredUndeclared) if (!b.requiredUndeclared.includes(c)) regressions.push(`${e.table}: required column ${c} undeclared`)
      }
      expect(regressions).toEqual([])
    } finally {
      await client.end()
    }
  }, 120_000)

  it('documents serves its declaration: the org_id mirror exists and can never name another tenant (platform 0016)', async () => {
    const client = new pg.Client({ connectionString: URL })
    await client.connect()
    try {
      const org = '00000000-0000-4000-8000-0000000000a1'
      const other = '00000000-0000-4000-8000-0000000000a2'
      await client.query(`INSERT INTO organizations (id, name, slug, organization_type, hierarchy_path, hierarchy_level, sectors, clc_affiliated, member_count, active_member_count, settings, features_enabled, status, created_at, updated_at, remittance_day)
        VALUES ($1,'census-doc','census-doc','local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1) ON CONFLICT (id) DO NOTHING`, [org])
      const cols = (await client.query(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'documents'`)).rows.map((r) => r.column_name)
      expect(cols).toContain('org_id')
      // The Django stub has no defaults, so a probe row must supply every required column itself.
      const required = (await client.query(
        `SELECT c.column_name, c.data_type, c.udt_name FROM information_schema.columns c
          WHERE c.table_schema = 'public' AND c.table_name = 'documents' AND c.is_nullable = 'NO' AND c.column_default IS NULL`,
      )).rows as { column_name: string; data_type: string; udt_name: string }[]
      const sample = async (c: { data_type: string; udt_name: string }): Promise<string> => {
        if (c.data_type === 'USER-DEFINED') return `'${(await client.query(`SELECT enumlabel FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = $1 ORDER BY e.enumsortorder LIMIT 1`, [c.udt_name])).rows[0].enumlabel}'`
        if (c.data_type === 'uuid') return 'gen_random_uuid()'
        if (c.data_type.startsWith('timestamp') || c.data_type === 'date') return 'now()'
        if (c.data_type === 'boolean') return 'false'
        if (/int|numeric|double|real/.test(c.data_type)) return '0'
        if (c.data_type === 'jsonb' || c.data_type === 'json') return "'{}'"
        if (c.data_type === 'ARRAY') return "'{}'"
        return "'x'"
      }
      const insert = async (orgId: string, mirror: string) => {
        const values: Record<string, string> = {}
        for (const c of required) values[c.column_name] = await sample(c)
        values.organization_id = `'${orgId}'`
        values.org_id = `'${mirror}'`
        const names = Object.keys(values)
        return client.query(`INSERT INTO documents (${names.join(', ')}) VALUES (${names.map((n) => values[n]).join(', ')})`)
      }
      await expect(insert(org, other)).rejects.toThrow(/documents_org_id_mirrors_organization_id/)
      await insert(org, org)
    } finally {
      await client.end()
    }
  }, 60_000)

  it('dues_transactions keeps both declarations and its shape (platform 0017), and the canonical source refuses it to every application role', async () => {
    // Finance features are outside this release. Inspect the declared shape;
    // exercise only fail-closed boundaries through genuine restricted logins.
    const owner = new pg.Client({ connectionString: URL })
    await owner.connect()
    try {
      const actual = (await owner.query<{ column_name: string }>(
        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='dues_transactions' ORDER BY column_name",
      )).rows.map(row => row.column_name)
      for (const declaration of [duesTransactions, queryDuesTransactions]) {
        const config = getTableConfig(declaration)
        expect(config.name).toBe('dues_transactions')
        expect(config.columns.every(column => actual.includes(column.name))).toBe(true)
      }
      const before = (await owner.query('SELECT count(*)::text AS count FROM public.dues_transactions')).rows
      for (const role of ['union_eyes_runtime', 'union_eyes_system'] as const) {
        const restricted = new pg.Client({ connectionString: nativeActionUrl(role, URL) })
        await restricted.connect()
        try {
          await restricted.query('BEGIN')
          await restricted.query(`SET LOCAL ROLE ${role}`)
          const identity = (await restricted.query(`SELECT current_user AS role,session_user AS login,
            effective.rolsuper,effective.rolbypassrls,login.rolinherit,login.rolsuper AS login_superuser,login.rolbypassrls AS login_bypass
            FROM pg_roles effective,pg_roles login WHERE effective.rolname=current_user AND login.rolname=session_user`)).rows[0]
          expect(identity.role).toBe(role)
          expect(identity.login).not.toBe(role)
          for (const key of ['rolsuper', 'rolbypassrls', 'rolinherit', 'login_superuser', 'login_bypass']) expect(identity[key]).toBe(false)
          await restricted.query("SELECT set_config('app.current_org_id',$1,true)", ['00000000-0000-4000-8000-0000000000b1'])
          for (const statement of [
            'SELECT * FROM public.dues_transactions LIMIT 1',
            'INSERT INTO public.dues_transactions DEFAULT VALUES',
            'UPDATE public.dues_transactions SET id=id',
            'DELETE FROM public.dues_transactions',
          ]) {
            await restricted.query('SAVEPOINT finance_denied')
            try { await expect(restricted.query(statement)).rejects.toMatchObject({ code: '42501' }) }
            finally { await restricted.query('ROLLBACK TO SAVEPOINT finance_denied') }
          }
        } finally {
          await restricted.query('ROLLBACK').catch(() => undefined)
          await restricted.end()
        }
        for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE'])
          expect((await owner.query("SELECT has_table_privilege($1,'public.dues_transactions',$2) AS allowed", [role, privilege])).rows[0].allowed).toBe(false)
        const exposedColumns = await owner.query(`SELECT attname FROM pg_attribute WHERE attrelid='public.dues_transactions'::regclass
          AND attnum>0 AND NOT attisdropped AND has_column_privilege($1,attrelid,attnum,'SELECT,INSERT,UPDATE')`, [role])
        expect(exposedColumns.rows).toEqual([])
      }
      expect((await owner.query('SELECT count(*)::text AS count FROM public.dues_transactions')).rows).toEqual(before)
    } finally { await owner.end() }
  }, 60_000)

  it('every relation evolved by a declared-shape migration can be selected through its declaration as the runtime role', async () => {
    const migrationDir = path.resolve(__dirname, '../migrations-platform')
    const evolved = readdirSync(migrationDir)
      .filter((f) => /^\d{4}_declared_shape_tranche_\d+\.sql$/.test(f))
      .flatMap((f) => [...readFileSync(path.join(migrationDir, f), 'utf8').matchAll(/^-- ([a-z0-9_]+)\s*$/gm)].map((m) => m[1]))
      .filter((n) => !['PLATFORM_SQL'].includes(n))
    expect(evolved.length).toBeGreaterThan(0)
    const byName = new Map<string, PgTable>()
    for (const value of Object.values(declarations as Record<string, unknown>)) {
      if (is(value, PgTable)) {
        const cfg = getTableConfig(value)
        if (!cfg.schema || cfg.schema === 'public') if (!byName.has(cfg.name)) byName.set(cfg.name, value)
      }
    }
    const org = '00000000-0000-4000-8000-0000000000c1'
    const client = new pg.Client({ connectionString: URL })
    await client.connect()
    const failures: string[] = []
    const skipped: string[] = []
    try {
      await client.query('BEGIN')
      await client.query('SET LOCAL ROLE union_eyes_runtime')
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [org])
      const db = drizzle(client)
      for (const name of evolved) {
        const table = byName.get(name)
        if (!table) { failures.push(`${name}: no declaration`); continue }
        // Several relations are deliberately insert-only for the runtime role; those cannot be selected by design.
        const canSelect = (await client.query("SELECT has_table_privilege('union_eyes_runtime', $1::regclass, 'SELECT') AS ok", [`public.${name}`])).rows[0].ok
        if (!canSelect) { skipped.push(name); continue }
        await client.query('SAVEPOINT s')
        try {
          await db.select().from(table).limit(1)
        } catch (error) {
          failures.push(`${name}: ${(error as Error).cause ? String(((error as Error).cause as Error).message) : (error as Error).message}`)
          await client.query('ROLLBACK TO SAVEPOINT s')
        }
      }
    } finally {
      await client.query('ROLLBACK').catch(() => undefined)
      await client.end()
    }
    expect(failures).toEqual([])
    expect(evolved.length - skipped.length).toBeGreaterThan(evolved.length / 2)
  }, 120_000)
})
