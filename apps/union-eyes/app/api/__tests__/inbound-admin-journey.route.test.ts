import { beforeEach, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
const m = vi.hoisted(() => ({
  withApi: vi.fn(),
  context: vi.fn(),
  query: vi.fn(),
  execute: vi.fn(),
  digest: vi.fn(),
  options: [] as Array<{
    inTenantTx: (org: string, work: (tx: unknown) => Promise<unknown>) => Promise<unknown>
  }>,
}))
class TestError extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message)
  }
}
vi.mock('@/lib/api/framework', async () => {
  const { z } = await import('zod')
  return {
    withApi: m.withApi,
    z,
    zUUID: z.string().uuid(),
    ApiError: Object.fromEntries(
      ['badRequest', 'forbidden', 'notFound', 'conflict'].map((kind) => [
        kind,
        (message: string) => new TestError(kind, message),
      ]),
    ),
  }
})
vi.mock('@/db/db', () => ({ db: { execute: m.query } }))
vi.mock('@/lib/db/with-rls-context', () => ({ withRLSContext: m.context }))
vi.mock('@/lib/integrations/inbound', () => ({
  rowsOf: (rows: unknown) => rows,
  canonicalJson: JSON.stringify,
  sha256: m.digest,
  DurableInboundCaseExecutor: class {
    constructor(options: {
      inTenantTx: (org: string, work: (tx: unknown) => Promise<unknown>) => Promise<unknown>
    }) {
      m.options.push(options)
    }
    execute = m.execute
  },
}))
const ORG = '11111111-1111-4111-8111-111111111111',
  RECEIPT = '22222222-2222-4222-8222-222222222222'
const record = { id: 'source-record' }
const context = {
  organizationId: ORG,
  userId: 'session-operator',
  params: { receiptId: RECEIPT },
  body: { source_record: record },
}
beforeEach(() => {
  vi.clearAllMocks()
  m.options.length = 0
  m.withApi.mockImplementation((config, handler) => Object.assign(handler, { config }))
  m.context.mockImplementation(async (_context, work) => work({ execute: m.query }))
  m.query.mockResolvedValue([
    {
      source_key: 'stored-source',
      idempotency_key: 'stored-key',
      payload_digest: 'stored-digest',
      source_schema_version: 'stored-format',
      status: 'failed',
      retryable: true,
    },
  ])
  m.digest.mockReturnValue('stored-digest')
  m.execute.mockResolvedValue({
    kind: 'receipt',
    persisted: true,
    receiptId: RECEIPT,
    mappingVersion: 4,
    status: 'completed',
    replayed: false,
  })
})
it('retries a receipt using only stored source/key/schema in the verified tenant and returns its actual pinned receipt', async () => {
  const { POST } = await import('../admin/integrations/inbound/receipts/[receiptId]/retry/route')
  const result = await POST(context as never)
  expect(result).toMatchObject({ receiptId: RECEIPT, mappingVersion: 4, persisted: true })
  expect(m.execute).toHaveBeenCalledWith({
    organizationId: ORG,
    sourceKey: 'stored-source',
    idempotencyKey: 'stored-key',
    sourceSchemaVersion: 'stored-format',
    payload: record,
  })
  expect(new PgDialect().sqlToQuery(m.query.mock.calls[0][0]).params).toEqual([ORG, RECEIPT])
  expect(() => m.options[0].inTenantTx('foreign', async () => null)).toThrow(
    /caller's organization/,
  )
  const config = (
    POST as unknown as {
      config: {
        auth: { minRole: string }
        body: { safeParse: (value: unknown) => { success: boolean } }
      }
    }
  ).config
  expect(config.auth.minRole).toBe('admin')
  expect(config.body.safeParse({ source_record: record, source_key: 'replacement' }).success).toBe(
    false,
  )
})
it('does not execute a foreign/invisible, exhausted or altered original receipt', async () => {
  const { POST } = await import('../admin/integrations/inbound/receipts/[receiptId]/retry/route')
  m.query.mockResolvedValueOnce([])
  await expect(POST(context as never)).rejects.toMatchObject({ kind: 'notFound' })
  m.query.mockResolvedValueOnce([{ status: 'failed', retryable: false }])
  await expect(POST(context as never)).rejects.toMatchObject({ kind: 'conflict' })
  m.digest.mockReturnValueOnce('wrong-record')
  await expect(POST(context as never)).rejects.toMatchObject({
    kind: 'conflict',
    message: 'SOURCE_RECORD_MISMATCH',
  })
  expect(m.execute).not.toHaveBeenCalled()
})
it('previews the pinned stored rule in the tenant and returns only validity/field codes, never the mapped source values', async () => {
  const { POST } =
    await import('../admin/integrations/inbound/sources/[sourceKey]/mappings/[version]/preview/route')
  const payload = {
    externalCaseId: 'private-source-id',
    title: 'Private title',
    description: 'private.member@example.test',
    type: 'contract',
    priority: 'high',
    filedDate: '2026-01-01',
  }
  const rule = {
    name: 'stored',
    sourceEntityType: 'case',
    targetEntityType: 'case',
    fields: Object.keys(payload).map((field) => ({
      sourceField: field,
      targetField: field,
      operation: 'rename',
      config: {},
      required: true,
    })),
  }
  m.query.mockResolvedValueOnce([{ version: 4, rule_digest: 'a'.repeat(64), rule }])
  const result = await POST({
    organizationId: ORG,
    params: { sourceKey: 'stored-source', version: '4' },
    body: { source_record: payload },
  } as never)
  expect(result).toEqual({ mappingVersion: 4, ruleDigest: 'a'.repeat(64), valid: true, issues: [] })
  expect(JSON.stringify(result)).not.toMatch(/private-source|Private title|example\.test/)
  expect(new PgDialect().sqlToQuery(m.query.mock.calls[0][0]).params).toEqual([
    ORG,
    'stored-source',
    4,
  ])
  expect(
    (POST as unknown as { config: { rlsOrgContext: boolean; auth: { minRole: string } } }).config,
  ).toMatchObject({ rlsOrgContext: true, auth: { minRole: 'admin' } })
})
