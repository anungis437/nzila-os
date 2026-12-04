/** Formal case evidence is accepted only from an actual case-bound intake. */
import { withApi, ApiError, zUUID } from '@/lib/api/framework';
import { FormalCaseDocumentInput } from '@/lib/documents/formal-case-document-contract';
import { acceptFormalCaseDocumentIntake } from '@/lib/documents/formal-case-document';
import { buildUnionEvidencePack } from '@/lib/evidence';
import { settleUnionEvidencePack } from '@/lib/evidence-settlement';
import { trackPilotEvent } from '@/lib/services/pilot-tracking';
import { standardSuccessResponse } from '@/lib/api/standardized-responses';

export const POST = withApi({
  auth: { required: true, minRole: 'member' }, entitlement: 'grievance_case_suite',
  rlsOrgContext: false, body: FormalCaseDocumentInput,
  openapi: { tags: ['Grievances'], summary: 'Accept uploaded evidence for a grievance' },
}, async ({ params, body, organizationId, userId }) => {
  if (!organizationId || !userId) throw ApiError.forbidden('Organization context required');
  if (!zUUID.safeParse(params.id).success) throw ApiError.badRequest('Invalid grievance ID');
  const receipt = await acceptFormalCaseDocumentIntake({ organizationId, userId }, params.id, body);
  if (!receipt.replay) {
    await settleUnionEvidencePack(buildUnionEvidencePack({
      actionType: 'GRIEVANCE_DOCUMENT_UPLOADED', orgId: organizationId, actorId: userId,
      artifacts: [{ type: 'grievance_document', data: { grievanceId: params.id, documentId: receipt.documentId,
        documentType: body.documentType, privacyLabel: body.privacyLabel } }],
    }), 'GRIEVANCE_DOCUMENT_UPLOADED');
    for (const eventType of ['document_uploaded', 'document_attached'] as const) await trackPilotEvent({
      userId, organizationId, sessionId: `server:${params.id}`, eventType,
      metadata: { grievanceId: params.id, documentId: receipt.documentId, documentType: body.documentType, privacyLabel: body.privacyLabel },
    });
  }
  return standardSuccessResponse(receipt);
});
