/** Bounded privacy incident intake and accountable internal review. No legal timer, external dispatch or compliance certification. */
import { z } from 'zod'
import { withApi } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { incidentInput } from '@/lib/operations/control-contract'
import {
  createOperationalIncident,
  listOperationalIncidents,
} from '@/lib/operations/incident-control'
import {
  operationalApiError,
  assertOperationalRequestOrganization,
} from '@/lib/operations/control-api'
export const dynamic = 'force-dynamic'
const intake = incidentInput
  .omit({ kind: true })
  .extend({ kind: z.literal('privacy').optional() })
  .strict()
export const GET = withApi(
  {
    auth: { required: true, minRole: 'president' },
    openapi: {
      tags: ['Privacy'],
      summary: 'Internal privacy incidents and unresolved manual review state',
    },
  },
  async ({ request, userId, organizationId }) => {
    assertOperationalRequestOrganization(request, organizationId)
    return withRLSContext({ organizationId }, (tx) =>
      listOperationalIncidents(tx, { userId: userId!, organizationId: organizationId! }, 'privacy'),
    ).catch(operationalApiError)
  },
)
export const POST = withApi(
  {
    auth: { required: true, minRole: 'president' },
    body: intake,
    successStatus: 201,
    openapi: {
      tags: ['Privacy'],
      summary: 'Record a privacy incident for accountable manual review',
    },
  },
  async ({ request, userId, organizationId, body }) => {
    assertOperationalRequestOrganization(request, organizationId)
    return withRLSContext({ organizationId }, (tx) =>
      createOperationalIncident(
        tx,
        { userId: userId!, organizationId: organizationId! },
        { ...body, kind: 'privacy' },
      ),
    ).catch(operationalApiError)
  },
)
