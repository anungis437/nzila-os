/** Existing tenant-scoped row producers for the shared pure packet-version admission check. */
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { loadCaseSubmissionSource } from '@/lib/documents/case-submission-source'
import { importedVersionContentAdmitted } from '@/lib/ingestion/document-admission-contract'
import { selectPacketDocumentAdmission, type PacketAcceptedIntake, type PacketDocumentVersion } from './packet-document-admission'
export async function packetDocumentAdmissionIn(tx: RLSTx, input: {
  organizationId: string; caseId: string; typedCaseKind: 'claim' | 'grievance'; documentId: string;
  version: PacketDocumentVersion; importBatchId: string | null;
}) {
  const exec = drizzleExecutor(tx)
  // An invalid reserved origin throws; it cannot fall back to ordinary intake admission.
  const originalSubmission = input.typedCaseKind === 'claim'
    ? await loadCaseSubmissionSource(exec, input.organizationId, input.documentId) : null
  const rows = (await exec.query<PacketAcceptedIntake>(`SELECT id::text, organization_id::text "organizationId",
    accepted_document_id::text "acceptedDocumentId", accepted_version_id::text "acceptedVersionId", status, object_state "objectState",
    content_hash "contentHash", storage_key "storageKey", matter_type "matterType", operation, target_document_id::text "targetDocumentId",
    size_bytes::float8 "sizeBytes", mime_type "mimeType" FROM public.document_intakes
    WHERE organization_id=$1::uuid AND accepted_document_id=$2::uuid AND accepted_version_id=$3::uuid`,
    [input.organizationId, input.documentId, input.version.id])).rows
  return selectPacketDocumentAdmission({...input, originalSubmission, acceptedIntakes: rows,
    importedVersionAdmitted: Boolean(input.importBatchId) && await importedVersionContentAdmitted(tx, {
      organizationId: input.organizationId, documentId: input.documentId, versionId: input.version.id })})
}
