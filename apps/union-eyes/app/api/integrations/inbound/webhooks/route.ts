/**
 * POST /api/integrations/inbound/webhooks — signed machine delivery of an inbound case.
 *
 * No session. Like the other provider webhooks, the request is authenticated by verifyWebhookSignature: an HMAC-SHA256
 * signature over `<timestamp>.<raw body>` with the credential named by x-ue-key-id (lib/integrations/inbound/
 * signed-delivery.ts). The verified credential, not the body, decides the organization and source. Only then is the body
 * validated (DeliveryBodySchema) and recorded in that organization's inbox, after the credential, source and adopted
 * mapping are checked again in the write transaction. Unsigned, expired, wrongly signed, revoked-credential, wrong-source,
 * revoked-source and unadopted-mapping requests are refused before anything is written. An accepted delivery answers 202
 * (200 for the same delivery again); no case is created on this request: an authorized operator executes the inbox.
 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { withSystemContext } from '@/lib/db/with-rls-context'
import { readSignedDeliveryBody, RequestBodyTooLargeError } from '@/lib/integrations/inbound/signed-body'
import { MAX_DELIVERY_BYTES, recordVerifiedDelivery, verifyWebhookSignature, type SignedDeliveryDeps } from '@/lib/integrations/inbound/signed-delivery'

export const dynamic = 'force-dynamic'

const DeliveryBodySchema = z.object({
  source_key: z.string().min(1).max(100),
  idempotency_key: z.string().trim().min(1).max(255),
  source_schema_version: z.string().trim().min(1).max(50),
  payload: z.record(z.string(), z.unknown()),
}).strict()

const refused = (status: number, code: string) => NextResponse.json({ accepted: false, code }, { status })

export async function POST(request: NextRequest) {
  let rawBody: string
  try { rawBody = await readSignedDeliveryBody(request, MAX_DELIVERY_BYTES) }
  catch (error) {
    if (error instanceof RequestBodyTooLargeError) return refused(413, 'PAYLOAD_TOO_LARGE')
    return refused(400, 'INVALID_DELIVERY')
  }
  const inSystemTx: SignedDeliveryDeps['inSystemTx'] = (work) => withSystemContext(work)

  const verified = await verifyWebhookSignature({ headers: request.headers, rawBody }, { inSystemTx })
  if (!verified.ok) return refused(verified.status, verified.code)

  let json: unknown
  try { json = JSON.parse(rawBody) } catch { return refused(400, 'INVALID_DELIVERY') }
  const body = DeliveryBodySchema.safeParse(json)
  if (!body.success) return refused(400, 'INVALID_DELIVERY')

  const result = await recordVerifiedDelivery(verified.connection, body.data, { inSystemTx })
  return result.accepted
    ? NextResponse.json({ accepted: true, deliveryId: result.deliveryId, duplicate: result.duplicate }, { status: result.status })
    : refused(result.status, result.code)
}
