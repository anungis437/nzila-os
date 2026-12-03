import { expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { publishCommittedInboundEvents } from '../inbound-outbox'
import type { InTenantTx } from '../durable-inbound-executor'
import { persistAtomicAudit } from '@/lib/audit/atomic-audit'

vi.mock('@/lib/audit/atomic-audit', () => ({ persistAtomicAudit: vi.fn() }))
const dialect = new PgDialect()
const ORG = '11111111-1111-4111-8111-111111111111'

/** Database transactions roll back independently of the external receiver's durable effects. */
function outbox(fault: 'ack-write' | 'ack-noop' | 'commit' | 'lock' | null) {
  let published = false
  const event = { id: 'event-1', event_type: 'integration.inbound.case_completed', payload: { receiptId: 'receipt-1', caseId: 'case-1', sourceId: 'source-1', effect: 'created' } }
  const inTenantTx: InTenantTx = async (_org, work) => {
    let next = published
    const result = await work({ execute: async (query: unknown) => {
      const text = dialect.sqlToQuery(query as never).sql
      if (text.includes('FOR UPDATE')) {
        if (fault === 'lock') { fault = null; throw new Error('database unavailable before publication') }
        return published ? [] : [{ id: event.id }]
      }
      if (text.includes('UPDATE ue_integration_outbox')) {
        if (fault === 'ack-write') { fault = null; throw new Error('ack persistence unavailable') }
        if (fault === 'ack-noop') { fault = null; return [] }
        next = true
        return [{ id: event.id }]
      }
      return published ? [] : [event]
    } } as never)
    if (next && fault === 'commit') { fault = null; throw new Error('connection lost before commit') }
    published = next
    return result
  }
  return { inTenantTx, acknowledged: () => published }
}

it.each(['ack-write', 'ack-noop', 'commit'] as const)('retries the same event after external acceptance and %s failure without re-running a receiver effect', async (fault) => {
  const store = outbox(fault)
  // A cooperating external receiver durably deduplicates on event.id. Without that contract the effect can repeat.
  const accepted = new Set<string>()
  const attempts: string[] = []
  let effects = 0
  const receive = async (event: { id: string }) => {
    attempts.push(event.id)
    if (!accepted.has(event.id)) { accepted.add(event.id); effects++ }
  }
  expect(await publishCommittedInboundEvents(store.inTenantTx, ORG, receive)).toEqual({ published: 0, failed: 1, uncertain: 1 })
  expect(store.acknowledged()).toBe(false)
  expect(effects).toBe(1)
  expect(await publishCommittedInboundEvents(store.inTenantTx, ORG, receive)).toEqual({ published: 1, failed: 0, uncertain: 0 })
  expect(store.acknowledged()).toBe(true)
  expect(attempts).toEqual(['event-1', 'event-1'])
  expect(effects).toBe(1)
})

it('reports a pre-publication database failure separately from an uncertain delivery', async () => {
  const store = outbox('lock')
  const receive = vi.fn()
  expect(await publishCommittedInboundEvents(store.inTenantTx, ORG, receive)).toEqual({ published: 0, failed: 1, uncertain: 0 })
  expect(receive).not.toHaveBeenCalled()
  expect(store.acknowledged()).toBe(false)
})

it('demonstrates duplicate external effects when the receiver does not deduplicate', async () => {
  const store = outbox('ack-write')
  let effects = 0
  const receive = async () => { effects++ }
  await publishCommittedInboundEvents(store.inTenantTx, ORG, receive)
  await publishCommittedInboundEvents(store.inTenantTx, ORG, receive)
  expect(effects).toBe(2)
})

it('filters the operator drain to its source and holds source authorization through acknowledgement and audit', async () => {
  const queries: string[] = []
  const event = { id: 'event-1', event_type: 'integration.inbound.case_completed', payload: { receiptId: 'receipt-1', caseId: 'case-1', sourceId: 'source-1', effect: 'created' } }
  const source = { id: 'source-1', actorId: 'operator-1', targetKeyId: 'target-key-v1' }
  const inTenantTx: InTenantTx = async (_org, work) => work({ execute: async (query: unknown) => {
    const compiled = dialect.sqlToQuery(query as never)
    queries.push(compiled.sql)
    if (compiled.sql.includes('FOR SHARE')) return [{ id: source.id }]
    if (compiled.sql.includes('FOR UPDATE') || compiled.sql.includes('UPDATE ue_integration_outbox')) return [{ id: event.id }]
    expect(compiled.params).toContain(source.id)
    return [event]
  } } as never)
  const receive = vi.fn()
  expect(await publishCommittedInboundEvents(inTenantTx, ORG, receive, 20, source)).toEqual({ published: 1, failed: 0, uncertain: 0 })
  expect(queries.findIndex((query) => query.includes('FOR SHARE'))).toBeLessThan(queries.findIndex((query) => query.includes('FOR UPDATE')))
  expect(persistAtomicAudit).toHaveBeenLastCalledWith(expect.anything(), {
    organizationId: ORG, action: 'integration.event.published', resourceType: 'integration_outbox', resourceId: event.id,
    userId: source.actorId, details: { sourceId: source.id, receiptId: event.payload.receiptId, targetKeyId: source.targetKeyId },
  })
})

it('refuses a source revoked after the initial operator lookup before calling any receiver', async () => {
  const store = outbox(null)
  const inTenantTx: InTenantTx = async (org, work) => store.inTenantTx(org, (tx) => work({ ...tx, execute: async (query: unknown) => {
    if (dialect.sqlToQuery(query as never).sql.includes('FOR SHARE')) return []
    return tx.execute(query as never)
  } } as never))
  const receive = vi.fn()
  expect(await publishCommittedInboundEvents(inTenantTx, ORG, receive, 20, { id: 'source-1', actorId: 'operator-1', targetKeyId: 'target-key-v1' }))
    .toEqual({ published: 0, failed: 1, uncertain: 0 })
  expect(receive).not.toHaveBeenCalled()
  expect(store.acknowledged()).toBe(false)
})

it('rolls acknowledgement back when the operator publication audit fails and reports the external outcome uncertain', async () => {
  const store = outbox(null)
  const inTenantTx: InTenantTx = async (org, work) => store.inTenantTx(org, (tx) => work({ ...tx, execute: async (query: unknown) => {
    if (dialect.sqlToQuery(query as never).sql.includes('FOR SHARE')) return [{ id: 'source-1' }]
    return tx.execute(query as never)
  } } as never))
  vi.mocked(persistAtomicAudit).mockRejectedValueOnce(new Error('audit unavailable'))
  const receive = vi.fn()
  const source = { id: 'source-1', actorId: 'operator-1', targetKeyId: 'target-key-v1' }
  expect(await publishCommittedInboundEvents(inTenantTx, ORG, receive, 20, source)).toEqual({ published: 0, failed: 1, uncertain: 1 })
  expect(store.acknowledged()).toBe(false)
  expect(await publishCommittedInboundEvents(inTenantTx, ORG, receive, 20, source)).toEqual({ published: 1, failed: 0, uncertain: 0 })
  expect(receive).toHaveBeenCalledTimes(2)
  expect(receive.mock.calls[0]).toEqual(receive.mock.calls[1])
})
