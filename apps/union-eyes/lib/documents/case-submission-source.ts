/** Read-only source facts. The immutable accepted intake, never a metadata label alone, identifies a submission. */
import { createHash } from 'node:crypto'
import type { SqlExecutor } from '@/lib/authority/store/executor'
import { CaseSubmissionAdmission, MEMBER_SUBMISSION_MATTER, STAFF_EVIDENCE_MATTER } from './case-submission-contract'
export const digestCaseSubmissionKey = (key: string) => createHash('sha256').update(key).digest('hex')
export async function loadCaseSubmissionSource(exec: SqlExecutor, organizationId: string, documentId: string) {
  const rows = (await exec.query<CaseSubmissionSourceRow>(`SELECT i.id::text intake_id,i.principal_user_id,i.matter_type,i.matter_id::text,i.storage_key,i.content_hash,
      i.size_bytes::text,i.mime_type,i.original_filename,i.accepted_document_id::text,i.accepted_version_id::text,
      d.uploaded_by document_uploaded_by,v.uploaded_by version_uploaded_by,v.version_no,v.storage_key version_key,
      v.content_hash version_hash,v.metadata version_metadata,v.uploaded_at,
      (SELECT count(*)::int FROM public.document_versions all_v WHERE all_v.organization_id=i.organization_id AND all_v.document_id=d.id) versions_count
    FROM public.document_intakes i JOIN public.documents d ON d.organization_id=i.organization_id AND d.id=i.accepted_document_id
      JOIN public.document_versions v ON v.organization_id=i.organization_id AND v.document_id=d.id AND v.id=i.accepted_version_id
    WHERE i.organization_id=$1::uuid AND i.accepted_document_id=$2::uuid AND i.status='accepted' AND i.object_state='attached'
      AND i.matter_type IN($3,$4)`, [organizationId, documentId, MEMBER_SUBMISSION_MATTER, STAFF_EVIDENCE_MATTER])).rows
  const checked = checkedOrigin(documentId, rows)
  if (!checked) return null
  const links = (await exec.query<CaseSubmissionSourceLink>(
    `SELECT linked_entity_type::text,linked_entity_id::text,linked_by FROM public.document_links
      WHERE organization_id=$1::uuid AND document_id=$2::uuid`, [organizationId, documentId])).rows
  return completeOrigin(checked, links)
}

/** Pure verification of genuine source rows. Callers must independently enforce tenant, case and actor authority. */
export function verifyCaseSubmissionSourceRows(documentId: string, rows: readonly CaseSubmissionSourceRow[], links: readonly CaseSubmissionSourceLink[]) {
  const checked = checkedOrigin(documentId, rows)
  return checked ? completeOrigin(checked, links) : null
}
export type CaseSubmissionSource = NonNullable<ReturnType<typeof verifyCaseSubmissionSourceRows>>
export interface CaseSubmissionSourceRow {
    intake_id: string; principal_user_id: string; matter_type: string; matter_id: string; storage_key: string;
    content_hash: string; size_bytes: string; mime_type: string; original_filename: string;
    accepted_document_id: string; accepted_version_id: string; document_uploaded_by: string;
    version_uploaded_by: string; version_no: number; version_key: string; version_hash: string;
    version_metadata: unknown; uploaded_at: Date | string; versions_count: number;
}
export interface CaseSubmissionSourceLink { linked_entity_type: string; linked_entity_id: string; linked_by: string }
function checkedOrigin(documentId: string, rows: readonly CaseSubmissionSourceRow[]) {
  if (!rows.length) return null
  if (rows.length !== 1) throw new Error('Contradictory accepted case submission source')
  const row = rows[0]
  if (![MEMBER_SUBMISSION_MATTER, STAFF_EVIDENCE_MATTER].includes(row.matter_type))
    throw new Error('Unexpected accepted case submission matter')
  const metadata = row.version_metadata && typeof row.version_metadata === 'object' ? row.version_metadata as Record<string, unknown> : null
  const parsed = CaseSubmissionAdmission.safeParse(metadata?.caseSubmission)
  const expectedMode = row.matter_type === MEMBER_SUBMISSION_MATTER ? 'member_submission' : 'staff_evidence'
  if (!parsed.success) throw new Error('Case submission has no valid clean admission evidence')
  const proof = parsed.data
  if (proof.mode !== expectedMode || proof.intakeId !== row.intake_id || proof.caseId !== row.matter_id
      || proof.documentId !== documentId || row.accepted_document_id !== documentId || proof.versionId !== row.accepted_version_id
      || proof.principalUserId !== row.principal_user_id || row.document_uploaded_by !== row.principal_user_id
      || row.version_uploaded_by !== row.principal_user_id || row.version_no !== 1
      || proof.contentHash !== row.content_hash || row.version_hash !== row.content_hash || row.version_key !== row.storage_key
      || proof.storageKeyDigest !== digestCaseSubmissionKey(row.storage_key) || proof.sizeBytes !== Number(row.size_bytes)
      || proof.mimeType !== row.mime_type || expectedMode === 'member_submission' && row.versions_count !== 1)
    throw new Error('Case submission origin changed from its accepted intake')
  return { row, proof }
}
function completeOrigin({row, proof}: NonNullable<ReturnType<typeof checkedOrigin>>, links: readonly CaseSubmissionSourceLink[]) {
  if (links.length !== 1 || links[0].linked_entity_type !== 'case' || links[0].linked_entity_id !== row.matter_id || links[0].linked_by !== row.principal_user_id)
    throw new Error('Case submission has no single original primary link')
  return { proof, intakeId: row.intake_id, caseId: row.matter_id, principalUserId: row.principal_user_id,
    storageKey: row.storage_key, contentHash: row.content_hash, sizeBytes: Number(row.size_bytes),
    filename: row.original_filename, mimeType: row.mime_type, uploadedAt: new Date(row.uploaded_at).toISOString() }
}
