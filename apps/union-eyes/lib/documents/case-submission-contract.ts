import { z } from 'zod'
export const MEMBER_SUBMISSION_MATTER = 'primary_case_member_submission_v1'
export const STAFF_EVIDENCE_MATTER = 'primary_case_staff_evidence_v1'
export const CASE_SUBMISSION_MIME_TYPES = ['application/pdf', 'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'text/plain', 'text/csv', 'image/jpeg', 'image/png', 'image/webp'] as const
export const MAX_CASE_SUBMISSION_BYTES = 10 * 1024 * 1024
export const CASE_SUBMISSION_PURPOSE = 'ue_case_evidence_admission_v1'
export const CaseSubmissionMode = z.enum(['member_submission', 'staff_evidence'])
export type CaseSubmissionMode = z.infer<typeof CaseSubmissionMode>
const digest = z.string().regex(/^[a-f0-9]{64}$/)
export const CleanCaseSubmissionScan = z.object({ status: z.literal('clean'), engine: z.literal('clamav'), scannedAt: z.string().datetime({ offset: true }) }).strict()
export const CaseSubmissionAdmission = z.object({
  purpose: z.literal(CASE_SUBMISSION_PURPOSE), version: z.literal(1), mode: CaseSubmissionMode,
  intakeId: z.string().uuid(), caseKind: z.literal('claim'), caseId: z.string().uuid(),
  documentId: z.string().uuid(), versionId: z.string().uuid(), principalUserId: z.string().min(1).max(255),
  contentHash: digest, storageKeyDigest: digest, sizeBytes: z.number().int().positive().max(MAX_CASE_SUBMISSION_BYTES),
  mimeType: z.string().min(1).max(255), scan: CleanCaseSubmissionScan,
}).strict()
export const AcceptCaseSubmission = z.object({ intakeId: z.string().uuid() }).strict()
export const CaseSubmissionAttachment = z.object({
  url: z.string(), documentId: z.string().uuid(), versionId: z.string().uuid(), retained: z.literal(true),
  fileName: z.string().min(1).max(255), fileSize: z.number().int().positive(), fileType: z.string().min(1),
  uploadedAt: z.string().datetime({ offset: true }), uploadedBy: z.string().min(1).max(255), malwareScan: CleanCaseSubmissionScan,
}).strict().refine(value => value.url === `/api/documents/${value.documentId}/download`, 'A canonical document download reference is required')
export type CaseSubmissionAttachment = z.infer<typeof CaseSubmissionAttachment>
export const CaseSubmissionAnswer = z.object({ success: z.literal(true), data: z.object({ attachment: CaseSubmissionAttachment, replay: z.boolean().optional() }).strict() }).passthrough()
export const CaseSubmissionIntakeAnswer = z.object({ success: z.literal(true), data: z.object({
  intakeId: z.string().uuid(), status: z.literal('open'), operation: z.literal('create_document'), targetDocumentId: z.null(),
  filename: z.string(), mimeType: z.string(), size: z.number().int().positive(), checksum: digest,
  createdAt: z.string().datetime({ offset: true }), expiresAt: z.string().datetime({ offset: true }),
  acceptedDocumentId: z.null(), acceptedVersionId: z.null(),
}).strict() }).passthrough()
export const matterForCaseSubmission = (mode: CaseSubmissionMode) => mode === 'member_submission' ? MEMBER_SUBMISSION_MATTER : STAFF_EVIDENCE_MATTER
