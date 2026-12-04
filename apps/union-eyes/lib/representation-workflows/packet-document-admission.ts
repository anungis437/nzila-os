/** One immutable-version admission decision for packet selection and consumption. This pure check grants no
 * case, classification, recipient or storage authority; callers supply genuine rows under their existing gates. */
import type { CaseSubmissionSource } from '@/lib/documents/case-submission-source'
import { MEMBER_SUBMISSION_MATTER, STAFF_EVIDENCE_MATTER } from '@/lib/documents/case-submission-contract'
export interface PacketDocumentVersion { id: string; versionNo: number; storageKey: string; contentHash: string }
export interface PacketAcceptedIntake {
  id: string; organizationId: string; acceptedDocumentId: string; acceptedVersionId: string;
  status: string; objectState: string; contentHash: string; storageKey: string; matterType: string | null;
  operation: string; targetDocumentId: string | null; sizeBytes: number; mimeType: string;
}
export type PacketDocumentAdmission = 'member_submission' | 'staff_evidence' | 'imported' | 'accepted_intake'
export function selectPacketDocumentAdmission(input: {
  organizationId: string; caseId: string; typedCaseKind: 'claim' | 'grievance'; documentId: string;
  version: PacketDocumentVersion; importBatchId: string | null; originalSubmission: CaseSubmissionSource | null;
  acceptedIntakes: readonly PacketAcceptedIntake[]; importedVersionAdmitted: boolean;
}): { admission: PacketDocumentAdmission; ownSubmissionPrincipal: string | null; intake: PacketAcceptedIntake } | null {
  const { version, originalSubmission: origin } = input
  if (!Number.isSafeInteger(version.versionNo) || version.versionNo < 1 || !/^[a-f0-9]{64}$/.test(version.contentHash)
    || !version.storageKey.startsWith(`documents/${input.organizationId}/intake/`) || input.acceptedIntakes.length !== 1) return null
  const intake = input.acceptedIntakes[0]
  if (intake.organizationId !== input.organizationId || intake.acceptedDocumentId !== input.documentId
    || intake.acceptedVersionId !== version.id || intake.status !== 'accepted' || intake.objectState !== 'attached'
    || intake.contentHash !== version.contentHash || intake.storageKey !== version.storageKey
    || !Number.isSafeInteger(intake.sizeBytes) || intake.sizeBytes <= 0 || !intake.mimeType) return null
  const append = intake.operation === 'append_version' && intake.targetDocumentId === input.documentId
  const create = intake.operation === 'create_document' && intake.targetDocumentId === null && version.versionNo === 1
  if (!append && !create) return null
  const reserved = intake.matterType === MEMBER_SUBMISSION_MATTER || intake.matterType === STAFF_EVIDENCE_MATTER
  if (origin) {
    if (input.importBatchId || input.typedCaseKind !== 'claim' || origin.caseId !== input.caseId
      || origin.proof.documentId !== input.documentId) return null
    const original = origin.proof.versionId === version.id && origin.contentHash === version.contentHash
      && origin.storageKey === version.storageKey && origin.intakeId === intake.id && version.versionNo === 1
    if (original) {
      if (!create || intake.matterType !== (origin.proof.mode === 'member_submission' ? MEMBER_SUBMISSION_MATTER : STAFF_EVIDENCE_MATTER)) return null
      return {admission: origin.proof.mode, ownSubmissionPrincipal: origin.proof.mode === 'member_submission' ? origin.principalUserId : null, intake}
    }
    // Member originals remain immutable. A staff append needs its OWN accepted version tuple, never the v1 proof.
    if (origin.proof.mode !== 'staff_evidence' || version.versionNo <= 1 || !append || reserved) return null
    return {admission: 'accepted_intake', ownSubmissionPrincipal: null, intake}
  }
  if (reserved) return null
  if (input.importBatchId) return input.importedVersionAdmitted && append
    ? {admission: 'imported', ownSubmissionPrincipal: null, intake} : null
  return {admission: 'accepted_intake', ownSubmissionPrincipal: null, intake}
}
