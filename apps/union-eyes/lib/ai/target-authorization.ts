/**
 * The resource an AI feature is asked about is decided for the actual caller before anything about it is read.
 *
 * A case (grievance or claim) is released only on the authority kernel's case read decision for this caller
 * (getEffectiveCaseAccess: governed relationships, expiry and revocation; no seniority or office), the same decision
 * the chatbot and search apply to every retrieved case record (lib/ai/retrieval-authorization.ts). A denied, revoked
 * or absent case is answered as not found, so the answer does not say whether the case exists. A fault while deciding
 * is a fault, not a refusal.
 */
import { ApiError } from '@/lib/api/errors';
import { getEffectiveCaseAccess } from '@/lib/services/case-access-service';

export async function requireCaseReadForAi(params: { organizationId: string; userId: string; caseId: string }): Promise<void> {
  const access = await getEffectiveCaseAccess({
    organizationId: params.organizationId,
    grievanceId: params.caseId,
    userId: params.userId,
  });
  if (access.canViewCase !== true) throw ApiError.notFound('Grievance');
}
