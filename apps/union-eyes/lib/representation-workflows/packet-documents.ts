/** Immutable version references, never a flat documents.sha256 or a caller-supplied URL. This is a recorded
 * reference manifest, not a transferred binary bundle or proof of recipient delivery. */
import { createHash } from 'node:crypto'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { loadTypedDocumentCaseTarget } from '@/lib/documents/case-document-target'
import { packetDocumentAdmissionIn } from './packet-document-admission-source'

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
    let admittedMimeType = doc.mime_type
    if (version) {
      const admitted = await packetDocumentAdmissionIn(tx, {
        organizationId: input.organizationId, caseId: input.caseId, typedCaseKind: target.kind,
        documentId: doc.id, importBatchId: doc.import_batch_id,
        version: {id: version.id, versionNo: version.version_no, storageKey: version.storage_key, contentHash: version.content_hash},
      })
      if (admitted) {
        ownSubmissionPrincipal = admitted.ownSubmissionPrincipal
        admittedMimeType = admitted.intake.mimeType
        source = {
          versionId: version.id, versionNo: version.version_no, contentSha256: version.content_hash,
          storageKeySha256: createHash('sha256').update(version.storage_key).digest('hex'), admission: admitted.admission,
        }
      }
    }
    output.push({ ...doc, mime_type: admittedMimeType, source, ownSubmissionPrincipal })
  }
  return output
}
