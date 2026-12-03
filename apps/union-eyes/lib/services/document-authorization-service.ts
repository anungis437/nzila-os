import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db/db';
import type { Document } from '@/db/schema/documents-schema';
import { documentAccessGrants } from '@/db/schema/documents-schema';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { caseDocumentReadDecisionsIn } from '@/lib/documents/case-document-read';
import { isDocumentVisibleByPolicy, toGovernanceLabel } from '@/lib/services/document-governance-service';
import { isCaseDocumentLinkType, isDocumentLinkWellFormed } from '@/lib/documents/case-link';
import { invalidNonCaseDocumentLinkIds } from '@/lib/documents/case-document-target';
import { verifiedAgreementDocumentIdsIn } from '@/lib/documents/agreement-target';
import { drizzleExecutor } from '@/lib/authority/store/route-adapter';
import { resolveDocumentCaseId } from '@/lib/documents/document-link-authority';
import { hasDocumentContextAccess } from '@/lib/services/document-member-scope';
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

async function getExplicitGrantDocumentIds(params: {
  organizationId: string;
  userId: string;
  documentIds: string[];
}) {
  if (params.documentIds.length === 0) {
    return new Set<string>();
  }

  const grantRows = await db
    .select({ documentId: documentAccessGrants.documentId })
    .from(documentAccessGrants)
    .where(
      and(
        eq(documentAccessGrants.organizationId, params.organizationId),
        eq(documentAccessGrants.userId, params.userId),
        inArray(documentAccessGrants.documentId, params.documentIds),
        eq(documentAccessGrants.status, 'active'),
        eq(documentAccessGrants.canView, true),
        sql`${documentAccessGrants.revokedAt} IS NULL`,
        sql`(${documentAccessGrants.expiresAt} IS NULL OR ${documentAccessGrants.expiresAt} > NOW())`,
      ),
    );

  return new Set(grantRows.map((row) => row.documentId));
}

export async function authorizeDocumentsForActor<T extends AuthorizationCandidateDocument>(params: {
  organizationId: string;
  actor: DocumentAuthorizationActor;
  documents: T[];
}) {
  const docIds = params.documents.map((d) => d.id);
  const explicitGrantIds = await getExplicitGrantDocumentIds({
    organizationId: params.organizationId,
    userId: params.actor.userId,
    documentIds: docIds,
  });

  const wellFormed = params.documents.map(document => isDocumentLinkWellFormed(document.linkedEntityType, document.linkedEntityId));
  const caseTyped = params.documents.map(document => isCaseDocumentLinkType(document.linkedEntityType));
  const caseDocumentIds = params.documents.filter((_, index) => wellFormed[index] && caseTyped[index]).map(document => document.id);
  const nonCaseLinked = params.documents.filter((document, index) => wellFormed[index] && !caseTyped[index] && document.linkedEntityId);
  const { caseReads, resolvedCaseIds, invalidNonCase, agreementDocuments } = await withRLSContext({ organizationId: params.organizationId }, async tx => {
    // Typed case links are decided by the canonical kernel on its complete read set.
    const reads = await caseDocumentReadDecisionsIn(tx, { organizationId: params.organizationId, userId: params.actor.userId }, caseDocumentIds);
    // A non-case label that names a case keeps the case boundary: it is never organization scope.
    const resolved: Array<string | null> = [];
    for (const [index, document] of params.documents.entries()) {
      resolved.push(wellFormed[index] && !caseTyped[index]
        ? await resolveDocumentCaseId(tx, { organizationId: params.organizationId,
          linkedEntityType: document.linkedEntityType, linkedEntityId: document.linkedEntityId })
        : null);
    }
    const invalid = await invalidNonCaseDocumentLinkIds(drizzleExecutor(tx), params.organizationId, nonCaseLinked.map(document => document.id));
    const agreements = await verifiedAgreementDocumentIdsIn(tx, params.organizationId,
      nonCaseLinked.filter(document => document.linkedEntityType === 'collective_agreement').map(document => document.id));
    return { caseReads: reads, resolvedCaseIds: resolved, invalidNonCase: invalid, agreementDocuments: agreements };
  });
  // Organization-level documents are decided by the same rule the download route applies, so a list, a search result or a related
  // document is never visible to someone the document itself would refuse.
  const isStaff = params.actor.isStaff ?? (params.documents.some((_, index) => wellFormed[index] && !caseTyped[index] && resolvedCaseIds[index] === null)
    ? await hasRoleInOrganization(params.organizationId, 'steward', params.actor.userId)
    : false);

  return params.documents.map((document, index): AuthorizedDocumentResult<T> => {
    if (!wellFormed[index]) {
      return { document, allowed: false, reason: 'document_not_authorized' };
    }
    const caseBound = caseTyped[index] || resolvedCaseIds[index] !== null || invalidNonCase.has(document.id);
    const allowed = caseBound
      ? caseTyped[index] && caseReads.get(document.id)?.effect === 'allow'
      : isDocumentVisibleByPolicy(toGovernanceLabel({ privacyLabel: document.privacyLabel } as Partial<Document>), {
        isOrgMember: true, isPrimaryOwner: false,
        hasCaseAccess: hasDocumentContextAccess({
          isStaff,
          canViewCase: false,
          hasExplicitGrant: explicitGrantIds.has(document.id),
          linkedEntityType: document.linkedEntityType,
          linkedEntityId: document.linkedEntityId,
          verifiedOrganizationTarget: agreementDocuments.has(document.id),
          privacyLabel: document.privacyLabel,
          uploadedBy: document.uploadedBy,
          userId: params.actor.userId,
        }),
        canViewPrivateDocuments: false,
        hasExplicitDocumentGrant: explicitGrantIds.has(document.id),
      });

    if (!allowed) {
      return {
        document,
        allowed: false,
        reason: 'document_not_authorized',
      };
    }

    return {
      document,
      allowed: true,
      reason: caseBound ? 'case_authority' : explicitGrantIds.has(document.id) ? 'explicit_grant' : 'org_scope_access',
    };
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
