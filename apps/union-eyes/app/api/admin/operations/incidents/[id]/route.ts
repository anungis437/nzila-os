import { withApi, ApiError } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { incidentAction } from '@/lib/operations/control-contract'
import {
  operationalApiError,
  assertOperationalRequestOrganization,
} from '@/lib/operations/control-api'
import { changeOperationalIncident } from '@/lib/operations/incident-control'
import { z } from 'zod'
export const dynamic = 'force-dynamic'
export const POST = withApi(
  {
    auth: { required: true, minRole: 'president' },
    body: incidentAction,
    openapi: { tags: ['Operations'], summary: 'Assign, contain, remediate or review an incident' },
  },
  async ({ request, userId, organizationId, body, params }) => {
    assertOperationalRequestOrganization(request, organizationId)
    const id = z.guid().safeParse(params.id)
    if (!id.success) throw ApiError.badRequest('A canonical incident identifier is required')
    return withRLSContext({ organizationId }, (tx) =>
      changeOperationalIncident(
        tx,
        { userId: userId!, organizationId: organizationId! },
        id.data,
        body,
      ),
    ).catch(operationalApiError)
  },
)
