/**
 * Django models equal the physical schema (UE-CONV-H-008): every Django model, measured against the database that Django `migrate`
 * plus the approved platform bootstrap builds, by `manage.py ue_physical_parity`.
 *
 * Proves:
 *   - the strict classes are empty: no model asks for a column or type the table lacks, none may send NULL into a NOT NULL column, no
 *     NOT NULL column without a default is unknown to its model (every ORM insert would fail), no model can write a value an enum
 *     or a CHECK rejects, no foreign key (of the two a column can carry) points where the model does not, and no model writes a
 *     default of its own over the column's, or where the column has none (a Django write and a Drizzle write of one row agree);
 *     (backend/core/management/commands/ue_physical_parity.py defines each class); canonical V2 retains the complete raw report and
 *     accounts only for exact source-declared client defaults and deferred NO ACTION keys after independent source/catalogue checks;
 *   - every column of every table is described by its model (COLUMN_UNKNOWN is zero): the models are complete, and what a response
 *     returns is named by the response (backend/core/api_projection.py, backend/core/api_surface.json), not by the model;
 *   - the advisory classes may only shrink: each has a pinned ceiling;
 *   - Django's migration state equals the models (`makemigrations --check`), so the migration history records what the tables are.
 *
 * Skipped unless UE_AUTHORITY_COMBINED_URL points at a disposable, fully bootstrapped database AND UE_AUTHORITY_DJANGO=1 (python with
 * the backend requirements is on PATH). It only reads, except the last test, which changes one column of its own clone and puts it back.
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'
import { beforeAll, describe, expect, it } from 'vitest'
import { assertCurrentSourceCommitments, type V2Plan } from '../../scripts/bootstrap-v2/source'
import { verifyDeclaredDefaults } from '../../scripts/bootstrap-v2/manifest-defaults'
import packagedSource from '../../lib/operations/catalog-v2-decisions.json'
import { projectCanonicalDjangoParity, type LiveModelFact, type PhysicalDefault, type PhysicalForeignKey } from './canonical-django-parity-source'
import { register as registerTsxCommonJs } from 'tsx/cjs/api'

const URL = process.env.UE_AUTHORITY_COMBINED_URL
const ENABLED = !!URL && process.env.UE_AUTHORITY_DJANGO === '1'
const BACKEND = resolve(__dirname, '..', '..', 'backend')
const ROOT = resolve(BACKEND, '../../..')

/** Advisory classes that remain open: a change that adds to one fails here; closing findings means lowering the ceiling. */
const ADVISORY_CEILING: Record<string, number> = {
  COLUMN_UNKNOWN: 0,
  CHECK_ABSENT: 0,
  FK_ABSENT: 0,
  PK_ABSENT: 0,
  TYPE_LOOSE: 0,
  UNIQUE_ABSENT: 0,
  // A model that requires a value where the table accepts NULL: the table is the looser side. Closed by platform 0072, so a new open one is a model edit that outran the platform.
  NOT_NULL_ABSENT: 0,
  // Columns that are `timestamp without time zone` under a DateTimeField: the platform declares them naive, and retyping them is a data decision.
  TIMESTAMP_NAIVE: 361,
  // A model's on_delete is applied by Django, in Python; the database rule is what a DELETE that does not go through the ORM gets. All of these are the safe direction
  // (the ORM cascades where the database refuses a raw delete): the test below holds the dangerous direction at zero, and this ceiling can only fall.
  FK_DELETE_RULE_MISMATCH: 164,
}

interface Finding {
  kind: string
  table: string
  column: string | null
  detail: Record<string, unknown>
}
interface Report {
  measured: number
  strict: number
  summary: Record<string, number>
  findings: Finding[]
}

