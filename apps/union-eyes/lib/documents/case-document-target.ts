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

/** Old or contradictory non-case labels cannot make a case file an organization-wide document. */
export async function invalidNonCaseDocumentLinkIds(exec: SqlExecutor, organizationId: string, documentIds: readonly string[]) {
  if (!documentIds.length) return new Set<string>()
  const rows = (await exec.query<{ id: string }>(`SELECT DISTINCT l.document_id::text AS id FROM public.document_links l
    WHERE l.organization_id=$1::uuid AND l.document_id=ANY($2::uuid[]) AND l.linked_entity_type::text NOT IN('case','grievance')
      AND (EXISTS(SELECT FROM public.claims c WHERE c.organization_id=l.organization_id AND (c.claim_id=l.linked_entity_id OR c.id=l.linked_entity_id))
        OR EXISTS(SELECT FROM public.grievances g WHERE g.organization_id=l.organization_id AND g.id=l.linked_entity_id)
        OR EXISTS(SELECT FROM public.document_links k WHERE k.organization_id=l.organization_id AND k.document_id=l.document_id AND k.linked_entity_type::text IN('case','grievance')))`,
    [organizationId, [...new Set(documentIds)]])).rows
  return new Set(rows.map(row => row.id))
}
