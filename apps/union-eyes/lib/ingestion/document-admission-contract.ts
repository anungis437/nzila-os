/** Shared SQL proof of imported content admission; no scanner, storage or ambient database is opened here. */
import { sql } from 'drizzle-orm';
import type { RLSTx } from '@/lib/db/with-rls-context';

export const admissionRows = <T>(result: unknown): T[] => Array.isArray(result) ? result : (result as { rows?: T[] })?.rows ?? [];

/** The source bytes need an accepted, source-matching version, not just a claim that a scan was clean. */
export const sourceAdmissionExists = sql`EXISTS (
  SELECT 1 FROM public.document_versions av JOIN public.document_intakes ai
    ON ai.organization_id = av.organization_id AND ai.accepted_version_id = av.id AND ai.accepted_document_id = av.document_id
  WHERE av.organization_id = e.organization_id AND av.document_id = e.document_id
    AND av.content_hash = e.source_declared_digest
    AND av.metadata->'importAdmission'->>'evidenceId' = e.id::text
    AND av.metadata->'importAdmission'->>'intakeId' = ai.id::text
    AND av.metadata->'importAdmission'->>'scanStatus' = 'clean'
    AND av.metadata->'importAdmission'->>'scanEngine' = 'clamav'
    AND ai.status = 'accepted' AND ai.operation = 'append_version' AND ai.target_document_id = e.document_id
    AND ai.content_hash = av.content_hash AND ai.storage_key = av.storage_key
)`;

/** For imported rows only. Callers first enforce ordinary case, classification, grant and version authority. */
export async function importedVersionContentAdmitted(tx: RLSTx, input: {
  organizationId: string; documentId: string; versionId: string;
}): Promise<boolean> {
  const [row] = admissionRows<{ admitted: boolean }>(await tx.execute(sql`
    SELECT (e.verification_state = 'digest_verified' AND e.scan_state = 'clean' AND ${sourceAdmissionExists}
      AND EXISTS (
        SELECT 1 FROM public.document_versions v JOIN public.document_intakes i
          ON i.organization_id = v.organization_id AND i.accepted_version_id = v.id AND i.accepted_document_id = v.document_id
        WHERE v.id = ${input.versionId}::uuid AND v.organization_id = e.organization_id AND v.document_id = e.document_id
          AND v.metadata->'importAdmission'->>'evidenceId' = e.id::text AND v.metadata->'importAdmission'->>'intakeId' = i.id::text
          AND v.metadata->'importAdmission'->>'scanStatus' = 'clean' AND v.metadata->'importAdmission'->>'scanEngine' = 'clamav'
          AND i.status = 'accepted' AND i.operation = 'append_version' AND i.target_document_id = e.document_id
          AND i.content_hash = v.content_hash AND i.storage_key = v.storage_key
      )) AS admitted
    FROM public.ue_imported_document_evidence e
    WHERE e.organization_id = ${input.organizationId}::uuid AND e.document_id = ${input.documentId}::uuid`));
  return row?.admitted === true;
}
