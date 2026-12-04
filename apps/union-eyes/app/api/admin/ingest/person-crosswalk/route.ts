/**
 * API Route: declare an imported person's identity
 * POST /api/admin/ingest/person-crosswalk
 *
 * An administrator declares that a source system's person id is a given directory user. Imports link members and
 * representatives only through such declarations or a directory user id the source gives, never by name or a raw
 * assigned_to. Declaring a second user for the same source id makes that id ambiguous: its people are quarantined.
 * Audited in the same tenant transaction.
 */
import { withApi, z, ApiError } from '@/lib/api/framework';
import { declarePersonCrosswalk } from '@/lib/ingestion/person-identity';

const bodySchema = z.object({
  source_system: z.string().trim().min(1).max(100),
  external_person_id: z.string().trim().min(1).max(255),
  user_id: z.string().trim().min(1).max(255),
});

export const POST = withApi(
  {
    rlsOrgContext: true,
    auth: { minRole: 'admin' },
    body: bodySchema,
    openapi: {
      tags: ['Admin', 'Ingestion'],
      summary: 'Declare an imported person identity',
      description: 'Maps a source person id to a directory user for import identity resolution.',
    },
  },
  async ({ body, userId, organizationId }) => {
    if (!organizationId || !userId) throw ApiError.badRequest('Organization context required');
    return declarePersonCrosswalk({
      organizationId, sourceSystem: body.source_system, externalPersonId: body.external_person_id, userId: body.user_id, declaredBy: userId,
    });
  },
);
