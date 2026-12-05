/**
 * On-call delivery of operational incidents (UEQ-OPS-05): a provider-neutral, signed HTTPS webhook to the organization's
 * configured on-call endpoint (a paging service, chat channel or relay). Dispatched only after the incident is committed;
 * the outcome is then recorded in its own audited transaction, so a lost or refused delivery is visible, never assumed.
 *
 * The payload carries identifiers, kind and severity only: an incident summary may contain personal information and stays
 * in the register. Configuration: UE_ON_CALL_WEBHOOK_URL (https; loopback http only outside a deployed runtime) and
 * UE_ON_CALL_WEBHOOK_SECRET (at least 32 characters). Unconfigured means not attempted, reported as such.
 */
import { createHmac } from 'node:crypto'
import { isDeployedRuntime } from '@/lib/runtime/production-guard'

export const ON_CALL_SEVERITIES = ['high', 'critical'] as const
const TIMEOUT_MS = 5000

export interface OnCallIncident {
  id: string
  organizationId: string
  kind: string
  severity: string
  createdAt: string
}

export interface OnCallDispatch {
  attempted: boolean
  delivered: boolean
  status: number | null
  reason: 'delivered' | 'below_on_call_threshold' | 'not_configured' | 'refused_by_endpoint' | 'unreachable'
  at: string
}

export function onCallEndpoint(env: Record<string, string | undefined> = process.env): { url: URL; secret: string } | null {
  const raw = env.UE_ON_CALL_WEBHOOK_URL
  const secret = env.UE_ON_CALL_WEBHOOK_SECRET
  if (!raw || !secret || secret.length < 32) return null
  let url: URL
  try { url = new URL(raw) } catch { return null }
  const loopback = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if (url.protocol !== 'https:' && !(loopback && !isDeployedRuntime())) return null
  if (url.username || url.password) return null
  return { url, secret }
}

export function signOnCallBody(secret: string, timestamp: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`
}

export async function dispatchOnCallAlert(
  incident: OnCallIncident,
  options: { env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; now?: () => Date } = {},
): Promise<OnCallDispatch> {
  const at = (options.now ?? (() => new Date()))().toISOString()
  if (!(ON_CALL_SEVERITIES as readonly string[]).includes(incident.severity))
    return { attempted: false, delivered: false, status: null, reason: 'below_on_call_threshold', at }
  const endpoint = onCallEndpoint(options.env)
  if (!endpoint) return { attempted: false, delivered: false, status: null, reason: 'not_configured', at }
  const body = JSON.stringify({ schema: 'ue.on-call-alert.v1', incidentId: incident.id, organizationId: incident.organizationId,
    kind: incident.kind, severity: incident.severity, createdAt: incident.createdAt })
  try {
    const response = await (options.fetchImpl ?? fetch)(endpoint.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ue-timestamp': at, 'x-ue-signature': signOnCallBody(endpoint.secret, at, body) },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const delivered = response.status >= 200 && response.status < 300
    return { attempted: true, delivered, status: response.status, reason: delivered ? 'delivered' : 'refused_by_endpoint', at }
  } catch {
    return { attempted: true, delivered: false, status: null, reason: 'unreachable', at }
  }
}
