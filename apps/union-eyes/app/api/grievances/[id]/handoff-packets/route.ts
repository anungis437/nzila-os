/**
 * GET  /api/grievances/{id}/handoff-packets — the grievance's final-level handoff packets (manifests), newest first
 * POST /api/grievances/{id}/handoff-packets — assemble a packet for a named recipient: case record, timeline, deadlines with
 *      their computation evidence, representation records and the documents the RECIPIENT may receive, with a SHA-256
 *      manifest. Restricted classes (personal, medical, disciplinary, privileged) are withheld unless the recipient holds the
 *      specific canonical case authority; legacy view-grant metadata confers none. The manifest names each withheld
 *      document by id, class and reason only.
 *
 * The authority kernel decides per grievance (assembler: case:export_sealed_evidence; recipient: case:read and the class
 * actions). Recorded and audited in one transaction. A grievance the caller cannot read answers 404.
 */
import { withApi, ApiError, zUUID } from '@/lib/api/framework';
import { assembleHandoffPacket, HandoffPacketInputSchema, listHandoffPackets } from '@/lib/representation-workflows/handoff-packet';

export const dynamic = 'force-dynamic';

export const GET = withApi(
  { auth: { required: true }, entitlement: 'grievance_case_suite', openapi: { tags: ['Grievances'], summary: 'List grievance handoff packets' } },
  async ({ organizationId, userId, params }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required');
    if (!zUUID.safeParse(params.id).success) throw ApiError.notFound('Grievance');
    return { data: await listHandoffPackets({ organizationId, userId }, params.id) };
  },
);

export const POST = withApi(
  { auth: { required: true }, entitlement: 'grievance_case_suite', body: HandoffPacketInputSchema, openapi: { tags: ['Grievances'], summary: 'Assemble a grievance handoff packet for a recipient' } },
  async ({ organizationId, userId, params, body }) => {
    if (!organizationId || !userId) throw ApiError.forbidden('Organization context required');
    if (!zUUID.safeParse(params.id).success) throw ApiError.notFound('Grievance');
    return { data: await assembleHandoffPacket({ organizationId, userId }, params.id, body) };
  },
);
