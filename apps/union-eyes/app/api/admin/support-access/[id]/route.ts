/**
 * POST /api/admin/support-access/[id] — an administrator of the organization approves, denies or revokes a support access
 * request (OPS-02).
 *
 * The decider must be neither the requester nor the grantee (refused 403; the database constraint forbids it too). A request is decided
 * once (409 afterwards). Approval starts the clock: the grant ends by itself after its duration. Revocation ends an approved grant, including retained expired or unverified approvals;
 * denied or already revoked records remain unchanged (409). Each change and its audit record commit together.
 */
import { z } from 'zod';
import { assertOperationalRequestOrganization, operationalApiError } from '@/lib/operations/control-api';
import { withApi, ApiError } from '@/lib/api/framework';
import { decideSupportAccess, revokeSupportAccess, SupportAccessError } from '@/lib/support-access/support-access-service';

export const dynamic = 'force-dynamic';

const ActionSchema = z.object({
  action: z.enum(['approve', 'deny', 'revoke']),
  note: z.string().trim().max(1000).optional(),
}).strict();

function toApiError(error: unknown): never {
  if (error instanceof SupportAccessError) {
    if (error.code === 'not_found') throw ApiError.notFound('Support access request');
    if (error.code === 'self_approval') throw ApiError.forbidden(error.message);
    if (error.code === 'not_pending' || error.code === 'not_live') throw ApiError.conflict(error.message, { code: error.code });
    throw ApiError.badRequest(error.message, { code: error.code });
  }
  operationalApiError(error);
}

export const POST = withApi(
  {
    auth: { required: true, minRole: 'president' },
    body: ActionSchema,
    openapi: { tags: ['Admin'], summary: 'Approve, deny or revoke a support access request for this organization' },
  },
  async ({ request, params, userId, organizationId, body }) => {
    assertOperationalRequestOrganization(request,organizationId);
    const grant = body.action === 'revoke'
      ? await revokeSupportAccess({ organizationId: organizationId!, grantId: params.id, revokedBy: userId! }).catch(toApiError)
      : await decideSupportAccess({ organizationId: organizationId!, grantId: params.id, decidedBy: userId!, decision: body.action, note: body.note }).catch(toApiError);
    return { id: grant.id, status: grant.status, expiresAt: grant.expiresAt, revokedAt: grant.revokedAt };
  },
);
