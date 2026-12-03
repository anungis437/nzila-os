/**
 * Case evidence route — list, upload, and delete attachments bound to a case.
 */
import { withApi } from '@/lib/api/with-api';
import { ApiError } from '@/lib/api/errors';
import { sql } from 'drizzle-orm';
import { getCaseActor, findReadableCase, requireKernelCaseAction, type CaseKernelAction } from '@/lib/cases/case-authorization';
import { withRLSContext } from '@/lib/db/with-rls-context';
import { putBlob, deleteBlob } from '@/lib/blob-client';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';
import type { CanonicalAuditEntry } from '@/lib/audit/canonical-audit-chain';
import { isMalwareScanError } from '@/lib/security/clamav';
import { AcceptCaseSubmission } from '@/lib/documents/case-submission-contract';
import { acceptCaseSubmissionIntake } from '@/lib/documents/case-submission';
import { loadProcedureParentIn } from '@/lib/procedural-rules/case-source';
import { getDocumentMutabilityBlockReason } from '@/lib/services/document-retention-guard';

interface AttachmentMetadata {
  url: string;
  pathname?: string;
  fileName: string;
  fileSize: number;
  fileType: string;
  uploadedAt: string;
  uploadedBy: string;
  malwareScan?: {
    status: 'clean' | 'infected' | 'unavailable';
    scannedAt: string;
    engine: 'clamav';
    signature?: string;
    reason?: string;
  };
  metadata?: Record<string, unknown>;
}

interface CaseRecord {
  claimId: string;
  claimNumber: string | null;
  attachments?: any;
  metadata?: any;
}

const MAX_FILE_SIZE = 10 * 1024 * 1024;

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'text/plain',
  'text/csv',
  'image/jpeg',
  'image/png',
  'image/webp',
]);

function normalizeAttachments(value: any): AttachmentMetadata[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((item): item is AttachmentMetadata => {
    return typeof item === 'object' && item !== null && 'url' in item && 'fileName' in item;
  });
}

function sanitizeFilename(fileName: string): string {
  return fileName.replace(/[^a-zA-Z0-9._-]/g, '-');
}

/** Resolves the case and decides `action` on it through the authority kernel, in one transaction. */
async function resolveCaseRecord(caseId: string, organizationId: string | null, userId: string | null, action: CaseKernelAction): Promise<CaseRecord> {
  const actor = await getCaseActor();
  if (actor.userId !== userId || actor.organizationId !== organizationId) throw ApiError.forbidden();

  const row = await withRLSContext(async (tx) => {
    const readable = await findReadableCase(tx, actor, caseId, false, action);
    if (!readable) return undefined;
    const rows = await tx.execute(sql`
      SELECT c.claim_id AS "claimId", c.claim_number AS "claimNumber", c.attachments, c.metadata
      FROM claims c
      WHERE c.claim_id = ${readable.claimId}::uuid AND c.organization_id = ${actor.organizationId}::uuid
      LIMIT 1
    `);
    return rows[0] as any as CaseRecord | undefined;
  });
  if (!row) {
    throw ApiError.notFound('Case', caseId);
  }

  return row;
}

type AttachmentChange = { kind: 'append'; attachment: AttachmentMetadata } | { kind: 'remove'; url: string };

/** Reauthorize after external upload and mutate the current locked array. A stale pre-upload
 * snapshot grants no permission and cannot overwrite a concurrent append or retention decision.
 */
async function persistAttachmentChange(claimId: string, change: AttachmentChange, audit: CanonicalAuditEntry): Promise<AttachmentMetadata> {
  const actor = await getCaseActor();
  if (actor.userId !== audit.userId || actor.organizationId !== audit.organizationId) throw ApiError.forbidden();
  return withRLSContext(async tx => {
    const action = change.kind === 'append' ? 'case:upload_evidence' : 'case:modify_document';
    // Take the existing principal/case authority locks before the physical claim row lock.
    await requireKernelCaseAction(tx, actor, claimId, action);
    const readable = await findReadableCase(tx, actor, claimId, true, action);
    if (!readable || readable.claimId !== claimId) throw ApiError.notFound('Case');
    const parent = await loadProcedureParentIn(tx, actor.organizationId, claimId, 'claim', true);
    if (parent.governedFormalMirror) throw ApiError.conflict('This primary phase continues in a formal grievance and its evidence is retained as recorded.');
    const rows = await tx.execute(sql`SELECT attachments,metadata FROM claims
      WHERE claim_id=${claimId}::uuid AND organization_id=${actor.organizationId}::uuid FOR UPDATE`);
    const current = rows[0] as { attachments: unknown; metadata: unknown } | undefined;
    if (!current) throw ApiError.notFound('Case');
    const attachments = normalizeAttachments(current.attachments);
    const attachment = change.kind === 'append' ? change.attachment : attachments.find(item => item.url === change.url);
    if (!attachment) throw ApiError.notFound('Attachment');
    if (change.kind === 'remove') {
      if ('documentId' in attachment) throw ApiError.conflict('Admitted document originals are retained; use the governed document workflow.');
      const reason = getDocumentMutabilityBlockReason({ metadata: current.metadata })
        ?? getDocumentMutabilityBlockReason({ metadata: attachment.metadata });
      if (reason) throw ApiError.badRequest(reason);
    }
    const next = change.kind === 'append' ? [...attachments, attachment] : attachments.filter(item => item.url !== change.url);
    await tx.execute(sql`UPDATE claims SET attachments=${JSON.stringify(next)}::jsonb,updated_at=NOW()
      WHERE claim_id=${claimId}::uuid AND organization_id=${actor.organizationId}::uuid`);
    await persistAtomicAudit(tx, { ...audit, details: { ...audit.details, fileName: attachment.fileName } });
    return attachment;
  });
}

