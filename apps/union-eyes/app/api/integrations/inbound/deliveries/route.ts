/**
 * POST /api/integrations/inbound/deliveries — signed machine delivery of an inbound case.
 *
 * No session: the request is authenticated by verifyInboundSignatureAndRecord over `<timestamp>.<raw body>` with the credential named by
 * x-ue-key-id (lib/integrations/inbound/signed-delivery.ts). The credential binds the delivery to one organization and
 * source. An unsigned, expired, wrongly signed, revoked-credential, wrong-source, revoked-source or unadopted-mapping
 * request is refused before anything is written. An accepted delivery is recorded in the organization's inbox (202, or
 * 200 for the same delivery again) for an authorized operator to execute; no case is created on this request.
 */
import { NextRequest, NextResponse } from 'next/server'
import { withSystemContext } from '@/lib/db/with-rls-context'
import { verifyInboundSignatureAndRecord, MAX_DELIVERY_BYTES } from '@/lib/integrations/inbound/signed-delivery'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_DELIVERY_BYTES) {
    return NextResponse.json({ accepted: false, code: 'PAYLOAD_TOO_LARGE' }, { status: 413 })
  }
  const rawBody = await request.text()
  const result = await verifyInboundSignatureAndRecord({ headers: request.headers, rawBody }, { inSystemTx: (work) => withSystemContext(work) })
  return NextResponse.json(
    result.accepted ? { accepted: true, deliveryId: result.deliveryId, duplicate: result.duplicate } : { accepted: false, code: result.code },
    { status: result.status },
  )
}
