/**
 * GET /api/platform/support-access?organizationId=… — whether the calling platform staff member holds a live support (break-glass)
 * grant to that organization (OPS-02).
 *
 * Two conditions, both checked on every request: the caller's own live platform-staff mandate (requirePlatformStaffAuthority; a
 * platform role title alone is refused, and the refusal is recorded), and a grant the organization's administrators approved for
 * this caller that has neither expired nor been revoked. A grant is requested and decided by the organization itself
 * (/api/admin/support-access); nothing here creates or extends one.
 */
import { z } from 'zod';
import { withApi, ApiError } from '@/lib/api/framework';
import { requirePlatformStaffAuthority } from '@/lib/platform/platform-staff';
import { liveSupportGrant } from '@/lib/support-access/support-access-service';

export const dynamic = 'force-dynamic';

const QuerySchema = z.object({ organizationId: z.guid() }).strict();

export const GET = withApi(
  {
    // The platform_lead title is only a floor; the decision is the live platform-staff mandate checked below.
    auth: { required: true, minRole: 'platform_lead' },
    query: QuerySchema,
    openapi: { tags: ['Platform'], summary: 'The caller\'s live support access grant to an organization, if any' },
  },
  async ({ userId, organizationId, query }) => {
    // Interim capability until a dedicated support-access power exists in the platform capability list (lib/authority).
    const actor = await requirePlatformStaffAuthority({ userId, organizationId }, 'platform.organization.manage');
    const grant = await liveSupportGrant(query.organizationId, actor.userId);
    if (!grant) throw ApiError.notFound('Live support access grant');
    return { id: grant.id, organizationId: grant.organizationId, scope: grant.scope, expiresAt: grant.expiresAt };
  },
);
