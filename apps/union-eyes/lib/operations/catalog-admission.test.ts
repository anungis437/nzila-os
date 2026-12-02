import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import contract from './catalog-authority-contract.json'
import { admissionQueries, catalogContractDigest } from './catalog-admission-core.mjs'
import { createHash } from 'node:crypto'
import { canonicalAdmissionQueries, canonicalAdmissionQueriesForMajor, CANONICAL_AUTH_QUERIES, canonicalAuthMembershipQuery } from './canonical-catalog-admission'
import {CATALOG_INSTALLED_PROFILE_QUERY,CATALOG_INSTALLED_TARGET_QUERY} from '../../db/auth/catalog-installed-profile-source'
import { compileCatalogSnapshot } from './catalog-admission-batch'

const mocks = vi.hoisted(() => ({ execute: vi.fn(), transaction: vi.fn(), role: vi.fn(), jit: vi.fn() }))
vi.mock('@nzila/db', () => ({ db: { execute: mocks.execute, transaction: mocks.transaction } }))

type Row = Record<string, unknown>
const dialect = new PgDialect()
const legacyStatements = admissionQueries.map(query => query.sql)
const canonicalStatements = [...legacyStatements, ...canonicalAdmissionQueries]
const pg15Statements = [...legacyStatements,...canonicalAdmissionQueriesForMajor(15)]
const plans = [legacyStatements, canonicalStatements,pg15Statements]
const versionQuery = "SELECT pg_catalog.current_setting('server_version_num') AS server_version_num"
// These tests isolate overlapping catalogue transport. The legacy fixture declares no functions.
// Canonical fixtures lack an actual installed-purpose proof and must deny; they never manufacture one.
const fixturePayload = {...contract.payload,currentFunctions:[], currentFunctionExecutionAttributes: [],requiredContainedParentPolicies:[],requiredPhysicalTriggers:[]}
const fixtureContract = {payload:fixturePayload,digest:catalogContractDigest(fixturePayload)}

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

function safeSnapshot(): Record<string, Row[]> {
  return {
    roles: ['union_eyes_runtime', 'union_eyes_system'].map(rolname => ({
      rolname, rolsuper: false, rolbypassrls: false, rolcreatedb: false, rolcreaterole: false,
    })),
    schemaUsage: [
      ...contract.payload.runtimeSchemaUsage.map(nspname => ({ rolname: 'union_eyes_runtime', nspname })),
      ...contract.payload.systemSchemaUsage.map(nspname => ({ rolname: 'union_eyes_system', nspname })),
    ],
  }
}

