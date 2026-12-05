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
  recordOnCallDispatch,
} from '@/lib/operations/incident-control'
import { dispatchOnCallAlert } from '@/lib/operations/on-call-alert'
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
    // The incident commits before anyone is paged; the delivery outcome is then recorded in its own transaction.
    rlsOrgContext: false,
    openapi: { tags: ['Operations'], summary: 'Record an incident with accountable ownership and page the on-call channel' },
  },
  async ({ request, userId, organizationId, body }) => {
    assertOperationalRequestOrganization(request, organizationId)
    const actor = { userId: userId!, organizationId: organizationId! }
    try {
      const created = await withRLSContext({ organizationId }, (tx) => createOperationalIncident(tx, actor, body))
      if (created.duplicate) return created
      const incident = created.incident as { id: string; kind: string; severity: string; created_at: Date | string }
      const dispatch = await dispatchOnCallAlert({ id: incident.id, organizationId: actor.organizationId, kind: incident.kind,
        severity: incident.severity, createdAt: new Date(incident.created_at).toISOString() })
      const onCall = await withRLSContext({ organizationId }, (tx) => recordOnCallDispatch(tx, actor, incident.id, dispatch))
      return { ...created, onCall }
    } catch (error) {
      return operationalApiError(error)
    }
  },
)