describe.skipIf(!ENABLED)('Django models equal the physical schema', () => {
  const env = () => {
    const u = new globalThis.URL(URL!)
    return {
      ...process.env,
      DJANGO_SETTINGS_MODULE: 'config.settings',
      DJANGO_SECRET_KEY: 'parity-test-only',
      // Django runs here as an offline measurement tool over the operator connection, not as a canonical web or worker process: its
      // canonical settings refuse that (non-debug web/worker with dedicated credentials only), so this child process is not canonical.
      UE_CANONICAL_BOOTSTRAP_V2: '0',
      DJANGO_DEBUG: 'True',
      PGDATABASE: u.pathname.replace(/^\//, ''),
      PGUSER: decodeURIComponent(u.username),
      PGPASSWORD: decodeURIComponent(u.password),
      PGHOST: u.hostname,
      PGPORT: u.port || '5432',
      REDIS_URL: 'redis://127.0.0.1:6379/15',
    }
  }
  const manage = (args: string[]) =>
    spawnSync(process.env.UE_CLEANROOM_PYTHON || 'python', ['manage.py', ...args], {
      cwd: BACKEND,
      env: env(),
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    })

  type CanonicalContext = Omit<Parameters<typeof projectCanonicalDjangoParity>[0], 'report'>
  let canonicalContext: CanonicalContext | undefined
  // Historical ceilings remain unchanged. Canonical V2 proves its actual
  // source-selected defaults and FK semantics before accounting for raw findings.
  beforeAll(async () => {
    if (process.env.UE_CANONICAL_BOOTSTRAP_V2 !== '1') return
    const plan = JSON.parse(readFileSync(resolve(ROOT, 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'), 'utf8')) as V2Plan
    assertCurrentSourceCommitments(plan)
    expect(createHash('sha256').update(JSON.stringify(plan)).digest('hex')).toBe(packagedSource.currentSecurity.sourcePlanDigest)
    const run = spawnSync(process.env.UE_CLEANROOM_PYTHON || 'python', [resolve(__dirname, 'current-django-parity-model-facts.py')], {
      cwd: BACKEND, env: { ...env(), UE_PARITY_SOURCE_ROOT: ROOT }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
    })
    expect(run.status, 'Source-only live ORM metadata collection must succeed').toBe(0)
    const lines = run.stdout.split('\n').filter(line => line.startsWith('PARITY_MODEL_FACTS_JSON='))
    expect(lines).toHaveLength(1)
    const collected = JSON.parse(lines[0].slice('PARITY_MODEL_FACTS_JSON='.length)) as {
      models: LiveModelFact[]; djangoVersion: string; lockDigest: string
      databaseConnectionsDuringCollection: number; databaseCursorRequestsDuringCollection: number
      databaseGuardCounterexampleAttempts: { connect: number; cursor: number }
      databaseGuardCounterexampleRefusals: { connect: string; cursor: string }
    }
    expect(collected.djangoVersion).toBe(plan.currentModels.djangoVersion)
    expect(collected.lockDigest).toBe(plan.currentModels.lockDigest)
    expect(createHash('sha256').update(readFileSync(resolve(BACKEND, 'requirements.lock'))).digest('hex')).toBe(collected.lockDigest)
    expect(collected.databaseConnectionsDuringCollection).toBe(0)
    expect(collected.databaseCursorRequestsDuringCollection).toBe(0)
    expect(collected.databaseGuardCounterexampleAttempts).toEqual({ connect: 1, cursor: 1 })
    expect(collected.databaseGuardCounterexampleRefusals).toEqual({
      connect: 'PARITY_MODEL_FACTS_DATABASE_CONNECTION_FORBIDDEN',
      cursor: 'PARITY_MODEL_FACTS_DATABASE_QUERY_FORBIDDEN',
    })
    const liveModels = collected.models
    const admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    try {
      // verifyDeclaredDefaults loads each bound Drizzle declaration through CommonJS require, as it does under the tsx
      // runner of the plan generator; the same loader resolves their extensionless relative imports here.
      const unregister = registerTsxCommonJs()
      let declared: Awaited<ReturnType<typeof verifyDeclaredDefaults>>
      try { declared = await verifyDeclaredDefaults(admin, plan) } finally { unregister() }
      expect(declared.mismatches, 'Every actually declared server default remains independently required').toEqual([])
      const physicalDefaults = (await admin.query<PhysicalDefault>(`
        SELECT CASE WHEN n.nspname='public' THEN c.relname ELSE n.nspname||'.'||c.relname END AS table,
          a.attname AS column,pg_get_expr(d.adbin,d.adrelid) AS expression,
          a.attidentity<>'' AS identity,a.attgenerated<>'' AS generated
        FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE n.nspname IN ('public','user_management') AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped
      `)).rows
      const physicalForeignKeys = (await admin.query<PhysicalForeignKey>(`
        SELECT c.relname AS table,
          ARRAY(SELECT a.attname::text FROM unnest(k.conkey) WITH ORDINALITY u(attnum,ord)
            JOIN pg_attribute a ON a.attrelid=k.conrelid AND a.attnum=u.attnum ORDER BY u.ord) AS columns,
          CASE WHEN pn.nspname='public' THEN parent.relname ELSE pn.nspname||'.'||parent.relname END AS parent,
          ARRAY(SELECT a.attname::text FROM unnest(k.confkey) WITH ORDINALITY u(attnum,ord)
            JOIN pg_attribute a ON a.attrelid=k.confrelid AND a.attnum=u.attnum ORDER BY u.ord) AS referenced,
          CASE k.confdeltype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END AS "onDelete",
          CASE k.confupdtype WHEN 'a' THEN 'NO ACTION' WHEN 'r' THEN 'RESTRICT' WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' END AS "onUpdate",
          k.condeferrable AS deferrable,k.condeferred AS "initiallyDeferred",k.convalidated AS validated
        FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
        JOIN pg_class parent ON parent.oid=k.confrelid JOIN pg_namespace pn ON pn.oid=parent.relnamespace
        WHERE k.contype='f' AND n.nspname='public'
      `)).rows
      canonicalContext = { models: plan.currentModels.models, tables: plan.tables, liveModels, physicalDefaults, physicalForeignKeys, declaredServerDefaults: declared.expectations }
    } finally { await admin.end() }
  }, 180_000)

  let report: Report
  const measureFresh = (): Report => {
    const run = manage(['ue_physical_parity', '--json'])
    const line = `${run.stdout}`.split('\n').find((l) => l.startsWith('PARITY_JSON='))
    if (!line) throw new Error(`ue_physical_parity produced no report (exit ${run.status}): ${run.stderr.slice(-800)}`)
    const raw = JSON.parse(line.slice('PARITY_JSON='.length)) as Report
    if (!canonicalContext) return raw
    const projection = projectCanonicalDjangoParity({ ...canonicalContext, report: raw })
    console.warn('[ue-current-django-parity]', JSON.stringify({ rawReport: projection.rawReport, accounted: projection.accounted, unexpected: projection.report.findings, integrity: projection.integrity }))
    expect(projection.integrity, 'No unexplained current source/model/catalogue mismatch is permitted').toEqual([])
    return projection.report
  }
  const measure = () => (report ??= measureFresh())
  const render = (findings: readonly Finding[]) => findings.slice(0, 12).map((f) => `${f.kind} ${f.table}.${f.column ?? ''}`).join('\n')

  it('measures every Django model of the project', () => {
    expect(measure().measured).toBeGreaterThan(500)
  })

  it('has no strict finding: no ORM operation through a model fails or corrupts data', () => {
    const strict = measure().findings.filter((f) =>
      [
        'TABLE_ABSENT',
        'COLUMN_ABSENT',
        'TYPE_MISMATCH',
        'NARROWER_PHYSICAL',
        'NULL_CONTRACT_MISMATCH',
        'REQUIRED_COLUMN_UNKNOWN',
        'ENUM_MEMBER_ABSENT',
        'FK_TARGET_MISMATCH',
        'DEFAULT_DIVERGES',
        'CHECK_REFUSES_CHOICE',
      ].includes(f.kind),
    )
    expect(render(strict)).toBe('')
    expect(measure().strict).toBe(0)
  })

  it('holds every advisory class at or below its ceiling, and has no class that has no ceiling', () => {
    const over = Object.entries(measure().summary)
      .filter(([kind]) => kind in ADVISORY_CEILING)
      .filter(([kind, n]) => n > ADVISORY_CEILING[kind])
      .map(([kind, n]) => `${kind}: ${n} > ${ADVISORY_CEILING[kind]}`)
    expect(over).toEqual([])
    const unlisted = Object.keys(measure().summary).filter((k) => !(k in ADVISORY_CEILING))
    expect(unlisted).toEqual([])
  })

  it("has no foreign key whose database rule destroys what the model's on_delete protects", () => {
    const dangerous = measure().findings.filter((f) => f.kind === 'FK_DELETE_RULE_MISMATCH' && f.detail.risk === 'DB_DESTROYS_WHAT_ORM_PROTECTS')
    expect(render(dangerous)).toBe('')
  })

  it("has Django's migration state equal to the models", () => {
    const run = manage(['makemigrations', '--check', '--dry-run'])
    expect({ status: run.status, out: `${run.stdout}`.slice(-600) }).toEqual({ status: 0, out: expect.stringContaining('No changes detected') })
  })

  // Last, because it changes one column of this file's own clone and puts it back.
  it('knows an optional-extension column only in the shape platform 0063 creates it, with or without pgvector on the server', async () => {
    const embedding = (r: Report) => r.findings.filter((f) => f.table === 'knowledge_base' && f.column === 'embedding')
    expect(embedding(measure())).toEqual([])

    const admin = new pg.Client({ connectionString: URL })
    await admin.connect()
    try {
      const original = (
        await admin.query(
          `SELECT format_type(a.atttypid, a.atttypmod) AS type FROM pg_attribute a WHERE a.attrelid = 'public.knowledge_base'::regclass AND a.attname = 'embedding' AND NOT a.attisdropped`,
        )
      ).rows[0]?.type as string | undefined
      await admin.query('ALTER TABLE public.knowledge_base DROP COLUMN IF EXISTS embedding')

      // Without the column the table is complete; with the column under any other shape it is an unknown column.
      expect(embedding(measureFresh())).toEqual([])
      await admin.query('ALTER TABLE public.knowledge_base ADD COLUMN embedding text')
      expect(embedding(measureFresh()).map((f) => ({ kind: f.kind, physical: f.detail.physical }))).toEqual([{ kind: 'COLUMN_UNKNOWN', physical: 'text' }])

      await admin.query('ALTER TABLE public.knowledge_base DROP COLUMN embedding')
      if (original) await admin.query(`ALTER TABLE public.knowledge_base ADD COLUMN embedding ${original}`)
    } finally {
      await admin.end()
    }
  }, 180_000)
})
