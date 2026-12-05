import { describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { listInboundSources, readInboundSource, InvalidReceiptCursor } from '../admin-read-model'
import { findQuarantineCandidate, resolveQuarantine } from '../quarantine-resolution'
import { canonicalJson, sha256 } from '../durable-inbound-executor'
vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: vi.fn() }))
vi.mock('@/lib/authority/store/route-adapter', () => ({ decideCase: vi.fn() }))
const dialect = new PgDialect(),
  ORG = '11111111-1111-4111-8111-111111111111',
  SOURCE = '22222222-2222-4222-8222-222222222222'
const original = {
  id: 'source-case-1',
  title: 'Private synthetic title',
  description: 'private.member@example.test',
  type: 'contract',
  priority: 'high',
  filedDate: '2026-01-01',
}
const rule = {
  name: 'private.member@example.test',
  sourceEntityType: 'case',
  targetEntityType: 'case',
  fields: Object.keys(original).map((sourceField) => ({
    sourceField,
    targetField: sourceField === 'id' ? 'externalCaseId' : sourceField,
    operation: 'rename',
    config: {},
    required: true,
  })),
}

it('binds every operator read to its tenant and source, with a bounded source cursor and no fabricated page', async () => {
  const execute = vi.fn(async (query: unknown) => {
    const compiled = dialect.sqlToQuery(query as never)
    expect(compiled.params).toContain(ORG)
    expect(compiled.params).toContain(3)
    expect(compiled.sql).toContain('source_key >')
    return [
      { id: '1', sourceKey: 'b', status: 'active' },
      { id: '2', sourceKey: 'c', status: 'active' },
      { id: '3', sourceKey: 'd', status: 'active' },
    ]
  })
  expect(
    await listInboundSources({ execute } as never, { organizationId: ORG, after: 'a', limit: 2 }),
  ).toMatchObject({
    sources: [{ sourceKey: 'b' }, { sourceKey: 'c' }],
    hasMore: true,
    nextAfter: 'c',
  })
})

it('refuses a malformed receipt cursor before any database access', async () => {
  const execute = vi.fn()
  await expect(
    readInboundSource({ execute } as never, {
      organizationId: ORG,
      sourceKey: 'synthetic',
      limit: 20,
      receiptCursor: 'not-a-cursor',
    }),
  ).rejects.toBeInstanceOf(InvalidReceiptCursor)
  expect(execute).not.toHaveBeenCalled()
})

it('returns durable metadata while redacting external event references, raw payloads, free-text rules and failure values', async () => {
  let call = 0
  const responses = [
    [{ id: SOURCE, sourceKey: 'synthetic', status: 'active' }],
    [
      {
        version: 1,
        sourceSchemaVersion: 'v1',
        ruleDigest: 'a'.repeat(64),
        adoptedAt: null,
        rule: {
          ...rule,
          fields: [
            {
              sourceField: 'member.email',
              targetField: 'description',
              operation: 'constant',
              config: { value: 'private.member@example.test', token: 'synthetic-private-token' },
              required: true,
            },
          ],
        },
      },
    ],
    [
      {
        id: 'receipt',
        key: 'member-456@example.test',
        mappingVersion: 1,
        status: 'failed',
        attempts: 1,
        retryable: true,
        reasonCode: 'private.member@example.test',
        caseId: null,
        decision: null,
      },
    ],
    [],
    [],
    [
      {
        receipts: 1,
        completed: 0,
        rejected: 0,
        quarantined: 0,
        failed: 1,
        claimed: 0,
        pendingDeliveries: 0,
        pendingEvents: 0,
      },
    ],
  ]
  const execute = vi.fn(async (query: unknown) => {
    const compiled = dialect.sqlToQuery(query as never)
    expect(compiled.params).toContain(ORG)
    if (call > 0) expect(compiled.params).toContain(SOURCE)
    return responses[call++]
  })
  const result = await readInboundSource({ execute } as never, {
    organizationId: ORG,
    sourceKey: 'synthetic',
    limit: 20,
  })
  expect(result?.summary?.failed).toBe(1)
  expect(result?.mappings[0].fields[0]).toMatchObject({ configRedacted: true })
  expect(result?.receipts[0]).toMatchObject({
    eventReferenceDigest: sha256('member-456@example.test'),
    reasonCode: null,
  })
  expect(JSON.stringify(result)).not.toMatch(/private\.member|member-456|synthetic-private-token/)
})

