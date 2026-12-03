/** Imported files enter the existing intake/version lifecycle; a digest-only reference is never admitted content. */
import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { DocumentIntake } from '@/db/schema/documents-schema';
import { withRLSContext, type RLSTx } from '@/lib/db/with-rls-context';
import type { IntakeStorage } from '@/lib/documents/intake-lifecycle';
import { scanBufferWithClamAV, type MalwareScanResult } from '@/lib/security/clamav';
import { persistAtomicAudit } from '@/lib/audit/atomic-audit';

import { admissionRows, sourceAdmissionExists } from './document-admission-contract';
export { importedVersionContentAdmitted } from './document-admission-contract';

export type ImportedAdmissionCode = 'EVIDENCE_MISSING' | 'INTAKE_REQUIRED' | 'INTAKE_MISMATCH' | 'SOURCE_DIGEST_REQUIRED'
  | 'SOURCE_CONTENT_REJECTED' | 'SOURCE_DIGEST_MISMATCH' | 'STORAGE_CHANGED' | 'SCAN_REJECTED' | 'SCAN_UNAVAILABLE' | 'ADMISSION_CHANGED';

export class ImportedAdmissionError extends Error {
  constructor(readonly code: ImportedAdmissionCode) { super(code); this.name = 'ImportedAdmissionError'; }
}

interface EvidenceRow {
  id: string; source_declared_digest: string | null; verification_state: string; verified_digest: string | null;
  scan_state: string; admitted: boolean;
}

export interface ImportedVersionAdmission {
  readonly organizationId: string;
  readonly documentId: string;
  readonly actorId: string;
  readonly evidenceId: string;
  readonly sourceDigest: string;
  readonly contentHash: string;
  readonly byteSize: number;
  readonly intakeId: string;
  readonly firstAdmission: boolean;
  readonly scan: MalwareScanResult & { status: 'clean' };
}

/** Called only after the existing document/case modification and retention decisions, outside the write transaction. */
export async function prepareImportedVersionAdmission(input: {
  organizationId: string; documentId: string; actorId: string; intake: DocumentIntake | null;
}, storage: IntakeStorage): Promise<ImportedVersionAdmission> {
  const [evidence] = await withRLSContext({ organizationId: input.organizationId }, async (tx) => admissionRows<EvidenceRow>(await tx.execute(sql`
    SELECT e.id::text, e.source_declared_digest, e.verification_state, e.verified_digest, e.scan_state,
      (e.verification_state = 'digest_verified' AND e.scan_state = 'clean' AND ${sourceAdmissionExists}) AS admitted
    FROM ue_imported_document_evidence e
    WHERE e.organization_id = ${input.organizationId}::uuid AND e.document_id = ${input.documentId}::uuid`)));
  if (!evidence) throw new ImportedAdmissionError('EVIDENCE_MISSING');
  if (!evidence.source_declared_digest) throw new ImportedAdmissionError('SOURCE_DIGEST_REQUIRED');
  if (evidence.verification_state === 'digest_mismatch' || evidence.scan_state === 'infected') throw new ImportedAdmissionError('SOURCE_CONTENT_REJECTED');
  const intake = input.intake;
  if (!intake) throw new ImportedAdmissionError('INTAKE_REQUIRED');
  if (intake.organizationId !== input.organizationId || intake.principalUserId !== input.actorId || intake.targetDocumentId !== input.documentId
    || intake.operation !== 'append_version' || intake.status !== 'open') throw new ImportedAdmissionError('INTAKE_MISMATCH');
  const bytes = await storage.read(intake.storageKey, Number(intake.sizeBytes));
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (bytes.length !== Number(intake.sizeBytes) || hash !== intake.contentHash) throw new ImportedAdmissionError('STORAGE_CHANGED');
  if (!evidence.admitted && hash !== evidence.source_declared_digest) throw new ImportedAdmissionError('SOURCE_DIGEST_MISMATCH');
  // This never honours upload fail-open switches: only an actual clean scanner result admits imported content.
  const scan = await scanBufferWithClamAV(bytes);
  if (scan.status === 'infected') throw new ImportedAdmissionError('SCAN_REJECTED');
  if (scan.status !== 'clean') throw new ImportedAdmissionError('SCAN_UNAVAILABLE');
  return {
    organizationId: input.organizationId, documentId: input.documentId, actorId: input.actorId,
    evidenceId: evidence.id, sourceDigest: evidence.source_declared_digest, contentHash: hash, byteSize: bytes.length,
    intakeId: intake.id, firstAdmission: !evidence.admitted, scan: { ...scan, status: 'clean' },
  };
}

