/**
 * POST /api/voting/sessions/[id]/eligibility — take the draft session's eligibility snapshot from the membership facts at a
 * cut-off instant, by bargaining unit, under the rights policy adopted at that instant (lib/voting/eligibility-snapshot.ts).
 * Members whose determination needs review are listed as escalations and recorded undecided. Once per session; locked
 * when the session opens. The snapshot and its audit record commit together.
 */
import { withApi } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { deriveEligibilitySnapshotIn, eligibilitySnapshotInput } from '@/lib/voting/eligibility-snapshot'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  {
    auth: { required: true, minRole: 'officer' },
    body: eligibilitySnapshotInput,
    openapi: { tags: ['Governance'], summary: 'Derive a voting session eligibility snapshot', description: 'Officer-level. Draft sessions only.' },
    successStatus: 201,
  },
  async ({ params, body, organizationId, userId }) =>
    withRLSContext({ organizationId: organizationId! }, (tx) =>
      deriveEligibilitySnapshotIn(tx, { organizationId: organizationId!, userId: userId! }, params.id, body)),
)
