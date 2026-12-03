/** An agreement-linked file is an organization document only when every stored link resolves to the SAME existing
 * agreement in the caller's tenant. A label, an id supplied by a client, and a mixed case/agreement link prove nothing. */
import { sql } from 'drizzle-orm'
import type { AgreementSourceRecord } from './agreement-source-contract'
import type { RLSTx } from '@/lib/db/with-rls-context'

export async function verifiedAgreementDocumentIdsIn(
  tx: RLSTx,
  organizationId: string,
  documentIds: readonly string[],
) {
  if (!documentIds.length) return new Set<string>()
  const ids = JSON.stringify([...new Set(documentIds)])
  const result = (await tx.execute(sql`SELECT DISTINCT d.id::text FROM documents d
    JOIN document_links l ON l.document_id = d.id AND l.organization_id = d.organization_id AND l.linked_entity_type = 'collective_agreement'
    JOIN collective_agreements c ON c.id = l.linked_entity_id AND c.organization_id = d.organization_id
    WHERE d.organization_id = ${organizationId}::uuid AND d.deleted_at IS NULL
      AND d.id::text IN (SELECT jsonb_array_elements_text(${ids}::jsonb))
      AND NOT EXISTS (SELECT 1 FROM document_links other WHERE other.document_id = d.id
        AND (other.organization_id <> d.organization_id OR other.linked_entity_type <> 'collective_agreement' OR other.linked_entity_id <> c.id))`)) as unknown
  const rows = Array.isArray(result)
    ? (result as { id: string }[])
    : ((result as { rows?: { id: string }[] })?.rows ?? [])
  return new Set(rows.map((row) => row.id))
}

/** Revalidate the durable proof behind a recorded clean source, without trusting the CBA metadata as file admission. */
export async function verifyAdmittedAgreementSourceIn(
  tx: RLSTx,
  organizationId: string,
  agreementId: string,
  source: AgreementSourceRecord,
) {
  const verified = await verifiedAgreementDocumentIdsIn(tx, organizationId, [source.documentId])
  if (!verified.has(source.documentId)) return false
  const result = (await tx.execute(sql`SELECT v.id FROM documents d
    JOIN document_versions v ON v.document_id = d.id AND v.organization_id = d.organization_id
    JOIN document_intakes i ON i.accepted_document_id = d.id AND i.accepted_version_id = v.id AND i.organization_id = d.organization_id
    JOIN document_links l ON l.document_id = d.id AND l.organization_id = d.organization_id AND l.linked_entity_type = 'collective_agreement' AND l.linked_entity_id = ${agreementId}::uuid
    WHERE d.id = ${source.documentId}::uuid AND v.id = ${source.versionId}::uuid AND i.id = ${source.intakeId}::uuid AND d.organization_id = ${organizationId}::uuid
      AND d.status = 'active' AND d.privacy_label = 'public_internal' AND d.deleted_at IS NULL
      AND v.version_no = ${source.versionNo} AND v.content_hash = ${source.contentHash} AND i.content_hash = v.content_hash AND i.storage_key = v.storage_key
      AND i.status = 'accepted' AND i.object_state = 'attached' AND i.size_bytes = ${source.sizeBytes} AND i.mime_type = ${source.mimeType}
      AND (i.matter_type IS NULL OR (i.matter_type = 'collective_agreement' AND i.matter_id = ${agreementId}::uuid))
      AND (i.operation = 'create_document' OR (i.operation = 'append_version' AND i.target_document_id = d.id))
      AND encode(sha256(convert_to(v.storage_key, 'UTF8')), 'hex') = ${source.storageKeyDigest}`)) as unknown
  return (
    (Array.isArray(result) ? result : ((result as { rows?: unknown[] })?.rows ?? [])).length === 1
  )
}
