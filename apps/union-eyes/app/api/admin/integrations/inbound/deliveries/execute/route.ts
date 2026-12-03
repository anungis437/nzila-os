/**
 * POST /api/admin/integrations/inbound/deliveries/execute — execute the organization's verified-delivery inbox.
 *
 * Each pending signed delivery runs through the durable executor in the operator's own tenant session (claim, case,
 * identity link, mandatory audit, receipt and outbox event in one transaction). A delivery is marked executed, with its
 * own audit, only once its receipt has settled. Returns each delivery's persisted outcome.
 */
import { withApi, z, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { executePendingDeliveries, type InTenantTx } from '@/lib/integrations/inbound'

const bodySchema = z.object({ limit: z.number().int().min(1).max(200).optional(), source_key: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,99}$/).optional() }).strict()

export const POST = withApi(
  {
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: { tags: ['Admin', 'Integrations'], summary: 'Execute pending inbound deliveries', description: 'Runs verified deliveries through the durable executor.' },
  },
  async ({ body, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required')
    const inTenantTx: InTenantTx = (org, work) => {
      if (org !== organizationId) throw ApiError.forbidden('Deliveries execute only in the caller\'s organization')
      return withRLSContext({ organizationId: org }, work)
    }
    return executePendingDeliveries(inTenantTx, { organizationId, operatorId: userId, limit: body.limit, ...(body.source_key ? { sourceKey: body.source_key } : {}) })
  },
)
