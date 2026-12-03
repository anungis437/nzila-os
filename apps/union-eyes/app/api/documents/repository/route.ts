import { z } from 'zod';
import { and, desc, eq, gte, ilike, inArray, lte, sql } from 'drizzle-orm';
import { withApi, ApiError } from '@/lib/api/framework';
import {
  standardErrorResponse,
  standardSuccessResponse,
  ErrorCode,
} from '@/lib/api/standardized-responses';
import {
  documents,
  documentLinks,
  documentPrivacyLabelEnum,
  documentVersions,
} from '@/db/schema/documents-schema';
import { hasMinRole } from '@/lib/api-auth-guard';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { resolveDocumentCaseLinkIn, requireDocumentCaseWriteIn } from '@/lib/documents/case-document-write';
import {
  isDocumentVisibleByPolicy,
  normalizeDocumentTitle,
  toGovernanceLabel,
} from '@/lib/services/document-governance-service';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { verifiedAgreementDocumentIdsIn } from '@/lib/documents/agreement-target';
import { hasDocumentContextAccess } from '@/lib/services/document-member-scope';
import { bindIntakeInTx, checkIntakeForAcceptance, IntakeConflictError } from '@/lib/documents/intake-lifecycle';
import { blobIntakeStorage } from '@/lib/documents/intake-storage';
import { caseDocumentReadDecisionsIn, caseDocumentReadAllowedIn } from '@/lib/documents/case-document-read';
import { intakeRefusal } from '@/lib/documents/intake-acceptance';
import { invalidNonCaseDocumentLinkIds } from '@/lib/documents/case-document-target';
import { drizzleExecutor } from '@/lib/authority/store/route-adapter';
import { listPage } from '@/lib/api/list-page';
import { requireAgreementSourceAdministratorIn } from '@/lib/services/cba-source-document';
import { loadUploaderNames } from '@/lib/documents/uploader-names';
import { scanBufferWithClamAV, type MalwareScanResult } from '@/lib/security/clamav';
import type { DocumentIntake } from '@/db/schema/documents-schema';
import { MAX_CASE_SUBMISSION_BYTES } from '@/lib/documents/case-submission-contract';
import { createHash, randomUUID } from 'node:crypto';

function documentReceipt(row: typeof documents.$inferSelect, versionId: string, replay: boolean) {
  return { id: row.id, title: row.title, name: row.name, filename: row.filename,
    documentType: row.documentType, privacyLabel: row.privacyLabel, mimeType: row.mimeType,
    fileSize: row.fileSize, createdAt: row.createdAt, updatedAt: row.updatedAt, versionId, replay };
}
import { DOCUMENT_CASE_LINK_TYPES, DOCUMENT_LINK_TYPES, isCaseDocumentLinkType, isDocumentLinkWellFormed } from '@/lib/documents/case-link';

const uploadDocumentSchema = z.object({
  title: z.string().min(1).max(300),
  filename: z.string().min(1).max(500),
  // The server-issued handle for an actual uploaded file; consumed exactly once.
  intakeId: z.guid(),
  // A claim, not a fact: when supplied it must equal the SHA-256 the server computes from storage.
  contentHash: z.string().regex(/^[0-9a-fA-F]{64}$/, 'contentHash must be a SHA-256 hex digest').optional(),
  documentType: z.string().min(1).max(120).refine(value => value !== 'member_submission', 'Original member submissions use the case submission intake.'),
  // Required unless an intakeId is given: the server then uses the type it recorded when it received the file.
  mimeType: z.string().min(1).max(120).optional(),
  privacyLabel: z.enum([
    'public_internal',
    'team_confidential',
    'lro_confidential',
    'privileged',
    'case_restricted',
    'highly_sensitive',
  ]),
  fileSize: z.number().int().nonnegative().optional(),
  linkedEntityType: z.enum(DOCUMENT_LINK_TYPES).optional(),
  linkedEntityId: z.guid().optional(),
  containsPii: z.boolean().optional(),
  containsMedicalSensitive: z.boolean().optional(),
  containsLegalPrivilege: z.boolean().optional(),
  memberPii: z.boolean().optional(),
  medicalSensitive: z.boolean().optional(),
  disciplinarySensitive: z.boolean().optional(),
}).strict().refine((value) => isDocumentLinkWellFormed(value.linkedEntityType, value.linkedEntityId), {
  message: 'A document link requires both its supported type and identifier',
  path: ['linkedEntityId'],
});