describe('source-bound quarantine review', () => {
  const receiptId = '33333333-3333-4333-8333-333333333333'
  const targetId = '44444444-4444-4444-8444-444444444444'
  function store(storedRecord?: Record<string, unknown>, expired = false) {
    let resolved = false
    return {
      tx: {
        execute: async (query: unknown) => {
          const { sql: text, params } = dialect.sqlToQuery(query as never)
          if (text.includes('SELECT r.payload_digest'))
            return [
              { payload_digest: sha256(canonicalJson(original)), source_key: 'synthetic', rule },
            ]
          if (text.includes('FROM ue_integration_inbound_deliveries') && text.includes('SELECT payload'))
            return storedRecord ? [{ payload: storedRecord, expired }] : []
          if (text.includes('SELECT r.id::text'))
            return [
              {
                id: receiptId,
                source_id: SOURCE,
                reason_code: 'UNLINKED_ENTITY_EXISTS',
                source_key: 'synthetic',
              },
            ]
          if (text.includes('SELECT id::text FROM ue_integration_quarantine_resolutions')) return []
          if (text.includes('SELECT id::text, title FROM grievances')) {
            expect(params).toContain('source-case-1')
            return [{ id: targetId, title: 'Authorized case' }]
          }
          if (text.includes('SELECT id::text, external_case_id'))
            return [{ id: targetId, external_case_id: 'source-case-1' }]
          if (text.includes('INSERT INTO ue_integration_identity_links')) return [{ id: 'link' }]
          if (text.includes('INSERT INTO ue_integration_quarantine_resolutions')) {
            resolved = true
            return [{ id: 'resolution' }]
          }
          throw new Error('Unexpected query')
        },
      },
      resolved: () => resolved,
    }
  }
  it('rejects a replacement record or another case of the same source without a resolution or identity link', async () => {
    const data = store(),
      allow = vi.fn(async () => true)
    const base = {
      organizationId: ORG,
      receiptId,
      reviewerId: 'operator',
      decision: 'approved' as const,
      reason: 'Reviewed',
      targetCaseId: targetId,
    }
    expect(
      await resolveQuarantine(
        data.tx as never,
        { ...base, sourceRecord: { ...original, id: 'different-case' } },
        allow,
      ),
    ).toEqual({ resolved: false, code: 'SOURCE_RECORD_MISMATCH' })
    expect(
      await resolveQuarantine(
        data.tx as never,
        { ...base, targetCaseId: '55555555-5555-4555-8555-555555555555', sourceRecord: original },
        allow,
      ),
    ).toEqual({ resolved: false, code: 'TARGET_NOT_ELIGIBLE' })
    expect(data.resolved()).toBe(false)
    expect(allow).not.toHaveBeenCalled()
  })
  it('withholds candidate case details without case authority, then approves only the digest-bound matching case', async () => {
    const data = store(),
      input = { organizationId: ORG, receiptId, reviewerId: 'operator', sourceRecord: original }
    expect(await findQuarantineCandidate(data.tx as never, input, async () => false)).toEqual({
      candidate: null,
    })
    expect(
      await resolveQuarantine(
        data.tx as never,
        { ...input, decision: 'approved', reason: 'Reviewed', targetCaseId: targetId },
        async () => false,
      ),
    ).toEqual({ resolved: false, code: 'AUTHORITY_DENIED' })
    expect(data.resolved()).toBe(false)
    expect(
      await resolveQuarantine(
        data.tx as never,
        { ...input, decision: 'approved', reason: 'Reviewed', targetCaseId: targetId },
        async () => true,
      ),
    ).toMatchObject({ resolved: true, decision: 'approved' })
  })
  it('uses an immutable retained signed record when available, while refusing an absent or mismatched record', async () => {
    const input = { organizationId: ORG, receiptId, reviewerId: 'operator' }
    expect(await findQuarantineCandidate(store().tx as never, input, async () => true)).toEqual({
      candidate: null,
      code: 'SOURCE_RECORD_REQUIRED',
    })
    expect(
      await findQuarantineCandidate(
        store({ ...original, id: 'different' }).tx as never,
        input,
        async () => true,
      ),
    ).toEqual({ candidate: null, code: 'SOURCE_RECORD_MISMATCH' })
    // Past the retention period the original record is gone: reported as expired, never as a mismatch.
    expect(await findQuarantineCandidate(store({}, true).tx as never, input, async () => true)).toEqual({ candidate: null, code: 'SOURCE_RECORD_EXPIRED' })
    const result = await findQuarantineCandidate(
      store(original).tx as never,
      input,
      async () => true,
    )
    expect(result).toEqual({ candidate: { id: targetId, title: 'Authorized case' } })
    expect(JSON.stringify(result)).not.toContain('private.member')
  })
})

it('preserves PostgreSQL microseconds in receipt pagination instead of skipping adjacent timestamps', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const at = '2026-11-29T12:00:00.123456Z'
  const responses = [
    [{ id: SOURCE, sourceKey: 'synthetic', status: 'active' }],
    [],
    [
      { id, key: 'first', claimedAt: at },
      {
        id: '22222222-2222-4222-8222-222222222222',
        key: 'second',
        claimedAt: '2026-11-29T12:00:00.123400Z',
      },
    ],
    [],
    [],
    [{ receipts: 2 }],
  ]
  let call = 0
  const execute = vi.fn(async (query: unknown) => {
    if (call === 2) expect(dialect.sqlToQuery(query as never).sql).toContain('HH24:MI:SS.US')
    return responses[call++]
  })
  const result = await readInboundSource({ execute } as never, {
    organizationId: ORG,
    sourceKey: 'synthetic',
    limit: 1,
  })
  expect(JSON.parse(Buffer.from(result!.receiptNextCursor!, 'base64url').toString('utf8'))).toEqual(
    { at, id },
  )
})
