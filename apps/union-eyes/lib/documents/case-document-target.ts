/** A document link names one physical case source. A UUID alone never aliases the two models. */
import type { SqlExecutor } from '@/lib/authority/store/executor'
export async function loadTypedDocumentCaseTarget(exec: SqlExecutor, organizationId: string, documentId: string) {
  const links = (await exec.query<{ linked_entity_type: string; linked_entity_id: string }>(
    `SELECT linked_entity_type::text,linked_entity_id::text FROM public.document_links
      WHERE organization_id=$1::uuid AND document_id=$2::uuid`, [organizationId, documentId])).rows
  const caseLinks = links.filter(link => link.linked_entity_type === 'case' || link.linked_entity_type === 'grievance')
  if (!caseLinks.length) return null
  if (links.length !== 1) throw new Error('A case document must have one unambiguous original link')
  const link = caseLinks[0], kind = link.linked_entity_type === 'case' ? 'claim' as const : 'grievance' as const
  const rows = (await exec.query<{ id: string }>(kind === 'claim'
    ? 'SELECT claim_id::text AS id FROM public.claims WHERE organization_id=$1::uuid AND claim_id=$2::uuid'
    : 'SELECT id::text FROM public.grievances WHERE organization_id=$1::uuid AND id=$2::uuid', [organizationId, link.linked_entity_id])).rows
  if (rows.length !== 1) throw new Error('The typed document parent is missing or belongs to another organization')
  return { kind, id: rows[0].id }
}
