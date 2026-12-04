import { createHash } from 'node:crypto';
import { z } from 'zod';
import { and, desc, eq, sql } from 'drizzle-orm';
import { withApi, ApiError } from '@/lib/api/framework';
import { standardErrorResponse, standardSuccessResponse, ErrorCode } from '@/lib/api/standardized-responses';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import { documents, documentVersions } from '@/db/schema/documents-schema';
import { bindIntakeInTx, checkIntakeForAcceptance, IntakeConflictError } from '@/lib/documents/intake-lifecycle';
import { blobIntakeStorage } from '@/lib/documents/intake-storage';
import { intakeRefusal } from '@/lib/documents/intake-acceptance';
import { isDocumentId } from '@/lib/documents/canonical-journey';
import { loadCaseSubmissionSource } from '@/lib/documents/case-submission-source';
import { drizzleExecutor } from '@/lib/authority/store/route-adapter';
import { requireExistingCaseDocumentWriteIn } from '@/lib/documents/case-document-write';
import { MAX_CASE_SUBMISSION_BYTES } from '@/lib/documents/case-submission-contract';
import { scanBufferWithClamAV } from '@/lib/security/clamav';
import { getDocumentMutabilityBlockReason } from '@/lib/services/document-retention-guard';
import { prepareImportedVersionAdmission, commitImportedVersionAdmission, importedVersionMetadata, ImportedAdmissionError } from '@/lib/ingestion/document-admission';
import { allDocumentLinksWellFormed, readDocumentLinks } from '@/lib/documents/document-links';

const appendVersionSchema = z.object({
  intakeId: z.guid(),
  contentHash: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  expectedVersionNo: z.number().int().positive().optional(),
}).strict();

function versionReceipt(version: typeof documentVersions.$inferSelect, replay = false) {
  return { id: version.id, documentId: version.documentId, versionNo: version.versionNo,
    contentHash: version.contentHash, uploadedAt: version.uploadedAt, replay };
}

/** Principal/resource locks and the typed case decision precede document row locking, in this transaction. */
async function authorizedDocumentIn(tx: RLSTx, organizationId: string, userId: string, documentId: string, lock: boolean) {
  const target = await requireExistingCaseDocumentWriteIn(tx, { organizationId, userId }, documentId);
  // An unknown stored link type, or an identifier that is not a clean value, refuses the whole document.
  if (!allDocumentLinksWellFormed(await readDocumentLinks(tx, organizationId, documentId))) throw ApiError.notFound('Document');
  const query = tx.select({ id: documents.id, metadata: documents.metadata, uploadedBy: documents.uploadedBy,
    importBatchId: documents.importBatchId }).from(documents)
    .where(and(eq(documents.id, documentId), eq(documents.organizationId, organizationId), sql`${documents.deletedAt} IS NULL`)).limit(1);
  const [doc] = await (lock ? query.for('update') : query);
  if (!doc || (!target && doc.uploadedBy !== userId)) throw ApiError.notFound('Document');
  const original = target?.kind === 'claim' ? await loadCaseSubmissionSource(drizzleExecutor(tx), organizationId, documentId) : null;
  if (original?.proof.mode === 'member_submission') throw ApiError.conflict('The original member submission is retained; create a separate authorized document instead.');
  const reason = getDocumentMutabilityBlockReason({ metadata: doc.metadata });
  if (reason) throw ApiError.conflict(`Document versioning blocked: ${reason}`);
  return { ...doc, target };
}

