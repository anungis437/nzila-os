/**
 * The one place a document download is authorized, located in storage and audited (UE tranche-1 integration, B1-B3).
 *
 * Used by the single-document route and by the bulk route, so a bulk download is exactly N single downloads: each
 * document is authorized on its own, each issued link has its own canonical access record, and a failure on one
 * document says nothing about the others.
 *
 * Contract:
 *  - A link is issued only after the access record has been written. persistAtomicAudit either records the access or
 *    throws; it has no "skipped" result, so no link can be issued on an unrecorded access (canonical V2 on or off).
 *  - The location is always the server's own: the latest version's storage key, or a legacy file URL that validates as
 *    a reference into this organization's own storage and is re-signed. A stored external or foreign URL is never
 *    returned.
 *  - Denials, missing documents and storage failures write no access record.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import {
  documentAccessGrants,
  documentLinks,
  documents,
  documentVersions,
} from '@/db/schema/documents-schema';
import { createHash } from 'node:crypto';
import { lockDocumentDownloadIn } from './document-read-lock';
import { caseDocumentReadAllowedIn } from './case-document-read';
import { drizzleExecutor } from '@/lib/authority/store/route-adapter';
import { invalidNonCaseDocumentLinkIds } from './case-document-target';
import { loadCaseSubmissionSource } from './case-submission-source';
import { blobIntakeStorage } from './intake-storage';
import { isDocumentVisibleByPolicy, toGovernanceLabel } from '@/lib/services/document-governance-service';
import { generateSasUrl, readBlobBounded, computeSha256 } from '@/lib/blob-client';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { logger } from '@/lib/logger';
import type { RLSTx } from '@/lib/db/with-rls-context';
import { verifiedAgreementDocumentIdsIn } from './agreement-target';
import { hasDocumentContextAccess } from '@/lib/services/document-member-scope';
import {
  isBlobPathOwnedByOrganization,
  verifiedLegacyBlobPath,
} from '@/lib/services/document-blob-integrity-service';
import { isDocumentId } from '@/lib/documents/canonical-journey';
import { importedVersionContentAdmitted } from '@/lib/ingestion/document-admission-contract';

const DOCUMENT_BLOB_CONTAINER = process.env.AZURE_BLOB_CONTAINER ?? 'union-eyes';

export type DownloadOutcome =
  | { kind: 'issued'; id: string; title: string | null; mimeType: string | null; downloadUrl: string }
  | { kind: 'invalid_id' }
  | { kind: 'not_found' }
  | { kind: 'denied'; reason: 'policy' | 'download_not_granted' }
  | { kind: 'storage_unavailable' }
  | { kind: 'storage_unverified' }
  | { kind: 'audit_failed' };

export interface DownloadIssuanceInput {
  organizationId: string;
  userId: string;
  documentId: string;
  /** Representative-level role (steward or above), resolved by the caller once, before it opens the transaction. */
  isStaff: boolean;
  /** The route that asked, recorded on the access record. */
  route: string;
}

/**
 * `tx` is the caller's own transaction for `input.organizationId`: the reads, the access record and (through it) the
 * decision to issue a link are one unit, and a bulk caller opens one transaction per document so that a failure on
 * one document cannot poison the others.
 */