export function importedVersionMetadata(plan: ImportedVersionAdmission) {
  return { importAdmission: { evidenceId: plan.evidenceId, intakeId: plan.intakeId, scanStatus: plan.scan.status,
    scanEngine: plan.scan.engine, scannedAt: plan.scan.scannedAt, sourceDigestMatched: plan.contentHash === plan.sourceDigest }, sizeBytes: plan.byteSize };
}

/** Version, intake binding, source evidence and mandatory audit are one transaction. Original verification is preserved. */
export async function commitImportedVersionAdmission(tx: RLSTx, plan: ImportedVersionAdmission, versionId: string): Promise<void> {
  const [current] = admissionRows<EvidenceRow>(await tx.execute(sql`
    SELECT e.id::text, e.source_declared_digest, e.verification_state, e.verified_digest, e.scan_state,
      (e.verification_state = 'digest_verified' AND e.scan_state = 'clean' AND ${sourceAdmissionExists}) AS admitted
    FROM ue_imported_document_evidence e
    WHERE e.organization_id = ${plan.organizationId}::uuid AND e.document_id = ${plan.documentId}::uuid FOR UPDATE`));
  if (!current || current.id !== plan.evidenceId || current.source_declared_digest !== plan.sourceDigest
    || current.verification_state === 'digest_mismatch' || current.scan_state === 'infected'
    || (plan.firstAdmission && current.scan_state !== 'not_scanned') || (!plan.firstAdmission && !current.admitted)) {
    throw new ImportedAdmissionError('ADMISSION_CHANGED');
  }
  const [bound] = admissionRows<{ id: string }>(await tx.execute(sql`
    SELECT v.id::text FROM document_versions v JOIN document_intakes i
      ON i.accepted_version_id = v.id AND i.accepted_document_id = v.document_id AND i.organization_id = v.organization_id
    WHERE v.id = ${versionId}::uuid AND v.document_id = ${plan.documentId}::uuid AND v.organization_id = ${plan.organizationId}::uuid
      AND v.content_hash = ${plan.contentHash} AND i.id = ${plan.intakeId}::uuid AND i.status = 'accepted'
      AND i.principal_user_id = ${plan.actorId} AND i.target_document_id = v.document_id AND i.operation = 'append_version'
      AND i.content_hash = v.content_hash AND i.storage_key = v.storage_key
      AND v.metadata->'importAdmission'->>'evidenceId' = ${plan.evidenceId}`));
  if (!bound) throw new ImportedAdmissionError('ADMISSION_CHANGED');
  if (plan.firstAdmission) {
    if (plan.contentHash !== plan.sourceDigest) throw new ImportedAdmissionError('SOURCE_DIGEST_MISMATCH');
    // The verification guard preserves a previous digest-only decision's timestamp/author; fill it only when absent.
    await tx.execute(sql`UPDATE ue_imported_document_evidence SET
      verification_state = 'digest_verified', scan_state = 'clean',
      verified_digest = CASE WHEN verification_state = 'reference_only' THEN ${plan.contentHash} ELSE verified_digest END,
      byte_size = CASE WHEN verification_state = 'reference_only' THEN ${plan.byteSize} ELSE byte_size END,
      verified_at = CASE WHEN verification_state = 'reference_only' THEN now() ELSE verified_at END,
      verified_by = CASE WHEN verification_state = 'reference_only' THEN ${plan.actorId} ELSE verified_by END
      WHERE organization_id = ${plan.organizationId}::uuid AND id = ${plan.evidenceId}::uuid`);
  }
  await persistAtomicAudit(tx, {
    organizationId: plan.organizationId, action: 'ingestion.document_content.admitted', resourceType: 'document',
    resourceId: plan.documentId, userId: plan.actorId,
    details: { evidenceId: plan.evidenceId, versionId, intakeId: plan.intakeId, contentHash: plan.contentHash,
      byteSize: plan.byteSize, scanEngine: plan.scan.engine, scannedAt: plan.scan.scannedAt, firstAdmission: plan.firstAdmission,
      sourceDigestMatched: plan.contentHash === plan.sourceDigest },
  });
}