export const GET = withApi(
  {
    auth: { required: true, minRole: 'member' },
    entitlement: 'grievance_case_suite',
    // The candidate rows are read in one short organization transaction below. The per-case authority decisions that
    // follow each take their own connection, so none is held while another waits for one.
    openapi: { tags: ['Documents'], summary: 'List the documents of the organization repository the caller may see' },
  },
  async ({ request, organizationId, userId }) => {
  if (!organizationId || !userId) {
    throw ApiError.forbidden('Organization context required — select an organization before accessing this resource');
  }

  const searchParams = new URL(request.url).searchParams;
  const keyword = searchParams.get('keyword');
  const label = searchParams.get('label');
  const documentType = searchParams.get('documentType');
  const linkedCase = searchParams.get('linkedCase');
  const uploader = searchParams.get('uploader');
  const fromDate = searchParams.get('from');
  const toDate = searchParams.get('to');
  // Bound candidate scans before per-document case-authority checks. The offset always
  // addresses candidate rows, not visible rows, so a filtered page cannot repeat rows.
  const { limit, offset } = listPage(request, 100, 50);
  if (linkedCase && !z.guid().safeParse(linkedCase).success) {
    return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'linkedCase must be a valid case identifier');
  }
  if ((keyword?.length ?? 0) > 200 || (documentType?.length ?? 0) > 120 || (uploader?.length ?? 0) > 128) {
    return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Document search filter is too long');
  }
  if ((fromDate && !Number.isFinite(Date.parse(fromDate))) || (toDate && !Number.isFinite(Date.parse(toDate)))) {
    return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid document date filter');
  }
  // The label column is an enumeration: a value outside it is a bad request, not a database error.
  const labelFilter = label ? z.enum(documentPrivacyLabelEnum.enumValues).safeParse(label) : null;
  if (labelFilter && !labelFilter.success) {
    return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid document label filter');
  }

  const conditions = [eq(documents.organizationId, organizationId), sql`${documents.deletedAt} IS NULL`];

  if (keyword) {
    conditions.push(
      sql`(
        ${documents.title} ILIKE ${`%${keyword}%`} OR
        ${documents.filename} ILIKE ${`%${keyword}%`} OR
        ${documents.name} ILIKE ${`%${keyword}%`} OR
        ${documents.contentText} ILIKE ${`%${keyword}%`}
      )`,
    );
  }

  if (labelFilter?.success) {
    conditions.push(eq(documents.privacyLabel, labelFilter.data));
  }

  if (documentType) {
    conditions.push(ilike(documents.documentType, documentType));
  }

  if (uploader) {
    conditions.push(eq(documents.uploadedBy, uploader));
  }

  // A case filter is enforced in SQL rather than scanning the organization's
  // entire repository and discarding nonmatching links after the read.
  if (linkedCase) {
    conditions.push(inArray(documentLinks.linkedEntityType, [...DOCUMENT_CASE_LINK_TYPES]), eq(documentLinks.linkedEntityId, linkedCase));
  }

  if (fromDate) {
    conditions.push(gte(documents.createdAt, new Date(fromDate)));
  }

  if (toDate) {
    conditions.push(lte(documents.createdAt, new Date(toDate)));
  }

  const rows = await withRLSContext({ organizationId }, async (tx) => {
    const candidates = await tx
      .select({
        id: documents.id,
        title: documents.title,
        name: documents.name,
        filename: documents.filename,
        documentType: documents.documentType,
        privacyLabel: documents.privacyLabel,
        uploadedBy: documents.uploadedBy,
        createdAt: documents.createdAt,
        updatedAt: documents.updatedAt,
        linkedEntityType: documentLinks.linkedEntityType,
        linkedEntityId: documentLinks.linkedEntityId,
      })
      .from(documents)
      .leftJoin(documentLinks, eq(documentLinks.documentId, documents.id))
      .where(and(...conditions))
      .orderBy(desc(documents.updatedAt), desc(documents.id))
      .limit(limit)
      .offset(offset);
    // Legacy non-case labels that name a case are refused below by the invalid-link check; no per-row lookup is needed here.
    return candidates;
  });

  // Representative-level role: eligibility for organization-level (unlinked) documents and the uploader
  // projection only, never case content.
  const isStaff = await hasMinRole('steward');

  // A representative sees who filed each document by name (never by id alone); a member sees neither.
  const uploaderNames = isStaff ? await loadUploaderNames(organizationId, rows.map((row) => row.uploadedBy)) : {};

  const caseDocumentIds = rows.filter(row => isCaseDocumentLinkType(row.linkedEntityType)).map(row => row.id);
  const caseReads = await withRLSContext({ organizationId }, tx => caseDocumentReadDecisionsIn(tx, { organizationId, userId }, caseDocumentIds));

  const nonCaseLinkedIds = rows.filter(row => row.linkedEntityId && !isCaseDocumentLinkType(row.linkedEntityType)).map(row => row.id);
  const invalidLinks = nonCaseLinkedIds.length ? await withRLSContext({ organizationId }, tx => invalidNonCaseDocumentLinkIds(drizzleExecutor(tx), organizationId, nonCaseLinkedIds)) : new Set<string>();
  const agreementIds = rows.filter(row => row.linkedEntityType === 'collective_agreement').map(row => row.id);
  const agreementDocuments = agreementIds.length ? await withRLSContext({ organizationId }, tx => verifiedAgreementDocumentIdsIn(tx, organizationId, agreementIds)) : new Set<string>();
  const visible = await Promise.all(
    rows.map(async (row) => {
      if (!isDocumentLinkWellFormed(row.linkedEntityType, row.linkedEntityId)) return null;
      if (invalidLinks.has(row.id)) return null;
      const caseBound = isCaseDocumentLinkType(row.linkedEntityType);
      const allowed = caseBound ? caseReads.get(row.id)?.effect === 'allow' : isDocumentVisibleByPolicy(
        toGovernanceLabel({ privacyLabel: row.privacyLabel ?? undefined }), {
          isOrgMember: true, isPrimaryOwner: false,
          hasCaseAccess: hasDocumentContextAccess({ isStaff, canViewCase: false, hasExplicitGrant: false,
            linkedEntityType: row.linkedEntityType, linkedEntityId: row.linkedEntityId,
            verifiedOrganizationTarget: agreementDocuments.has(row.id),
            privacyLabel: row.privacyLabel, uploadedBy: row.uploadedBy, userId }),
          canViewPrivateDocuments: false, hasExplicitDocumentGrant: false,
        });

      if (!allowed) {
        return null;
      }

      // Uploader identity is staff-only; members see their documents without other users' ids.
      const { uploadedBy: uploaderId, ...withoutUploader } = row;

      return {
        ...(isStaff
          ? { ...withoutUploader, uploadedBy: uploaderId, uploadedByName: (uploaderId ? uploaderNames[uploaderId] : undefined) ?? null }
          : withoutUploader),
        title: normalizeDocumentTitle(row),
      };
    }),
  );

  // Keep the response's data as an array for existing clients. Metadata lets them
  // continue from a fixed candidate-row offset, even when visibility removes an entire page.
  // Do not disclose hasMore or the candidate count: either would reveal the presence
  // of documents that the case/privilege policy withheld from this member.
  return standardSuccessResponse(visible.filter(Boolean), {
    page: Math.floor(offset / limit) + 1,
    pageSize: limit,
    nextOffset: offset + limit,
  });
  },
);