describe('catalog admission while inspections overlap', () => {
  let snapshot: Record<string, Row[]>
  let statements: string[]
  let serverVersion: string

  beforeEach(() => {
    vi.resetModules()
    vi.doMock('@nzila/db', () => ({ db: { execute: mocks.execute, transaction: mocks.transaction } }))
    vi.doMock('./catalog-authority-contract.json',()=>({default:fixtureContract}))
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '0')
    vi.stubEnv('UE_ENVIRONMENT', 'catalog-admission-unit')
    vi.stubEnv('DATABASE_URL', 'postgresql://catalog-unit.invalid/first')
    vi.stubEnv('GITHUB_SHA', 'catalog-admission-unit')
    mocks.execute.mockReset()
    mocks.transaction.mockReset(); mocks.role.mockReset(); mocks.jit.mockReset()
    mocks.role.mockResolvedValue([])
    mocks.jit.mockResolvedValue([])
    mocks.transaction.mockImplementation(async work => work({ execute: async (query: SQL) =>
      dialect.sqlToQuery(query).sql === 'SET LOCAL ROLE union_eyes_runtime' ? mocks.role()
        : dialect.sqlToQuery(query).sql === 'SET LOCAL jit=off' ? mocks.jit() : mocks.execute(query) }))
    snapshot = safeSnapshot()
    statements = []
    serverVersion = '160012'
    mocks.execute.mockImplementation(async (statement: SQL) => readBatch(dialect.sqlToQuery(statement).sql))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.doUnmock('./catalog-authority-contract.json')
  })

  function read(statement: string): Row[] {
    statements.push(statement)
    if(statement===versionQuery) return [{server_version_num:serverVersion}]
    const query = admissionQueries.find(item => item.sql === statement)
    return structuredClone(query ? snapshot[query.name] ?? [] : [])
  }

  function readBatch(statement: string): Row[] {
    if(statement===versionQuery) return read(statement)
    const plan = plans.find(statements => compileCatalogSnapshot(statements) === statement)
    if (!plan) throw new Error('Unexpected default database statement')
    return plan.map((query, index) => ({
      query_index: index,
      query_hash: createHash('sha256').update(query).digest('hex'),
      query_rows: read(query),
    }))
  }

  async function holdDefaultInspection(expectedStarts = 1) {
    const gate = deferred(), entered = deferred(), firstEntered = deferred()
    let starts = 0
    mocks.execute.mockImplementation(async (query: SQL) => {
      const statement = dialect.sqlToQuery(query).sql
      if (plans.some(statements => compileCatalogSnapshot(statements) === statement)) {
        starts++
        if (starts === 1) firstEntered.resolve()
        if (starts === expectedStarts) entered.resolve()
        await gate.promise
      }
      return readBatch(statement)
    })
    return { gate, entered, firstEntered, starts: () => starts }
  }

  it('inspects every original query once for five concurrent default requests', async () => {
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    const held = await holdDefaultInspection()
    const requests = Array.from({ length: 5 }, () => evaluateCatalogAdmission())
    await held.entered.promise
    expect(held.starts()).toBe(1)
    held.gate.resolve()
    const reports = await Promise.all(requests)
    expect(reports.every(report => report.ok)).toBe(true)
    expect(statements).toEqual(admissionQueries.map(query => query.sql))
    expect(mocks.execute).toHaveBeenCalledTimes(1)
    reports[0].violations.push('caller-local diagnostic')
    expect(reports[1].violations).toEqual([])
  })

  it('probes the actual major then reads all canonical checks in one fresh catalog statement', async () => {
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    await expect(evaluateCatalogAdmission()).rejects.toThrow('UE_INSTALLED_SOURCE_LIVE_PROOF_REQUIRED')
    expect(mocks.execute).toHaveBeenCalledTimes(2)
    expect(statements).toEqual([versionQuery,...canonicalStatements])
    statements = []
    await expect(evaluateCatalogAdmission(async statement => read(statement))).rejects.toThrow('UE_INSTALLED_SOURCE_LIVE_PROOF_REQUIRED')
    expect(statements).toEqual([versionQuery,...legacyStatements,CANONICAL_AUTH_QUERIES.roles,canonicalAuthMembershipQuery(16),CATALOG_INSTALLED_PROFILE_QUERY,CATALOG_INSTALLED_TARGET_QUERY])
  })

  it('uses the identical default snapshot programme on a caller-owned executor without entering the default pool',async()=>{
    const {evaluateCatalogAdmission,evaluateCatalogAdmissionSnapshot}=await import('./catalog-admission')
    const calls:string[]=[]
    const explicit=await evaluateCatalogAdmissionSnapshot(async statement=>{calls.push(statement);return readBatch(statement)})
    expect(calls).toEqual([compileCatalogSnapshot(legacyStatements)])
    expect(mocks.execute).not.toHaveBeenCalled();expect(mocks.transaction).not.toHaveBeenCalled()
    statements=[]
    expect(await evaluateCatalogAdmission()).toEqual(explicit)
  })

  it('refuses a malformed caller-owned snapshot without falling back to per-query reads or the pool',async()=>{
    const {evaluateCatalogAdmissionSnapshot}=await import('./catalog-admission')
    const calls:string[]=[]
    await expect(evaluateCatalogAdmissionSnapshot(async statement=>{calls.push(statement);return []})).rejects.toThrow('Catalog snapshot result count differs')
    expect(calls).toEqual([compileCatalogSnapshot(legacyStatements)])
    expect(mocks.execute).not.toHaveBeenCalled();expect(mocks.transaction).not.toHaveBeenCalled()
  })

  it('retains the captured default mode/environment when executor setup overlaps an environment change',async()=>{
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','0');vi.stubEnv('UE_ENVIRONMENT','captured-environment')
    const {evaluateCatalogAdmission}=await import('./catalog-admission')
    const pending=evaluateCatalogAdmission()
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1');vi.stubEnv('UE_ENVIRONMENT','later-environment')
    const report=await pending
    expect(report.environment).toBe('captured-environment');expect(report.ok).toBe(true)
    expect(statements).toEqual(legacyStatements)
  })

  it('rejects a malformed default snapshot and inspects afresh after that failure', async () => {
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    mocks.execute.mockImplementationOnce(async () => [])
    await expect(evaluateCatalogAdmission()).rejects.toThrow('Catalog snapshot result count differs')
    expect((await evaluateCatalogAdmission()).ok).toBe(true)
    expect(mocks.execute).toHaveBeenCalledTimes(2)
  })

  it('uses the actual PG15 projection without reading nonexistent per-edge option columns', async () => {
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1')
    serverVersion='150019'
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    await expect(evaluateCatalogAdmission()).rejects.toThrow('UE_INSTALLED_SOURCE_LIVE_PROOF_REQUIRED')
    expect(statements).toEqual([versionQuery,...pg15Statements])
    const membership=pg15Statements.find(statement=>statement.includes(' AS inherit_option'))!
    expect(membership).toContain('member.rolinherit AS inherit_option')
    expect(membership).not.toContain('m.inherit_option')
    expect(membership).not.toContain('m.set_option')
    expect(membership).toContain('BETWEEN 150000 AND 159999')
  })

  it.each(['170001','not-a-version'])('refuses unsupported or malformed actual major %s before a catalog batch',async version=>{
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1')
    serverVersion=version
    const { evaluateCatalogAdmission }=await import('./catalog-admission')
    await expect(evaluateCatalogAdmission()).rejects.toThrow(/CANONICAL_POSTGRES_VERSION/)
    expect(statements).toEqual([versionQuery])
    expect(mocks.execute).toHaveBeenCalledTimes(1)
  })

  it('shares a running inspection across separately loaded route module copies', async () => {
    const first = await import('./catalog-admission')
    const held = await holdDefaultInspection()
    const health = first.evaluateCatalogAdmission()
    await held.entered.promise
    vi.resetModules()
    const second = await import('./catalog-admission')
    expect(first.evaluateCatalogAdmission).not.toBe(second.evaluateCatalogAdmission)
    const readiness = second.evaluateCatalogAdmission()
    held.gate.resolve()
    expect((await Promise.all([health, readiness])).every(report => report.ok)).toBe(true)
    expect(statements).toEqual(admissionQueries.map(query => query.sql))
  })

  it('performs a fresh scan after success and rejects newly unsafe actual rows', async () => {
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    expect((await evaluateCatalogAdmission()).ok).toBe(true)
    snapshot.roles[0].rolsuper = true
    const changed = await evaluateCatalogAdmission()
    expect(changed.ok).toBe(false)
    expect(changed.violations).toContain('union_eyes_runtime has a privileged attribute')
    expect(statements).toHaveLength(admissionQueries.length * 2)
  })

  it('does not cache an unsuccessful admission after the actual rows are repaired', async () => {
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    snapshot.roles[0].rolbypassrls = true
    expect((await evaluateCatalogAdmission()).ok).toBe(false)
    snapshot.roles[0].rolbypassrls = false
    expect((await evaluateCatalogAdmission()).ok).toBe(true)
    expect(statements).toHaveLength(admissionQueries.length * 2)
  })

  it('fails all overlapping callers on a read rejection and retries the next request afresh', async () => {
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    const held = await holdDefaultInspection()
    const unavailable = new Error('catalog reader unavailable')
    const firstRead = deferred()
    mocks.execute.mockImplementationOnce(async () => { firstRead.resolve(); await held.gate.promise; throw unavailable })
    const requests = Array.from({ length: 5 }, () => evaluateCatalogAdmission())
    // All requests are started before the single failed read settles.
    await firstRead.promise
    expect(mocks.execute).toHaveBeenCalledTimes(1)
    held.gate.resolve()
    const results = await Promise.allSettled(requests)
    expect(results.every(result => result.status === 'rejected' && result.reason === unavailable)).toBe(true)
    expect((await evaluateCatalogAdmission()).ok).toBe(true)
    expect(statements).toEqual(admissionQueries.map(query => query.sql))
  })

  it('keeps explicit connection executors independent of the default flight and each other', async () => {
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    const held = await holdDefaultInspection()
    const defaults = evaluateCatalogAdmission()
    await held.entered.promise
    const safe = vi.fn(async (statement: string) => read(statement))
    const unsafe = vi.fn(async (statement: string) => {
      const rows = read(statement)
      if (statement === admissionQueries[0].sql) rows[0].rolcreaterole = true
      return rows
    })
    const [one, two, denied] = await Promise.all([
      evaluateCatalogAdmission(safe), evaluateCatalogAdmission(safe), evaluateCatalogAdmission(unsafe),
    ])
    expect(one.ok).toBe(true)
    expect(two.ok).toBe(true)
    expect(denied.ok).toBe(false)
    expect(safe).toHaveBeenCalledTimes(admissionQueries.length * 2)
    expect(unsafe).toHaveBeenCalledTimes(admissionQueries.length)
    held.gate.resolve()
    expect((await defaults).ok).toBe(true)
  })

  for (const changed of ['environment', 'database', 'source', 'canonical mode'] as const) {
    it(`does not mix overlapping ${changed} contexts`, async () => {
      const { evaluateCatalogAdmission } = await import('./catalog-admission')
      const held = await holdDefaultInspection(2)
      const first = evaluateCatalogAdmission()
      await held.firstEntered.promise
      if (changed === 'environment') vi.stubEnv('UE_ENVIRONMENT', 'second-catalog-environment')
      if (changed === 'database') vi.stubEnv('DATABASE_URL', 'postgresql://catalog-unit.invalid/second')
      if (changed === 'source') vi.stubEnv('GITHUB_SHA', 'second-catalog-source')
      if (changed === 'canonical mode') vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
      const second = evaluateCatalogAdmission()
      await held.entered.promise
      held.gate.resolve()
      const [oldResult,newResult]=await Promise.allSettled([first,second])
      if(oldResult.status!=='fulfilled')throw oldResult.reason
      const oldContext=oldResult.value
      expect(oldContext.ok).toBe(true)
      expect(oldContext.environment).toBe('catalog-admission-unit')
      if(changed==='canonical mode'){expect(newResult.status).toBe('rejected');if(newResult.status==='rejected')expect(newResult.reason.message).toBe('UE_INSTALLED_SOURCE_LIVE_PROOF_REQUIRED')}
      else{if(newResult.status!=='fulfilled')throw newResult.reason;expect(newResult.value.ok).toBe(true);if(changed==='environment')expect(newResult.value.environment).toBe('second-catalog-environment')}
      expect(held.starts()).toBe(2)
    })
  }

  it('does not share a valid module flight with a separately packaged corrupt contract', async () => {
    const valid = await import('./catalog-admission')
    const held = await holdDefaultInspection(2)
    const safe = valid.evaluateCatalogAdmission()
    await held.firstEntered.promise
    vi.resetModules()
    vi.doMock('./catalog-authority-contract.json', () => ({ default: { ...contract, digest: '0'.repeat(64) } }))
    const corrupt = await import('./catalog-admission')
    const denied = corrupt.evaluateCatalogAdmission()
    await held.entered.promise
    held.gate.resolve()
    expect((await safe).ok).toBe(true)
    const rejected = await denied
    expect(rejected.ok).toBe(false)
    expect(rejected.violations).toContain('catalog contract digest is invalid')
  })
  it('enters the declared runtime role inside read-only transactions for canonical version and snapshot reads', async () => {
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1')
    const {evaluateCatalogAdmission}=await import('./catalog-admission')
    await expect(evaluateCatalogAdmission()).rejects.toThrow('UE_INSTALLED_SOURCE_LIVE_PROOF_REQUIRED')
    expect(mocks.transaction).toHaveBeenCalledTimes(2)
    expect(mocks.role).toHaveBeenCalledTimes(2)
    expect(mocks.jit).toHaveBeenCalledTimes(2)
    expect(mocks.transaction.mock.calls.every(call=>call[1]?.accessMode==='read only')).toBe(true)
    expect(mocks.execute).toHaveBeenCalledTimes(2)
    expect(mocks.role.mock.invocationCallOrder[0]).toBeLessThan(mocks.jit.mock.invocationCallOrder[0])
    expect(mocks.jit.mock.invocationCallOrder[0]).toBeLessThan(mocks.execute.mock.invocationCallOrder[0])
  })
  it('fails closed before any catalogue query if the login cannot enter its runtime role',async()=>{
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1');mocks.role.mockRejectedValue(new Error('controlled SET-role denial'))
    const {evaluateCatalogAdmission}=await import('./catalog-admission')
    await expect(evaluateCatalogAdmission()).rejects.toThrow('controlled SET-role denial')
    expect(mocks.execute).not.toHaveBeenCalled();expect(mocks.transaction).toHaveBeenCalledTimes(1)
  })
  it('fails closed before catalogue reads when its local JIT control is refused', async () => {
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
    mocks.jit.mockRejectedValue(new Error('controlled local JIT setting refusal'))
    const { evaluateCatalogAdmission } = await import('./catalog-admission')
    await expect(evaluateCatalogAdmission()).rejects.toThrow('controlled local JIT setting refusal')
    expect(mocks.execute).not.toHaveBeenCalled()
    expect(mocks.transaction).toHaveBeenCalledTimes(1)
  })
  it('does not fall back to an unscoped query after a canonical transaction fails',async()=>{
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1');mocks.transaction.mockRejectedValue(new Error('controlled transaction refusal'))
    const {evaluateCatalogAdmission}=await import('./catalog-admission')
    await expect(evaluateCatalogAdmission()).rejects.toThrow('controlled transaction refusal')
    await expect(evaluateCatalogAdmission()).rejects.toThrow('controlled transaction refusal')
    expect(mocks.execute).not.toHaveBeenCalled();expect(mocks.transaction).toHaveBeenCalledTimes(2)
  })

})
