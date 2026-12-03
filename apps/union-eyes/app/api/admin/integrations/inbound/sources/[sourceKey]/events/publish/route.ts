/** Publish or retry committed events for one active source to its deployment-approved receiver. */
import { sql } from 'drizzle-orm'
import { withApi, z, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { rowsOf, publishCommittedInboundEvents, type InTenantTx } from '@/lib/integrations/inbound'
import { resolveManagedOutboxTarget, publishManagedOutboxEvent } from '@/lib/integrations/inbound/outbox-transport'

const bodySchema = z.object({ limit: z.number().int().min(1).max(20).optional() }).strict()

export const POST = withApi(
  {
    auth: { minRole: 'admin' }, body: bodySchema,
    openapi: { tags: ['Admin', 'Integrations'], summary: 'Publish committed inbound events', description: 'Publishes or retries one source to its approved managed receiver; delivery is at least once.' },
  },
  async ({ body, params, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    const sourceKey = String(params.sourceKey ?? '')
    const inTenantTx: InTenantTx = (org, work) => {
      if (org !== organizationId) throw ApiError.forbidden('Events publish only in the caller\'s organization')
      return withRLSContext({ organizationId: org }, work)
    }
    const [source] = await inTenantTx(organizationId, async (tx) => rowsOf<{ id: string; status: string }>(await tx.execute(sql`
      SELECT id::text, status FROM ue_integration_sources
      WHERE organization_id = ${organizationId}::uuid AND source_key = ${sourceKey}`)))
    if (!source) throw ApiError.notFound('Inbound source')
    if (source.status !== 'active') throw ApiError.conflict('The inbound source is revoked')
    let target
    try { target = resolveManagedOutboxTarget(organizationId, sourceKey) }
    catch { throw ApiError.capabilityUnavailable('An approved managed publication destination is required') }
    return publishCommittedInboundEvents(inTenantTx, organizationId, (event) => publishManagedOutboxEvent(target, event), body.limit ?? 20,
      { id: source.id, actorId: userId, targetKeyId: target.keyId })
  },
)
