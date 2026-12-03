import { withRLSContext } from '@/lib/db/with-rls-context';
import { decideDocumentRead, loadDocumentReadScopeIn, needsStaffEligibility } from '@/lib/documents/document-read-scope';
import { hasRoleInOrganization } from '@/lib/api-auth-guard';

export interface DocumentAuthorizationActor {
  userId: string;
  /**
   * Representative-level role (steward or above), which makes organization-level working documents eligible. It is resolved from
   * the actor's live membership when omitted, and is never an input to a case document.
   */
  isStaff?: boolean;
}

export interface AuthorizationCandidateDocument {
  id: string;
  privacyLabel?: string | null;
  linkedEntityType?: string | null;
  linkedEntityId?: string | null;
  uploadedBy?: string | null;
}

export interface AuthorizedDocumentResult<T extends AuthorizationCandidateDocument> {
  document: T;
  allowed: boolean;
  reason: string;
}

export async function authorizeDocumentsForActor<T extends AuthorizationCandidateDocument>(params: {
  organizationId: string;
  actor: DocumentAuthorizationActor;
  documents: T[];
}) {
  const docIds = params.documents.map((d) => d.id);
  // Every document is decided on all of its stored links, by the same rule the download route applies, so a list, a search
  // result or a related document is never visible to someone the document itself would refuse.
  const scope = await withRLSContext({ organizationId: params.organizationId }, (tx) =>
    loadDocumentReadScopeIn(tx, { organizationId: params.organizationId, userId: params.actor.userId }, docIds));
  const isStaff = params.actor.isStaff ?? (docIds.some((id) => needsStaffEligibility(scope, id))
    ? await hasRoleInOrganization(params.organizationId, 'steward', params.actor.userId)
    : false);

  return params.documents.map((document): AuthorizedDocumentResult<T> => {
    const decision = decideDocumentRead(scope, document, { userId: params.actor.userId, isStaff });
    return decision.allowed
      ? { document, allowed: true, reason: decision.basis! }
      : { document, allowed: false, reason: 'document_not_authorized' };
  });
}

export async function filterAuthorizedDocumentsForActor<T extends AuthorizationCandidateDocument>(params: {
  organizationId: string;
  actor: DocumentAuthorizationActor;
  documents: T[];
}) {
  const authorized = await authorizeDocumentsForActor(params);
  return authorized.filter((item) => item.allowed).map((item) => item.document);
}