export const POST = withApi(
  {
    auth: { required: true, minRole: 'member' },
    rlsOrgContext: false,
    entitlement: 'grievance_case_suite',
    // The intake and storage checks reach out to blob storage, so no database transaction is held across them: the
    // reads before the write and the write itself are each their own organization transaction.
    openapi: { tags: ['Documents'], summary: 'Record an uploaded file as a governed document' },
  },
  async ({ request, organizationId, userId }) => {
  if (!organizationId || !userId) {
    throw ApiError.forbidden('Organization context required — select an organization before accessing this resource');
  }

  const body = await request.json();
  const parsed = uploadDocumentSchema.safeParse(body);
  if (!parsed.success) {
    return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid document payload', parsed.error.flatten());
  }

  const actor = { organizationId, userId };
  const caseTarget = await withRLSContext({ organizationId }, async tx => {
    const target = await resolveDocumentCaseLinkIn(tx, actor, parsed.data);
    if (target) await requireDocumentCaseWriteIn(tx, actor, target);
    return target;
  });

  let intakeId: string | null = null;
  let intakeMeta: { mimeType: string; size: number } | null = null;
  let acceptedIntake: DocumentIntake | null = null;
  let scan: MalwareScanResult | null = null;
  let resolvedBlob: { blobPath: string; contentHash: string } | null = null;
  try {
    if (parsed.data.intakeId) {
      const check = await checkIntakeForAcceptance(
        { organizationId, userId, intakeId: parsed.data.intakeId, operation: 'create_document' },
        blobIntakeStorage,
      );
      if (!check.ok) return intakeRefusal(check);
      if (parsed.data.contentHash && parsed.data.contentHash.toLowerCase() !== check.intake.contentHash)
        throw ApiError.conflict('The supplied checksum does not match the uploaded file.');
      if (check.replay) {
        const { acceptedDocumentId, acceptedVersionId } = check.intake;
        if (!acceptedDocumentId || !acceptedVersionId) throw ApiError.conflict('The accepted upload receipt is incomplete.');
        const staff = await hasMinRole('steward');
        const existing = await withRLSContext({ organizationId }, async tx => {
          if (caseTarget) await requireDocumentCaseWriteIn(tx, actor, caseTarget, [acceptedDocumentId]);
          const [version] = await tx.select({ id: documentVersions.id }).from(documentVersions).where(and(
            eq(documentVersions.organizationId, organizationId), eq(documentVersions.id, acceptedVersionId),
            eq(documentVersions.documentId, acceptedDocumentId), eq(documentVersions.storageKey, check.intake.storageKey),
            eq(documentVersions.contentHash, check.intake.contentHash), eq(documentVersions.uploadedBy, userId))).limit(1);
          const links = await tx.select({ type: documentLinks.linkedEntityType, id: documentLinks.linkedEntityId })
            .from(documentLinks).where(and(eq(documentLinks.organizationId, organizationId), eq(documentLinks.documentId, acceptedDocumentId)));
          const sameLinks = parsed.data.linkedEntityType && parsed.data.linkedEntityId
            ? links.length === 1 && links[0].type === parsed.data.linkedEntityType && links[0].id.toLowerCase() === parsed.data.linkedEntityId.toLowerCase()
            : links.length === 0;
          if (!version || !sameLinks) throw ApiError.conflict('The upload was already used for a different document context.');
          const [row] = await tx.select().from(documents).where(and(eq(documents.id, acceptedDocumentId),
            eq(documents.organizationId, organizationId), sql`${documents.deletedAt} IS NULL`)).limit(1);
          if (!row) throw ApiError.notFound('Document');
          if (caseTarget) {
            if (!(await caseDocumentReadAllowedIn(tx, actor, row.id))) throw ApiError.notFound('Document');
          } else {
            const agreementDocuments = parsed.data.linkedEntityType === 'collective_agreement'
              ? await verifiedAgreementDocumentIdsIn(tx, organizationId, [row.id]) : new Set<string>();
            if (!isDocumentVisibleByPolicy(toGovernanceLabel({ privacyLabel: row.privacyLabel ?? undefined }), {
              isOrgMember: true, isPrimaryOwner: false, canViewPrivateDocuments: false, hasExplicitDocumentGrant: false,
              hasCaseAccess: hasDocumentContextAccess({ isStaff: staff, canViewCase: false, hasExplicitGrant: false,
                linkedEntityType: parsed.data.linkedEntityType ?? null, linkedEntityId: parsed.data.linkedEntityId ?? null, verifiedOrganizationTarget: agreementDocuments.has(row.id),
                privacyLabel: row.privacyLabel, uploadedBy: row.uploadedBy, userId }),
            })) throw ApiError.notFound('Document');
          }
          return documentReceipt(row, acceptedVersionId, true);
        });
        return standardSuccessResponse(existing);
      }
      intakeId = check.intake.id;
      acceptedIntake = check.intake;
      intakeMeta = { mimeType: check.intake.mimeType, size: Number(check.intake.sizeBytes) };
      resolvedBlob = {
        blobPath: check.intake.storageKey,
        contentHash: check.intake.contentHash,
      };
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(ErrorCode.SERVICE_UNAVAILABLE, 'The uploaded file could not be verified.');
  }

  if (!resolvedBlob || !acceptedIntake) throw ApiError.conflict('The received upload could not be reconciled.');
  const admittedBlob = resolvedBlob;
  if (acceptedIntake) {
    const size = Number(acceptedIntake.sizeBytes);
    if (size <= 0 || size > (caseTarget ? MAX_CASE_SUBMISSION_BYTES : 50 * 1024 * 1024)) throw ApiError.badRequest('The uploaded file exceeds the document size limit.');
    const bytes = await blobIntakeStorage.read(acceptedIntake.storageKey, size);
    if (bytes.length !== size || createHash('sha256').update(bytes).digest('hex') !== acceptedIntake.contentHash)
      throw ApiError.conflict('The uploaded file changed before acceptance.');
    scan = await scanBufferWithClamAV(bytes);
    if (scan.status !== 'clean') throw new ApiError(scan.status === 'infected' ? ErrorCode.VALIDATION_ERROR : ErrorCode.SERVICE_UNAVAILABLE,
      scan.status === 'infected' ? 'The file was blocked by malware scanning.' : 'Malware scanning is unavailable; no document was accepted.');
  }

  const newDocumentId = randomUUID();
  let created;
  try {
  created = await withRLSContext({ organizationId }, async (tx) => {
    const currentTarget = await resolveDocumentCaseLinkIn(tx, actor, parsed.data);
    if (currentTarget) await requireDocumentCaseWriteIn(tx, actor, currentTarget);
    if (parsed.data.linkedEntityType === 'collective_agreement' && parsed.data.linkedEntityId) {
      await requireAgreementSourceAdministratorIn(tx, { organizationId, userId }, parsed.data.linkedEntityId);
    }
    // A stored file belongs to one document version; one another document already holds cannot be claimed again.
    const inUse = (
      await tx
        .select({ id: documentVersions.id })
        .from(documentVersions)
        .where(and(eq(documentVersions.organizationId, organizationId), eq(documentVersions.storageKey, admittedBlob.blobPath)))
        .limit(1)
    )[0];
    if (inUse) return null;

    const [insertedDocument] = await tx
      .insert(documents)
      .values({
        id: newDocumentId,
        organizationId,
        title: parsed.data.title,
        filename: acceptedIntake?.originalFilename ?? parsed.data.filename,
        name: parsed.data.title,
        fileUrl: `/api/documents/${newDocumentId}/download`,
        fileType: parsed.data.documentType,
        documentType: parsed.data.documentType,
        // From an intake, the server's own record of the file wins over anything the client says about it.
        mimeType: intakeMeta?.mimeType ?? parsed.data.mimeType,
        fileSize: intakeMeta?.size ?? parsed.data.fileSize,
        uploadedBy: userId,
        privacyLabel: parsed.data.privacyLabel,
        containsPii: parsed.data.containsPii ?? false,
        containsMedicalSensitive: parsed.data.containsMedicalSensitive ?? false,
        containsLegalPrivilege: parsed.data.containsLegalPrivilege ?? false,
        memberPii: parsed.data.memberPii ?? false,
        medicalSensitive: parsed.data.medicalSensitive ?? false,
        disciplinarySensitive: parsed.data.disciplinarySensitive ?? false,
        ...(acceptedIntake && scan ? { metadata: { byteAdmission: {
          intakeId: acceptedIntake.id, contentHash: acceptedIntake.contentHash,
          sizeBytes: Number(acceptedIntake.sizeBytes), mimeType: acceptedIntake.mimeType, scan,
        } } } : {}),
      })
      .returning();

    const [firstVersion] = await tx
      .insert(documentVersions)
      .values({
        organizationId,
        documentId: insertedDocument.id,
        versionNo: 1,
        storageKey: admittedBlob.blobPath,
        contentHash: admittedBlob.contentHash,
        uploadedBy: userId,
        ...(acceptedIntake && scan ? { metadata: { byteAdmission: {
          intakeId: acceptedIntake.id, contentHash: acceptedIntake.contentHash,
          sizeBytes: Number(acceptedIntake.sizeBytes), mimeType: acceptedIntake.mimeType, scan,
        } } } : {}),
      })
      .returning({ id: documentVersions.id });

    // Taking the intake and creating the document are one transaction: a lost race or a refused audit undoes both.
    if (intakeId) await bindIntakeInTx(tx, { organizationId, userId, intakeId, documentId: insertedDocument.id, versionId: firstVersion.id });

    if (parsed.data.linkedEntityType && parsed.data.linkedEntityId) {
      await tx.insert(documentLinks).values({
        organizationId,
        documentId: insertedDocument.id,
        linkedEntityType: parsed.data.linkedEntityType,
        linkedEntityId: parsed.data.linkedEntityId,
        linkedBy: userId,
      });
    }

    // The document, its version, its link and the audit record commit together.
    await persistAtomicAudit(tx, {
      organizationId,
      userId,
      action: 'document.upload',
      resourceType: 'documents',
      resourceId: insertedDocument.id,
      details: {
        privacyLabel: insertedDocument.privacyLabel,
        documentType: insertedDocument.documentType,
        ...(parsed.data.linkedEntityType && parsed.data.linkedEntityId
          ? { linkedEntityType: parsed.data.linkedEntityType, linkedEntityId: parsed.data.linkedEntityId }
          : {}),
      },
    });

    return documentReceipt(insertedDocument, firstVersion.id, false);
  });
  } catch (error) {
    if (error instanceof IntakeConflictError) return standardErrorResponse(ErrorCode.CONFLICT, 'The intake is no longer open');
    throw error;
  }

  if (!created) {
    return standardErrorResponse(ErrorCode.CONFLICT, 'That stored file is already attached to a document version');
  }

  return standardSuccessResponse(created);
  },
);
