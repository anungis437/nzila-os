import { afterEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import type { SQL } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { appendCanonicalAuditLog, appendCanonicalPlatformAuditLog } from '../canonical-audit-chain'

// Controlled driver-contract fixture, not a native database or tenant-boundary proof.
const org = '11111111-1111-4111-8111-111111111111'
const dialect = new PgDialect()
const entry = { organizationId: org, action: 'case.note.add', resourceType: 'claim_updates', details: { synthetic: true } }
function fixture(envelope: 'array' | 'rows', overrideHead?: unknown) {
  const heads = new Map<string | null, string>()
  const inserted: { organizationId: string | null; contentHash: string; previousHash: string | null }[] = []
  const queries: string[] = []
  const wrap = (rows: unknown[]) => envelope === 'array' ? rows : { rows, command: 'SELECT', rowCount: rows.length, fields: [] }
  const tx = { execute: async (statement: SQL) => {
    const { sql: query, params } = dialect.sqlToQuery(statement)
    queries.push(query)
    if (query.includes('pg_advisory_xact_lock')) return wrap([])
    if (query.includes('ue_canonical_audit_chain_head')) return overrideHead === undefined
      ? wrap([{ content_hash: heads.get(params[0] as string | null) ?? null }]) : overrideHead
    if (query.includes('INSERT INTO public.audit_logs')) {
      const organizationId = params[2] as string | null
      const contentHash = params.at(-2) as string, previousHash = params.at(-1) as string | null
      if (previousHash !== (heads.get(organizationId) ?? null))
        throw Object.assign(new Error('AUDIT_CHAIN_PREDECESSOR_REQUIRED'), { code: '23514' })
      inserted.push({ organizationId, contentHash, previousHash }); heads.set(organizationId, contentHash)
      return wrap([])
    }
    throw new Error('UNEXPECTED_CONTROL_QUERY')
  } }
  return { tx: tx as unknown as RLSTx, inserted, queries }
}
afterEach(() => vi.unstubAllEnvs())
describe('canonical audit writer driver envelopes', () => {
  for (const envelope of ['array', 'rows'] as const) {
    it(`chains three actual writer calls under the ${envelope} execute contract`, async () => {
      vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
      const f = fixture(envelope)
      const first = await appendCanonicalAuditLog(f.tx, entry)
      const second = await appendCanonicalAuditLog(f.tx, entry)
      const third = await appendCanonicalAuditLog(f.tx, entry)
      expect(first.previousHash).toBeNull()
      expect(second.previousHash).toBe(first.contentHash)
      expect(third.previousHash).toBe(second.contentHash)
      expect(f.inserted).toHaveLength(3)
      expect(f.queries.filter(q => q.includes('pg_advisory_xact_lock'))).toHaveLength(3)
    })
    it(`keeps platform and tenant predecessors separate under ${envelope}`, async () => {
      vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
      const f = fixture(envelope)
      const tenant = await appendCanonicalAuditLog(f.tx, entry)
      const first = await appendCanonicalPlatformAuditLog(f.tx, entry)
      const second = await appendCanonicalPlatformAuditLog(f.tx, entry)
      const tenantSecond = await appendCanonicalAuditLog(f.tx, entry)
      expect(first.previousHash).toBeNull()
      expect(second.previousHash).toBe(first.contentHash)
      expect(tenantSecond.previousHash).toBe(tenant.contentHash)
    })
  }
  it.each([{}, { rows: null }, { rows: [null] }])('refuses an unreadable head before INSERT (%j)', async head => {
    vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
    const f = fixture('rows', head)
    await expect(appendCanonicalAuditLog(f.tx, entry)).rejects.toThrow('UE_DATABASE_RESULT_ROWS_REQUIRED')
    expect(f.inserted).toEqual([])
  })
  it.each([[], [{ content_hash: null }, { content_hash: null }], [{}], [{ content_hash: undefined }],
    [{ content_hash: '' }], [{ content_hash: 'not-a-hash' }], [{ content_hash: 0 }]].map(head => [head]))(
    'refuses invalid canonical head cardinality or hash before INSERT (%j)', async head => {
      vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2', '1')
      const f = fixture('rows', { rows: head })
      await expect(appendCanonicalAuditLog(f.tx, entry)).rejects.toThrow('UE_AUDIT_CHAIN_HEAD_INVALID')
      expect(f.inserted).toEqual([])
    },
  )
})
