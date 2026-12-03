/**
 * CRUD item route for claims
 * Custom GET to include member contact info via JOIN.
 */
import { withApi } from '@/lib/api/with-api';
import { ApiError } from '@/lib/api/errors';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { getCaseActor, findReadableCase, redactCaseRow } from '@/lib/cases/case-authorization';
import { claimDetailQuery } from '@/lib/cases/claim-detail-query';
import type { ClaimDetailWire } from '@/lib/cases/claim-detail-wire';

export const dynamic = 'force-dynamic';

// Custom GET with member JOIN. Read authority is a kernel decision (lib/cases/case-authorization): the member who
// filed the case, and those holding a live governed relationship to it. Unreadable and nonexistent cases are
// indistinguishable (404), and an unresolved role or organization fails closed before any query runs.
const GET = withApi(
  {
    auth: { required: true, minRole: 'member' },
    openapi: {
      tags: ['Claims'],
      summary: 'Get claim by ID',
      description: 'Returns a single claim with member contact info.',
    },
  },
  async ({ params }) => {
    const id = params.id;

    const actor = await getCaseActor();

    const found = await withRLSContext(async (tx) => {
      const readable = await findReadableCase(tx, actor, id, false, 'case:read');
      if (!readable) return null;
      const rows = await tx.execute(claimDetailQuery(actor, readable.claimId));
      // The select list is pinned to ClaimDetailWire by lib/cases/claim-detail-wire.test.ts: the one cast between the driver's rows and the declared answer.
      return rows[0] ? { row: rows[0] as unknown as ClaimDetailWire, visibility: readable.visibility } : null;
    });
    if (!found) throw ApiError.notFound('Claim not found');
    return { data: redactCaseRow(found.row, found.visibility, actor.userId) };
  },
);

// This alias executes the exact canonical case handler, including its current case authority,
// strict field contract and atomic audit. The handler resolves this route's server-owned `id`
// parameter as the same public UUID; claim numbers and internal primary keys are not aliases.
export { PATCH } from '../../cases/[caseId]/route';

// A case and its history are retained. Closure/withdrawal must use the governed lifecycle;
// neither an administrator title nor a generic CRUD request grants a destructive operation.
export const DELETE = withApi(
  { auth: { required: true, minRole: 'member' }, openapi: { tags: ['Claims'], summary: 'Case records are retained' } },
  async () => { throw ApiError.conflict('Case records are retained and cannot be deleted. Use the governed case lifecycle.'); },
);

export { GET };
