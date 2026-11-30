/** Recover a retryable receipt using its original payload and pinned source/mapping/key; never trust a caller's replacement identity. */
import { sql } from 'drizzle-orm'
import { withApi, z, zUUID, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import {
  rowsOf,
  canonicalJson,
  sha256,
  DurableInboundCaseExecutor,
  type InTenantTx,
} from '@/lib/integrations/inbound'

export const POST = withApi(
  {
    auth: { minRole: 'admin' },
    body: z.object({ source_record: z.record(z.string(), z.unknown()) }).strict(),
  },
  async ({ organizationId, params, body }) => {
    if (!organizationId) throw ApiError.badRequest('Organization context required')
    const receiptId = String(params.receiptId ?? '')
    if (!zUUID.safeParse(receiptId).success) throw ApiError.badRequest('receiptId must be a UUID')
    const inTenantTx: InTenantTx = (org, work) => {
      if (org !== organizationId)
        throw ApiError.forbidden("Receipts retry only in the caller's organization")
      return withRLSContext({ organizationId: org }, work)
    }
    const [receipt] = await inTenantTx(organizationId, async (tx) =>
      rowsOf<{
        source_key: string
        idempotency_key: string
        payload_digest: string
        source_schema_version: string
        status: string
        retryable: boolean
        lease_expired: boolean
      }>(
        await tx.execute(sql`
    SELECT s.source_key, r.idempotency_key, r.payload_digest, m.source_schema_version, r.status, r.retryable,
      (r.lease_expires_at < now()) AS lease_expired FROM ue_integration_inbound_receipts r
    JOIN ue_integration_sources s ON s.organization_id=r.organization_id AND s.id=r.source_id
    JOIN ue_integration_mapping_versions m ON m.organization_id=r.organization_id AND m.source_id=r.source_id AND m.version=r.mapping_version
    WHERE r.organization_id=${organizationId}::uuid AND r.id=${receiptId}::uuid`),
      ),
    )
    if (!receipt) throw ApiError.notFound('Inbound receipt')
    if (!(
      (receipt.status === 'failed' && receipt.retryable) ||
      (receipt.status === 'claimed' && receipt.lease_expired)
    ))
      throw ApiError.conflict('Receipt is not retryable')
    if (sha256(canonicalJson(body.source_record)) !== receipt.payload_digest)
      throw ApiError.conflict('SOURCE_RECORD_MISMATCH')
    const outcome = await new DurableInboundCaseExecutor({ inTenantTx }).execute({
      organizationId,
      sourceKey: receipt.source_key,
      idempotencyKey: receipt.idempotency_key,
      sourceSchemaVersion: receipt.source_schema_version,
      payload: body.source_record,
    })
    if (outcome.kind !== 'receipt') throw ApiError.conflict(outcome.code)
    return outcome
  },
)
