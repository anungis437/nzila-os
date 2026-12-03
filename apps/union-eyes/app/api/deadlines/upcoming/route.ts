/**
 * GET /api/deadlines/upcoming
 * The organization's pending claim deadlines falling due within the next 30 days, soonest first, limited to the cases the caller may read
 * (canonical kernel case:read on each deadline's case; a member-visible decision shows only member-visible deadlines).
 * claim_deadlines has no owner column, so the generic own-rows collection refused every caller. Creation is POST /api/deadlines.
 */
import { withApi } from '@/lib/api/framework';
import { ApiError } from '@/lib/api/errors';
import { parseCrudPagination } from '@/lib/api/pagination';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { listAuthorizedDeadlineWindow } from '@/lib/cases/deadline-window';

export const dynamic = 'force-dynamic';

export const GET = withApi(
  {
    auth: { required: true, minRole: 'member' },
    entitlement: 'grievance_case_suite',
    openapi: { tags: ['Claims'], summary: 'Pending claim deadlines falling due within the next 30 days on cases the caller may read' },
  },
  async ({ request, organizationId, userId }) => {
    if (!organizationId || !userId) throw ApiError.forbidden();
    const page = parseCrudPagination(new URL(request.url).searchParams);
    return withRLSContext({ organizationId }, (tx) => listAuthorizedDeadlineWindow(tx, { organizationId, userId }, 'upcoming', page));
  },
);
