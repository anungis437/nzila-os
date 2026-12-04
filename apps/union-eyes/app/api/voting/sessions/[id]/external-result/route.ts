/**
 * POST /api/voting/sessions/[id]/external-result — record the certified result of a vote run on paper or by an external
 * provider (lib/voting/external-vote-record.ts): provider, reference, certifier and counts only; no ballot data, no provider
 * API, no live voting. Once, for a draft session conducted externally with no ballots of its own.
 */
import { withApi } from '@/lib/api/framework'
import { withRLSContext } from '@/lib/db/with-rls-context'
import { externalVoteRecordInput, recordExternalVoteIn } from '@/lib/voting/external-vote-record'

export const dynamic = 'force-dynamic'

export const POST = withApi(
  {
    auth: { required: true, minRole: 'officer' },
    body: externalVoteRecordInput,
    openapi: { tags: ['Governance'], summary: 'Record an externally certified vote result', description: 'Officer-level. Provider-neutral.' },
    successStatus: 201,
  },
  async ({ params, body, organizationId, userId }) =>
    withRLSContext({ organizationId: organizationId! }, (tx) =>
      recordExternalVoteIn(tx, { organizationId: organizationId!, userId: userId! }, params.id, body)),
)
