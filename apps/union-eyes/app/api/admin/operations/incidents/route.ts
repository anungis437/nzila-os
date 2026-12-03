import { withApi } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { incidentInput } from '@/lib/operations/control-contract'
import {
  operationalApiError,
  assertOperationalRequestOrganization,
} from '@/lib/operations/control-api'
import {
  createOperationalIncident,
  listOperationalIncidents,
} from '@/lib/operations/incident-control'
export const dynamic = 'force-dynamic'
export const GET = withApi(
  {
    auth: { required: true, minRole: 'president' },
    openapi: { tags: ['Operations'], summary: 'Operational and privacy incident register' },
  },
  async ({ request, userId, organizationId }) => {
    assertOperationalRequestOrganization(request, organizationId)
    return withRLSContext({ organizationId }, (tx) =>
      listOperationalIncidents(tx, { userId: userId!, organizationId: organizationId! }),
    ).catch(operationalApiError)
  },
)
export const POST = withApi(
  {
    auth: { required: true, minRole: 'president' },
    body: incidentInput,
    successStatus: 201,
    openapi: { tags: ['Operations'], summary: 'Record an incident with accountable ownership' },
  },
  async ({ request, userId, organizationId, body }) => {
    assertOperationalRequestOrganization(request, organizationId)
    return withRLSContext({ organizationId }, (tx) =>
      createOperationalIncident(tx, { userId: userId!, organizationId: organizationId! }, body),
    ).catch(operationalApiError)
  },
)