export const dynamic = 'force-dynamic';

export const GET = withApi(
  {
    auth: { required: true, minRole: 'member' },
    openapi: {
      tags: ['Cases'],
      summary: 'List case evidence',
      description: 'Returns the attachments array from the claim.',
    },
  },
  async ({ params, organizationId, userId }) => {
    const claim = await resolveCaseRecord(params.caseId, organizationId, userId, 'case:read_internal');
    const attachments = normalizeAttachments(claim.attachments);
    return attachments;
  },
);

export const POST = withApi(
  {
    auth: { required: true, minRole: 'member' },
    openapi: {
      tags: ['Cases'],
      summary: 'Upload case evidence',
      description: 'Uploads a file and appends attachment metadata to the case.',
    },
  },
  async ({ params, organizationId, userId, request }) => {
    if (!userId) {
      throw ApiError.unauthorized();
    }

    if ((request.headers.get('content-type') ?? '').toLowerCase().startsWith('application/json')) {
      const parsed = AcceptCaseSubmission.safeParse(await request.json());
      if (!parsed.success) throw ApiError.badRequest('Only a server-issued intake identifier may be accepted');
      const actor = await getCaseActor();
      if (actor.userId !== userId || actor.organizationId !== organizationId) throw ApiError.forbidden();
      return acceptCaseSubmissionIntake(actor, params.caseId, parsed.data.intakeId);
    }

    // Decided before the upload body is read.
    const claim = await resolveCaseRecord(params.caseId, organizationId, userId, 'case:upload_evidence');
    const fileForm = await request.formData();
    const file = fileForm.get('file');

    if (!(file instanceof File)) {
      throw ApiError.badRequest('A file is required');
    }

    if (file.size > MAX_FILE_SIZE) {
      throw ApiError.badRequest('File size exceeds 10MB limit');
    }

    if (!ALLOWED_MIME_TYPES.has(file.type)) {
      throw ApiError.badRequest(`File type ${file.type || 'unknown'} is not allowed`);
    }

    let blob;
    try {
      blob = await putBlob(
        `cases/${claim.claimId}/${Date.now()}-${sanitizeFilename(file.name)}`,
        file,
        { addRandomSuffix: true },
      );
    } catch (error) {
      if (isMalwareScanError(error)) {
        if (error.result.status === 'infected') {
          throw ApiError.badRequest('File blocked by malware scan', {
            scanStatus: error.result.status,
            signature: error.result.signature,
          });
        }

        throw ApiError.externalService('ClamAV', 'Scanner unavailable. Upload blocked by policy');
      }
      throw error;
    }

    const attachment: AttachmentMetadata = {
      url: blob.url,
      pathname: blob.pathname,
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type,
      uploadedAt: new Date().toISOString(),
      uploadedBy: userId,
      malwareScan: blob.malwareScan,
    };

    await persistAttachmentChange(claim.claimId, { kind: 'append', attachment }, {
      organizationId: organizationId ?? '',
      userId,
      action: 'case.attachment_uploaded',
      resourceType: 'claims',
      resourceId: claim.claimId,
      details: {
        fileName: attachment.fileName,
        fileType: attachment.fileType,
        fileSize: attachment.fileSize,
        attachmentUrl: attachment.url,
        scanStatus: attachment.malwareScan?.status,
        scanSignature: attachment.malwareScan?.signature,
      },
    });

    return { attachment };
  },
);

export const DELETE = withApi(
  {
    auth: { required: true, minRole: 'member' },
    openapi: {
      tags: ['Cases'],
      summary: 'Delete case evidence',
      description: 'Deletes an attachment and removes it from the case metadata.',
    },
  },
  async ({ params, organizationId, userId, request }) => {
    if (!userId) {
      throw ApiError.unauthorized();
    }

    const claim = await resolveCaseRecord(params.caseId, organizationId, userId, 'case:modify_document');
    const fileUrl = request.nextUrl.searchParams.get('fileUrl');
    if (!fileUrl) {
      throw ApiError.badRequest('fileUrl query parameter is required');
    }

    const removed = await persistAttachmentChange(claim.claimId, { kind: 'remove', url: fileUrl }, {
      organizationId: organizationId ?? '', userId, action: 'case.attachment_deleted',
      resourceType: 'claims', resourceId: claim.claimId, details: { attachmentUrl: fileUrl },
    });

    // The stored object goes only after the record and its audit have committed.
    await deleteBlob(removed.pathname || removed.url);

    return { deleted: true };
  },
);
