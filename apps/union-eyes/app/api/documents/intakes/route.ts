/**
 * POST /api/documents/intakes   multipart: file, operation ('create_document' | 'append_version'), targetDocumentId?
 *
 * Opens a temporary intake. The server stores the file under a key it issues, computes the checksum, and answers with
 * an intake id and the facts it recorded. The storage key is never returned and never accepted: the intake id is the
 * only handle, and it is consumed by creating a document or version (POST /api/documents/repository with intakeId, or
 * POST /api/documents/repository/[id]/versions with intakeId) before it expires. Unused intakes expire and their
 * objects are deleted.
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withApi } from '@/lib/api/with-api';
import { ApiError } from '@/lib/api/errors';
import { MAX_CASE_SUBMISSION_BYTES, CASE_SUBMISSION_MIME_TYPES } from '@/lib/documents/case-submission-contract';
import { openCaseSubmissionIntake } from '@/lib/documents/case-submission';
import { openFormalCaseDocumentIntake } from '@/lib/documents/formal-case-document';
import { requireEntitlement } from '@/services/platform-economics/entitlement-guard';
import { ErrorCode, standardErrorResponse } from '@/lib/api/standardized-responses';
import { hasMinRole } from '@/lib/api-auth-guard';
import { checkRateLimit, RATE_LIMITS, createRateLimitHeaders } from '@/lib/rate-limiter';
import { isMalwareScanError } from '@/lib/security/clamav';
import { OCR_MIME_TYPES, OCR_MAX_BYTES } from '@/lib/documents/ocr-intake';
import { openIntake } from '@/lib/documents/intake-lifecycle';
import { blobIntakeStorage } from '@/lib/documents/intake-storage';
import { loadDocumentAuthorityContext } from '@/lib/documents/ocr-authority';
import { decideTranscriptAccess } from '@/lib/documents/transcripts';
import { withRLSContext } from '@/lib/db/with-rls-context';

export const dynamic = 'force-dynamic';

const fieldsSchema = z.object({
  operation: z.enum(['create_document', 'append_version']),
  targetDocumentId: z.guid().optional(),
});

export const POST = withApi({ auth: { required: true, minRole: 'member' }, rlsOrgContext: false,
  openapi: { tags: ['Documents'], summary: 'Stage a scanned, server-owned document intake' } }, async ({ request, organizationId, userId }) => {
  if (!organizationId || !userId) throw ApiError.forbidden();
  await requireEntitlement(organizationId, 'grievance_case_suite');
  if (!(await hasMinRole('member'))) return standardErrorResponse(ErrorCode.FORBIDDEN, 'Unauthorized');

  const rate = await checkRateLimit(`doc-upload:${userId}`, RATE_LIMITS.DOCUMENT_UPLOAD);
  if (!rate.allowed) {
    return NextResponse.json({ error: 'Rate limit exceeded', resetIn: rate.resetIn }, { status: 429, headers: createRateLimitHeaders(rate) });
  }

  const form = await request.formData().catch(() => null);
  const file = form?.get('file');
  if (!form || !(file instanceof File)) return standardErrorResponse(ErrorCode.MISSING_REQUIRED_FIELD, 'File is required');
  const caseField = form.get('caseId');
  const grievanceField = form.get('grievanceId');
  if (caseField !== null && grievanceField !== null) return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Select one case namespace');
  const caseTargetField = caseField ?? grievanceField;
  const targetFieldName = caseField !== null ? 'caseId' : 'grievanceId';
  if (caseTargetField !== null && (form.getAll('file').length !== 1 || form.getAll(targetFieldName).length !== 1 || form.getAll('operation').length > 1 || file.size > MAX_CASE_SUBMISSION_BYTES || !(CASE_SUBMISSION_MIME_TYPES as readonly string[]).includes(file.type) || (form.get('operation') ?? 'create_document') !== 'create_document'
    || [...form.keys()].some(key => !['file', 'operation', targetFieldName].includes(key))))
    return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'A case submission accepts only its file and public case identifier');
  const fields = fieldsSchema.safeParse({
    operation: form.get('operation') ?? 'create_document',
    targetDocumentId: form.get('targetDocumentId') || undefined,
  });
  if (!fields.success || (fields.data.operation === 'append_version') !== Boolean(fields.data.targetDocumentId)) {
    return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid intake request');
  }
  if (file.size <= 0 || file.size > OCR_MAX_BYTES) return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'File size is not allowed');
  if (!(OCR_MIME_TYPES as readonly string[]).includes(file.type)) return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'File type is not allowed');

  // An intake that will become a new version of a document is only opened by someone who could modify that document.
  if (fields.data.targetDocumentId) {
    const targetDocumentId = fields.data.targetDocumentId;
    const target = await withRLSContext({ organizationId }, (tx) =>
      loadDocumentAuthorityContext(tx, { organizationId, userId, documentId: targetDocumentId }),
    );
    if (!target || !decideTranscriptAccess(target, userId).canWrite) return standardErrorResponse(ErrorCode.NOT_FOUND, 'Document not found');
  }

  if (caseTargetField !== null) {
    const parsedCase = z.string().uuid().safeParse(caseTargetField);
    if (!parsedCase.success || fields.data.operation !== 'create_document' || fields.data.targetDocumentId
      || [...form.keys()].some(key => !['file', 'operation', targetFieldName].includes(key)))
      return standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'A case submission accepts only a file and its public case identifier');
    const openCaseIntake = caseField !== null ? openCaseSubmissionIntake : openFormalCaseDocumentIntake;
    const opened = await openCaseIntake({ organizationId, userId }, parsedCase.data,
      { filename: file.name, mimeType: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
    if (!opened.ok) {
      if (opened.kind === 'upload_failed' && isMalwareScanError(opened.error)) return opened.error.result.status === 'infected'
        ? standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'File blocked by malware scan')
        : standardErrorResponse(ErrorCode.SERVICE_UNAVAILABLE, 'Malware scanner unavailable; upload blocked by policy');
      return standardErrorResponse(ErrorCode.EXTERNAL_SERVICE_ERROR, 'The file could not be staged; no document was accepted');
    }
    return NextResponse.json({ success: true, data: opened.intake }, { status: 201 });
  }

  const opened = await openIntake(
    {
      organizationId,
      userId,
      operation: fields.data.operation,
      targetDocumentId: fields.data.targetDocumentId ?? null,
      filename: file.name,
      mimeType: file.type,
      bytes: Buffer.from(await file.arrayBuffer()),
    },
    blobIntakeStorage,
  );
  if (!opened.ok) {
    if (opened.kind === 'upload_failed' && isMalwareScanError(opened.error)) {
      return opened.error.result.status === 'infected'
        ? standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'File blocked by malware scan')
        : standardErrorResponse(ErrorCode.SERVICE_UNAVAILABLE, 'Malware scanner unavailable; upload blocked by policy');
    }
    return opened.kind === 'invalid'
      ? standardErrorResponse(ErrorCode.VALIDATION_ERROR, 'Invalid intake request')
      : standardErrorResponse(ErrorCode.EXTERNAL_SERVICE_ERROR, 'The file could not be stored');
  }
  return NextResponse.json({ success: true, data: opened.intake }, { status: 201 });
});
