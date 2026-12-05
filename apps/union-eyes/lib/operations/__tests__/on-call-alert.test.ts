import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { dispatchOnCallAlert, onCallEndpoint } from '../on-call-alert'

const secret = 's'.repeat(40)
const env = { UE_ON_CALL_WEBHOOK_URL: 'https://pager.example.test/hook', UE_ON_CALL_WEBHOOK_SECRET: secret }
const incident = { id: '11111111-1111-4111-8111-111111111111', organizationId: '22222222-2222-4222-8222-222222222222', kind: 'operational', severity: 'critical', createdAt: '2026-12-05T00:00:00.000Z' }
const now = () => new Date('2026-12-05T00:00:05.000Z')

describe('on-call alert dispatch', () => {
  it('pages only high and critical incidents, and only to a configured https endpoint with a real secret', async () => {
    const fetchImpl = vi.fn()
    expect(await dispatchOnCallAlert({ ...incident, severity: 'medium' }, { env, fetchImpl, now })).toMatchObject({ attempted: false, reason: 'below_on_call_threshold' })
    expect(await dispatchOnCallAlert(incident, { env: {}, fetchImpl, now })).toMatchObject({ attempted: false, reason: 'not_configured' })
    expect(onCallEndpoint({ ...env, UE_ON_CALL_WEBHOOK_SECRET: 'short' })).toBeNull()
    expect(onCallEndpoint({ ...env, UE_ON_CALL_WEBHOOK_URL: 'http://pager.example.test/hook' })).toBeNull()
    expect(onCallEndpoint({ ...env, UE_ON_CALL_WEBHOOK_URL: 'https://user:pass@pager.example.test/hook' })).toBeNull()
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('signs identifiers, kind and severity only, and reports delivery exactly as the endpoint answered', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 202 }))
    const delivered = await dispatchOnCallAlert({ ...incident, summary: 'Member Jane Doe exposed' } as typeof incident, { env, fetchImpl: fetchImpl as unknown as typeof fetch, now })
    expect(delivered).toEqual({ attempted: true, delivered: true, status: 202, reason: 'delivered', at: '2026-12-05T00:00:05.000Z' })
    const [, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit & { headers: Record<string, string> }]
    const body = String(init.body)
    expect(JSON.parse(body)).toEqual({ schema: 'ue.on-call-alert.v1', incidentId: incident.id, organizationId: incident.organizationId, kind: 'operational', severity: 'critical', createdAt: incident.createdAt })
    expect(body).not.toContain('Jane')
    expect(init.headers['x-ue-signature']).toBe(`sha256=${createHmac('sha256', secret).update(`${init.headers['x-ue-timestamp']}.${body}`).digest('hex')}`)
    expect(init.redirect).toBe('error')
    const refused = await dispatchOnCallAlert(incident, { env, fetchImpl: (async () => new Response(null, { status: 500 })) as unknown as typeof fetch, now })
    expect(refused).toMatchObject({ attempted: true, delivered: false, status: 500, reason: 'refused_by_endpoint' })
    const lost = await dispatchOnCallAlert(incident, { env, fetchImpl: (async () => { throw new Error('ECONNRESET') }) as unknown as typeof fetch, now })
    expect(lost).toMatchObject({ attempted: true, delivered: false, status: null, reason: 'unreachable' })
  })
})
