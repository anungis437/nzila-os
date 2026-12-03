import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '@/db/db';
import type { Document } from '@/db/schema/documents-schema';
import { documentAccessGrants } from '@/db/schema/documents-schema';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { caseDocumentReadDecisionsIn } from '@/lib/documents/case-document-read';
import { isDocumentVisibleByPolicy, toGovernanceLabel } from '@/lib/services/document-governance-service';

export interface DocumentAuthorizationActor {
  userId: string;
}

export interface AuthorizationCandidateDocument {
  id: string;
  privacyLabel?: string | null;
  linkedEntityType?: string | null;
  linkedEntityId?: string | null;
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

  const caseDocumentIds = params.documents.filter(document => document.linkedEntityType === 'case' || document.linkedEntityType === 'grievance').map(document => document.id);
  const caseReads = await withRLSContext({ organizationId: params.organizationId }, tx =>
    caseDocumentReadDecisionsIn(tx, { organizationId: params.organizationId, userId: params.actor.userId }, caseDocumentIds));

  return params.documents.map((document): AuthorizedDocumentResult<T> => {
    const caseBound = document.linkedEntityType === 'case' || document.linkedEntityType === 'grievance';
    const allowed = caseBound ? caseReads.get(document.id)?.effect === 'allow' : isDocumentVisibleByPolicy(
      toGovernanceLabel({ privacyLabel: document.privacyLabel } as Partial<Document>), {
        isOrgMember: true, isPrimaryOwner: false, hasCaseAccess: true, canViewPrivateDocuments: false,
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