export async function issueDocumentDownload(tx: RLSTx, input: DownloadIssuanceInput): Promise<DownloadOutcome> {
  const { organizationId, userId, documentId, route, isStaff } = input;
  if (!isDocumentId(documentId)) return { kind: 'invalid_id' };
  await lockDocumentDownloadIn(tx, { organizationId, userId }, documentId);

  const row = (
    await tx
      .select({
        id: documents.id,
        title: documents.title,
        name: documents.name,
        filename: documents.filename,
        fileUrl: documents.fileUrl,
        mimeType: documents.mimeType,
        privacyLabel: documents.privacyLabel,
        uploadedBy: documents.uploadedBy,
        importBatchId: documents.importBatchId,
        linkedEntityType: documentLinks.linkedEntityType,
        linkedEntityId: documentLinks.linkedEntityId,
      })
      .from(documents)
      .leftJoin(documentLinks, eq(documentLinks.documentId, documents.id))
      .where(
        and(
          eq(documents.id, documentId),
          eq(documents.organizationId, organizationId),
          sql`${documents.deletedAt} IS NULL`,
        ),
      )
      .limit(1)
  )[0];

  if (!row) return { kind: 'not_found' };

  const explicitGrant = (
    await tx
      .select({
        id: documentAccessGrants.id,
        canDownload: documentAccessGrants.canDownload,
      })
      .from(documentAccessGrants)
      .where(
        and(
          eq(documentAccessGrants.organizationId, organizationId),
          eq(documentAccessGrants.documentId, row.id),
          eq(documentAccessGrants.userId, userId),
          eq(documentAccessGrants.status, 'active'),
          eq(documentAccessGrants.canView, true),
          sql`${documentAccessGrants.revokedAt} IS NULL`,
          sql`(${documentAccessGrants.expiresAt} IS NULL OR ${documentAccessGrants.expiresAt} > NOW())`,
        ),
      )
      .limit(1)
  )[0];

  const caseBound = row.linkedEntityType === 'case' || row.linkedEntityType === 'grievance';
  if (!caseBound && row.linkedEntityId && (await invalidNonCaseDocumentLinkIds(drizzleExecutor(tx), organizationId, [documentId])).has(documentId))
    return { kind: 'denied', reason: 'policy' };
  const agreementDocuments = row.linkedEntityType === 'collective_agreement' ? await verifiedAgreementDocumentIdsIn(tx, organizationId, [documentId]) : new Set<string>();
  const allowed = caseBound
    ? await caseDocumentReadAllowedIn(tx, { organizationId, userId }, documentId)
    : isDocumentVisibleByPolicy(toGovernanceLabel({ privacyLabel: row.privacyLabel ?? undefined }), {
      isOrgMember: true, isPrimaryOwner: false,
      hasCaseAccess: hasDocumentContextAccess({ isStaff, canViewCase: false, hasExplicitGrant: Boolean(explicitGrant),
        linkedEntityId: row.linkedEntityId, verifiedOrganizationTarget: agreementDocuments.has(row.id),
        privacyLabel: row.privacyLabel, uploadedBy: row.uploadedBy, userId }),
      canViewPrivateDocuments: false, hasExplicitDocumentGrant: Boolean(explicitGrant),
    });

  if (!allowed) return { kind: 'denied', reason: 'policy' };
  if (explicitGrant && !explicitGrant.canDownload) return { kind: 'denied', reason: 'download_not_granted' };

  const latestVersion = (
    await tx
      .select({ id: documentVersions.id, storageKey: documentVersions.storageKey, contentHash: documentVersions.contentHash, metadata: documentVersions.metadata })
      .from(documentVersions)
      .where(
        and(
          eq(documentVersions.organizationId, organizationId),
          eq(documentVersions.documentId, row.id),
        ),
      )
      .orderBy(desc(documentVersions.versionNo))
      .limit(1)
  )[0];

  if (row.importBatchId && (!latestVersion || !await importedVersionContentAdmitted(tx, {
    organizationId, documentId: row.id, versionId: latestVersion.id,
  }))) return { kind: 'storage_unverified' };

  // The location is derived, never echoed: a version's key must lie in this organization's storage, and a legacy URL
  // must validate as a reference into it. Anything else is not a location the server can vouch for.
  const blobPath = latestVersion?.storageKey
    ? isBlobPathOwnedByOrganization(latestVersion.storageKey, organizationId)
      ? latestVersion.storageKey
      : null
    : verifiedLegacyBlobPath(row.fileUrl, organizationId);
  if (!blobPath) return { kind: 'storage_unverified' };

  if (row.importBatchId && latestVersion) {
    const metadata = latestVersion.metadata as { sizeBytes?: unknown } | null;
    const size = metadata?.sizeBytes;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0 || size > 50 * 1024 * 1024) return { kind: 'storage_unverified' };
    try {
      const bytes = await readBlobBounded(blobPath, size, DOCUMENT_BLOB_CONTAINER);
      if (bytes.length !== size || computeSha256(bytes) !== latestVersion.contentHash) return { kind: 'storage_unverified' };
    } catch { return { kind: 'storage_unavailable' }; }
  }

  if (row.linkedEntityType === 'case') {
    const source = await loadCaseSubmissionSource(drizzleExecutor(tx), organizationId, documentId);
    if (source?.proof.mode === 'member_submission') {
      if (source.storageKey !== blobPath) return { kind: 'storage_unverified' };
      try {
        const bytes = await blobIntakeStorage.read(blobPath, source.sizeBytes);
        if (bytes.length !== source.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== source.contentHash)
          return { kind: 'storage_unverified' };
      } catch { return { kind: 'storage_unavailable' }; }
    }
  }

  let downloadUrl: string;
  try {
    downloadUrl = await generateSasUrl(DOCUMENT_BLOB_CONTAINER, blobPath);
  } catch (error) {
    logger.error('Document download link could not be signed', { documentId: row.id, error: error instanceof Error ? error.message : String(error) });
    return { kind: 'storage_unavailable' };
  }
  if (!downloadUrl) return { kind: 'storage_unverified' };

  try {
    await persistAtomicAudit(tx, {
      organizationId,
      action: 'document.download',
      resourceType: 'documents',
      resourceId: row.id,
      userId,
      details: { route, privacyLabel: row.privacyLabel ?? null },
    });
  } catch (error) {
    logger.error('Document download access record could not be written', { documentId: row.id, error: error instanceof Error ? error.message : String(error) });
    return { kind: 'audit_failed' };
  }

  return {
    kind: 'issued',
    id: row.id,
    title: row.title ?? row.filename ?? row.name ?? null,
    mimeType: row.mimeType ?? null,
    downloadUrl,
  };
}
