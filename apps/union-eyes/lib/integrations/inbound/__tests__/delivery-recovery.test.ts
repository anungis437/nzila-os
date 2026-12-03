import { afterEach, describe, expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { DurableInboundCaseExecutor, type InboundOutcome, type InTenantTx } from '../durable-inbound-executor'
import { executePendingDeliveries } from '../signed-delivery'

vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: vi.fn().mockResolvedValue(undefined) }))
vi.mock('@/lib/integrations/credential-store', () => ({ validateManagedCredentialRef: vi.fn() }))

const dialect = new PgDialect()
const ORG = '11111111-1111-4111-8111-111111111111'
const receipt = (extra: object = {}): InboundOutcome => ({
  kind: 'receipt', receiptId: 'receipt-1', mappingVersion: 1, status: 'failed', replayed: false, caseId: null, effect: null,
  reasonCode: 'AUDIT_WRITE_FAILED', retryable: true, persisted: true, ...extra,
})

function inbox() {
  let pending = true
  let marks = 0
  const inTenantTx: InTenantTx = async (_org, work) => work({ execute: async (query: unknown) => {
    const text = dialect.sqlToQuery(query as never).sql
    if (text.includes('FROM ue_integration_inbound_deliveries d')) return pending
      ? [{ id: 'delivery-1', source_key: 'legacy', idempotency_key: 'event-1', source_schema_version: 'v1', payload: { id: 'case-1' } }] : []
    if (text.includes('UPDATE ue_integration_inbound_deliveries')) { marks++; pending = false; return [{ id: 'delivery-1' }] }
    throw new Error('Unexpected query')
  } } as never)
  return { inTenantTx, marks: () => marks }
}

afterEach(() => vi.restoreAllMocks())

describe('operator inbox recovery', () => {
  it('keeps retryable failures pending so a later drain can recover their durable receipt', async () => {
    const execute = vi.spyOn(DurableInboundCaseExecutor.prototype, 'execute')
      .mockResolvedValueOnce(receipt())
      .mockResolvedValueOnce(receipt({ status: 'completed', retryable: false, reasonCode: null, caseId: 'case-1', effect: 'created' }))
    const store = inbox()
    const drain = () => executePendingDeliveries(store.inTenantTx, { organizationId: ORG, operatorId: 'operator-1' })
    expect(await drain()).toMatchObject({ executed: 0, pending: 1 })
    expect(store.marks()).toBe(0)
    expect(await drain()).toMatchObject({ executed: 1, pending: 0 })
    expect(store.marks()).toBe(1)
    expect(execute).toHaveBeenCalledTimes(2)
    expect(execute.mock.calls[0]).toEqual(execute.mock.calls[1])
  })

  it.each([
    receipt({ retryable: false }), receipt({ status: 'rejected', retryable: false }),
    receipt({ status: 'quarantined', retryable: false }),
  ])('records terminal status $status after retryability is exhausted', async (outcome) => {
    vi.spyOn(DurableInboundCaseExecutor.prototype, 'execute').mockResolvedValue(outcome)
    const store = inbox()
    expect(await executePendingDeliveries(store.inTenantTx, { organizationId: ORG, operatorId: 'operator-1' }))
      .toMatchObject({ executed: 1, pending: 0 })
    expect(store.marks()).toBe(1)
  })
})