export const POST = withApi({
  auth: { required: true }, rlsOrgContext: false, entitlement: 'grievance_case_suite',
  openapi: { tags: ['Documents'], summary: 'Append a version to a document' },
}, async ({ request, params, organizationId, userId }) => {
  if (!organizationId || !userId) throw ApiError.forbidden('Organization context required — select an organization before accessing this resource');
  if (!params.id || !isDocumentId(params.id)) return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid document ID');
  const documentId = params.id;
  const parsed = appendVersionSchema.safeParse(await request.json());
  if (!parsed.success) return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid version payload', parsed.error.flatten());
  const input = parsed.data;
  const doc = await withRLSContext({ organizationId }, tx => authorizedDocumentIn(tx, organizationId, userId, documentId, false));
  const check = await checkIntakeForAcceptance({ organizationId, userId, intakeId: input.intakeId,
    operation: 'append_version', targetDocumentId: documentId }, blobIntakeStorage);
  if (!check.ok) return intakeRefusal(check);
  const intake = check.intake;
  if (input.contentHash && input.contentHash.toLowerCase() !== intake.contentHash) throw ApiError.conflict('The supplied checksum does not match the received file.');
  if (check.replay) return withRLSContext({ organizationId }, async tx => {
    await authorizedDocumentIn(tx, organizationId, userId, documentId, true);
    if (intake.acceptedDocumentId !== documentId || !intake.acceptedVersionId) throw ApiError.conflict('The intake was already used.');
    const [version] = await tx.select().from(documentVersions).where(and(eq(documentVersions.organizationId, organizationId),
      eq(documentVersions.documentId, documentId), eq(documentVersions.id, intake.acceptedVersionId),
      eq(documentVersions.storageKey, intake.storageKey), eq(documentVersions.contentHash, intake.contentHash),
      eq(documentVersions.uploadedBy, userId))).limit(1);
    if (!version) throw ApiError.conflict('The accepted version cannot be reconciled.');
    return standardSuccessResponse(versionReceipt(version, true));
  });
  const maxBytes = doc.target ? MAX_CASE_SUBMISSION_BYTES : 50 * 1024 * 1024;
  if (Number(intake.sizeBytes) <= 0 || Number(intake.sizeBytes) > maxBytes) throw ApiError.badRequest('Unsupported document size.');
  try {
    // Imported content already has a source-digest/byte/scanner admission programme. Preserve that programme
    // and its refusal order; ordinary documents use the same bounded intake-byte checks below.
    const importedAdmission = doc.importBatchId ? await prepareImportedVersionAdmission({ organizationId, documentId, actorId: userId, intake }, blobIntakeStorage) : null;
    let scan = importedAdmission?.scan;
    if (!scan) {
      const bytes = await blobIntakeStorage.read(intake.storageKey, Number(intake.sizeBytes));
      if (bytes.length !== Number(intake.sizeBytes) || createHash('sha256').update(bytes).digest('hex') !== intake.contentHash)
        throw ApiError.conflict('The uploaded file changed.');
      const result = await scanBufferWithClamAV(bytes);
      if (result.status !== 'clean') throw new ApiError(result.status === 'infected' ? ErrorCode.VALIDATION_ERROR : ErrorCode.SERVICE_UNAVAILABLE,
        result.status === 'infected' ? 'The file was blocked by malware scanning.' : 'Malware scanning is unavailable; no version was accepted.');
      scan = { ...result, status: 'clean' };
    }
    const admittedSize = importedAdmission?.byteSize ?? Number(intake.sizeBytes);
    const outcome = await withRLSContext({ organizationId }, async tx => {
      const current = await authorizedDocumentIn(tx, organizationId, userId, documentId, true);
      if (current.importBatchId !== doc.importBatchId) throw ApiError.conflict('The document source changed.');
      const [latest] = await tx.select({ versionNo: documentVersions.versionNo }).from(documentVersions)
        .where(and(eq(documentVersions.organizationId, organizationId), eq(documentVersions.documentId, documentId)))
        .orderBy(desc(documentVersions.versionNo)).limit(1);
      if (input.expectedVersionNo !== undefined && input.expectedVersionNo !== (latest?.versionNo ?? 0))
        return { kind: 'stale' as const, currentVersionNo: latest?.versionNo ?? 0 };
      const [inUse] = await tx.select({ id: documentVersions.id }).from(documentVersions)
        .where(and(eq(documentVersions.organizationId, organizationId), eq(documentVersions.storageKey, intake.storageKey))).limit(1);
      if (inUse) throw ApiError.conflict('That stored file is already attached to a document version');
      const metadata = { ...(importedAdmission ? importedVersionMetadata(importedAdmission) : {}),
        byteAdmission: { intakeId: intake.id, contentHash: intake.contentHash, sizeBytes: admittedSize, mimeType: intake.mimeType, scan } };
      const [created] = await tx.insert(documentVersions).values({ organizationId, documentId, versionNo: (latest?.versionNo ?? 0) + 1,
        storageKey: intake.storageKey, contentHash: intake.contentHash, uploadedBy: userId, metadata }).returning();
      await tx.update(documents).set({ fileUrl: `/api/documents/${documentId}/download`, updatedAt: new Date(),
        blobPath: intake.storageKey, sha256: intake.contentHash, checksum: intake.contentHash, fileSize: admittedSize,
        sizeBytes: admittedSize, mimeType: intake.mimeType, contentType: intake.mimeType })
        .where(and(eq(documents.id, documentId), eq(documents.organizationId, organizationId)));
      await bindIntakeInTx(tx, { organizationId, userId, intakeId: intake.id, documentId, versionId: created.id });
      if (importedAdmission) await commitImportedVersionAdmission(tx, importedAdmission, created.id);
      await persistAtomicAudit(tx, { organizationId, userId, action: 'document.version_append', resourceType: 'documents', resourceId: documentId,
        details: { versionNo: created.versionNo, contentHash: intake.contentHash, intakeId: intake.id } });
      return { kind: 'created' as const, version: created };
    });
    return outcome.kind === 'created' ? standardSuccessResponse(versionReceipt(outcome.version))
      : standardErrorResponse(ErrorCode.CONFLICT, 'The document changed since this version was prepared', { currentVersionNo: outcome.currentVersionNo });
  } catch (error) {
    if (error instanceof IntakeConflictError) return standardErrorResponse(ErrorCode.CONFLICT, 'The intake is no longer open');
    if (error instanceof ImportedAdmissionError) return standardErrorResponse(error.code === 'SCAN_UNAVAILABLE' ? ErrorCode.SERVICE_UNAVAILABLE
      : error.code === 'INTAKE_REQUIRED' || error.code === 'SCAN_REJECTED' ? ErrorCode.VALIDATION_ERROR : ErrorCode.CONFLICT,
    `Imported content admission refused: ${error.code}`);
    throw error;
  }
});
