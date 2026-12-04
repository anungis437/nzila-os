/**
 * Operator-triggered outbound publication uses deployment-approved, tenant/source-bound destinations only.
 * There is one receiver per source: the existing outbox has one acknowledgement, not a per-subscriber ledger.
 * No URL, credential or tenant is taken from the publication request. TLS connects to the validated DNS address
 * while authenticating the original hostname; redirects are refused. Receivers must durably deduplicate event.id.
 */
import { createHmac } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { request } from 'node:https'
import { z } from 'zod'
import { assertPublicHttpUrl } from '@/lib/security/outbound-url'
import { validateManagedCredentialRef } from '@/lib/integrations/credential-store'
import type { InboundEvent } from './inbound-outbox'

const targetSchema = z.object({
  organizationId: z.string().uuid(), sourceKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/),
  url: z.string().url().max(2048), secretRef: z.string().max(300), keyId: z.string().regex(/^[A-Za-z0-9._-]{8,100}$/),
}).strict()

export class OutboxTargetUnavailable extends Error {
  constructor() { super('No valid managed publication destination is available for this source') }
}

export interface ManagedOutboxTarget {
  readonly organizationId: string
  readonly sourceKey: string
  readonly keyId: string
  readonly url: URL
  readonly secret: string
}

/** Missing, ambiguous or malformed deployment configuration fails closed without disclosing values. */
export function resolveManagedOutboxTarget(organizationId: string, sourceKey: string): ManagedOutboxTarget {
  try {
    const entries = z.array(targetSchema).max(1000).parse(JSON.parse(process.env.UE_INBOUND_OUTBOX_TARGETS ?? '[]'))
    const matches = entries.filter((entry) => entry.organizationId === organizationId && entry.sourceKey === sourceKey)
    if (matches.length !== 1) throw new OutboxTargetUnavailable()
    const target = matches[0]!
    const url = assertPublicHttpUrl(target.url)
    if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.hash) throw new OutboxTargetUnavailable()
    const secret = process.env[validateManagedCredentialRef(target.secretRef)]
    if (!secret || Buffer.byteLength(secret) < 32) throw new OutboxTargetUnavailable()
    return Object.freeze({ organizationId, sourceKey, keyId: target.keyId, url, secret })
  } catch { throw new OutboxTargetUnavailable() }
}

export async function publishManagedOutboxEvent(target: ManagedOutboxTarget, event: InboundEvent): Promise<void> {
  if (event.organizationId !== target.organizationId) throw new Error('UE_INTEGRATION_PUBLICATION_TENANT_MISMATCH')
  const url = assertPublicHttpUrl(target.url.href)
  if (url.protocol !== 'https:' || (url.port && url.port !== '443') || url.hash) throw new OutboxTargetUnavailable()
  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const literalFamily = isIP(hostname)
  const addresses = literalFamily ? [{ address: hostname, family: literalFamily }] : await lookup(hostname, { all: true })
  if (!addresses.length) throw new OutboxTargetUnavailable()
  for (const { address, family } of addresses) assertPublicHttpUrl(family === 6 ? `https://[${address}]/` : `https://${address}/`)
  const body = JSON.stringify(event)
  const timestamp = Math.floor(Date.now() / 1000).toString()
  const signature = createHmac('sha256', target.secret).update(`${timestamp}.${body}`).digest('hex')
  await new Promise<void>((resolve, reject) => {
    const req = request({
      protocol: 'https:', hostname: addresses[0]!.address, family: addresses[0]!.family,
      port: 443, servername: hostname, path: `${url.pathname}${url.search}`, method: 'POST', agent: false,
      minVersion: 'TLSv1.2', rejectUnauthorized: true, signal: AbortSignal.timeout(10_000),
      headers: {
        host: url.host, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body),
        'idempotency-key': event.id, 'x-nzila-event-id': event.id, 'x-nzila-key-id': target.keyId,
        'x-nzila-timestamp': timestamp, 'x-nzila-signature': `sha256=${signature}`,
      },
    }, (response) => {
      // Do not retain receiver response bodies or follow Location headers. Only a 2xx response acknowledges delivery.
      response.resume()
      if (response.statusCode && response.statusCode >= 200 && response.statusCode < 300) resolve()
      else reject(new Error('UE_INTEGRATION_PUBLICATION_NOT_ACKNOWLEDGED'))
    })
    req.on('error', () => reject(new Error('UE_INTEGRATION_PUBLICATION_TRANSPORT_FAILED')))
    req.end(body)
  })
}
