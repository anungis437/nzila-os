import { withApi } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { alertTestInput, alertTestQuery } from '@/lib/operations/control-contract'
import {
  operationalApiError,
  assertOperationalRequestOrganization,
} from '@/lib/operations/control-api'
import {
  runControlledInAppAlertTest,
  readControlledInAppAlertTest,
} from '@/services/observability/realtime-alerting-service'
export const dynamic = 'force-dynamic'
export const POST = withApi(
  {
    auth: { required: true, minRole: 'president' },
    body: alertTestInput,
    openapi: {
      tags: ['Operations'],
      summary: 'Inject a controlled signal through the in-app alert path',
    },
  },
  async ({ request, userId, organizationId, body }) => {
    assertOperationalRequestOrganization(request, organizationId)
    return withRLSContext({ organizationId }, (tx) =>
      runControlledInAppAlertTest(
        tx,
        { userId: userId!, organizationId: organizationId! },
        body.clientRequestId,
      ),
    ).catch(operationalApiError)
  },
)
export const GET = withApi(
  {
    auth: { required: true, minRole: 'president' },
    query: alertTestQuery,
    openapi: { tags: ['Operations'], summary: 'Read the caller’s controlled in-app alert receipt' },
  },
  async ({ request, userId, organizationId, query }) => {
    assertOperationalRequestOrganization(request, organizationId)
    return withRLSContext({ organizationId }, (tx) =>
      readControlledInAppAlertTest(
        tx,
        { userId: userId!, organizationId: organizationId! },
        query.executionId,
      ),
    ).catch(operationalApiError)
  },
)
