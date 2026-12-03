/** Immutable version references, never a flat documents.sha256 or a caller-supplied URL. This is a recorded
 * reference manifest, not a transferred binary bundle or proof of recipient delivery. */
import { createHash } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { loadTypedDocumentCaseTarget } from '@/lib/documents/case-document-target'
import { loadCaseSubmissionSource } from '@/lib/documents/case-submission-source'
import { importedVersionContentAdmitted } from '@/lib/ingestion/document-admission-contract'

export interface PacketDocument {
  id: string
  title: string | null
  name: string
  mime_type: string | null
  uploaded_by: string | null
  privacy_label: string | null
  contains_legal_privilege: boolean
  third_party_sensitive: boolean
  ownSubmissionPrincipal: string | null
  source: {
    versionId: string
    versionNo: number
    contentSha256: string
    storageKeySha256: string
    admission: 'member_submission' | 'staff_evidence' | 'imported' | 'accepted_intake'
  } | null
}
export async function packetDocumentsIn(
  tx: RLSTx,
  input: { organizationId: string; caseId: string; governedFormalMirror: boolean },
): Promise<PacketDocument[]> {
  const exec = drizzleExecutor(tx)
  const docs = (
    await exec.query<
      Omit<PacketDocument, 'source' | 'ownSubmissionPrincipal'> & { import_batch_id: string | null }
    >(
      `SELECT DISTINCT d.id::text,d.title,d.name,d.mime_type,d.uploaded_by,d.import_batch_id::text,
    d.privacy_label::text,COALESCE(d.contains_legal_privilege,false) contains_legal_privilege,
    (COALESCE(d.contains_medical_sensitive,false) OR COALESCE(d.medical_sensitive,false) OR COALESCE(d.disciplinary_sensitive,false) OR COALESCE(d.member_pii,false)) third_party_sensitive
    FROM public.documents d JOIN public.document_links l ON l.organization_id=d.organization_id AND l.document_id=d.id
    WHERE d.organization_id=$1::uuid AND d.status='active' AND d.deleted_at IS NULL AND l.linked_entity_id=$2::uuid
      AND (l.linked_entity_type::text='grievance' OR ($3::boolean AND l.linked_entity_type::text='case')) ORDER BY d.id::text`,
      [input.organizationId, input.caseId, input.governedFormalMirror],
    )
  ).rows
  const output: PacketDocument[] = []
  for (const doc of docs) {
    const target = await loadTypedDocumentCaseTarget(exec, input.organizationId, doc.id)
    if (
      !target ||
      target.id !== input.caseId ||
      (target.kind === 'claim' && !input.governedFormalMirror)
    )
      throw new Error('Packet document has no coherent typed case source')
    const version = (
      await exec.query<{
        id: string
        version_no: number
        storage_key: string
        content_hash: string
      }>(
        `SELECT id::text,version_no,storage_key,content_hash
      FROM public.document_versions WHERE organization_id=$1::uuid AND document_id=$2::uuid ORDER BY version_no DESC LIMIT 1`,
        [input.organizationId, doc.id],
      )
    ).rows[0]
    let source: PacketDocument['source'] = null
    let ownSubmissionPrincipal: string | null = null
    if (
      version &&
      /^[0-9a-f]{64}$/.test(version.content_hash) &&
      version.storage_key.startsWith(`documents/${input.organizationId}/intake/`)
    ) {
      const submission =
        target.kind === 'claim'
          ? await loadCaseSubmissionSource(exec, input.organizationId, doc.id)
          : null
      let admission: NonNullable<PacketDocument['source']>['admission'] | null = null
      if (
        submission &&
        submission.proof.versionId === version.id &&
        submission.contentHash === version.content_hash &&
        submission.storageKey === version.storage_key
      ) {
        admission = submission.proof.mode
        if (admission === 'member_submission') ownSubmissionPrincipal = submission.principalUserId
      } else if (doc.import_batch_id) {
        if (
          await importedVersionContentAdmitted(tx, {
            organizationId: input.organizationId,
            documentId: doc.id,
            versionId: version.id,
          })
        )
          admission = 'imported'
      } else {
        // Acceptance only follows server upload/scan, exact-byte readback and atomic version creation. Legacy metadata
        // without that immutable intake tuple is intentionally withheld rather than upgraded to scan evidence here.
        const accepted = (
          await exec.query<{ id: string }>(
            `SELECT id::text FROM public.document_intakes
          WHERE organization_id=$1::uuid AND accepted_document_id=$2::uuid AND accepted_version_id=$3::uuid
            AND status='accepted' AND object_state='attached' AND content_hash=$4 AND storage_key=$5
            AND matter_type IS DISTINCT FROM 'primary_case_member_submission_v1'`,
            [input.organizationId, doc.id, version.id, version.content_hash, version.storage_key],
          )
        ).rows
        if (accepted.length === 1) admission = 'accepted_intake'
      }
      if (admission)
        source = {
          versionId: version.id,
          versionNo: version.version_no,
          contentSha256: version.content_hash,
          storageKeySha256: createHash('sha256').update(version.storage_key).digest('hex'),
          admission,
        }
    }
    output.push({ ...doc, source, ownSubmissionPrincipal })
  }
  return output
}
