/**
 * The case a document belongs to, resolved from the stored target identifier.
 *
 * A link names a case by its public identifier (claims.claim_id or grievances.id; a non-case label may also name a
 * claim's internal row id). The spelling selects the model only where both models hold that identifier (a governed
 * same-id formal continuation); otherwise the one model that holds the identifier is the case, whatever the spelling.
 * A case-typed link that names no case of this tenant has no authority source and is refused.
 */
import type { SqlExecutor } from '@/lib/authority/store/executor'

export type DocumentCaseKind = 'claim' | 'grievance'
export interface DocumentCaseTarget { kind: DocumentCaseKind; id: string }
interface StoredLink { linked_entity_type: string; linked_entity_id: string }

const CASE_LINK_SPELLINGS: Readonly<Record<string, DocumentCaseKind>> = { case: 'claim', grievance: 'grievance' }

async function resolveLinkTarget(exec: SqlExecutor, organizationId: string, link: StoredLink): Promise<DocumentCaseTarget | null> {
  const spelled = Object.hasOwn(CASE_LINK_SPELLINGS, link.linked_entity_type) ? CASE_LINK_SPELLINGS[link.linked_entity_type] : null
  const found = (await exec.query<{ kind: DocumentCaseKind; id: string }>(
    `SELECT 'grievance' AS kind, id::text AS id FROM public.grievances WHERE organization_id=$1::uuid AND id=$2::uuid
     UNION ALL SELECT 'claim', claim_id::text FROM public.claims WHERE organization_id=$1::uuid AND claim_id=$2::uuid
     UNION ALL SELECT 'claim', claim_id::text FROM public.claims WHERE organization_id=$1::uuid AND id=$2::uuid AND $3::boolean`,
    [organizationId, link.linked_entity_id, !spelled])).rows
  const exact = spelled ? found.filter(row => row.kind === spelled) : []
  if (exact.length === 1) return exact[0]
  const ids = [...new Set(found.map(row => row.id))]
  if (exact.length > 1 || ids.length > 1) throw new Error('The document link names more than one case')
  if (ids.length === 1) {
    // Both models under one identifier and no spelling to choose: the formal continuation is the current case.
    return found.find(row => row.kind === 'grievance') ?? found[0]
  }
  if (spelled) throw new Error('The typed document parent is missing or belongs to another organization')
  return null
}

async function storedLinks(exec: SqlExecutor, organizationId: string, documentId: string) {
  return (await exec.query<StoredLink>(
    `SELECT linked_entity_type::text,linked_entity_id::text FROM public.document_links
      WHERE organization_id=$1::uuid AND document_id=$2::uuid ORDER BY linked_entity_type::text,linked_entity_id::text`,
    [organizationId, documentId])).rows
}

/** Every distinct case a document is attached to, in a fixed order; empty for an organization-level document. */
export async function loadDocumentCaseTargets(exec: SqlExecutor, organizationId: string, documentId: string): Promise<DocumentCaseTarget[]> {
  const targets = new Map<string, DocumentCaseTarget>()
  for (const link of await storedLinks(exec, organizationId, documentId)) {
    const target = await resolveLinkTarget(exec, organizationId, link)
    if (target && !targets.has(target.id)) targets.set(target.id, target)
  }
  return [...targets.values()].sort((a, b) => a.id.localeCompare(b.id))
}

/** A document disclosed with one case's packet must belong to that case alone: exactly one stored link, naming one case. */
export async function loadTypedDocumentCaseTarget(exec: SqlExecutor, organizationId: string, documentId: string) {
  const links = await storedLinks(exec, organizationId, documentId)
  const targets = await loadDocumentCaseTargets(exec, organizationId, documentId)
  if (!targets.length) return null
  if (links.length !== 1) throw new Error('A case document must have one unambiguous original link')
  return targets[0]
}

/**
 * Documents whose non-case labelled link names a case of this tenant, or which also carry a case link. Such a document is a
 * case document: it is decided by the case authority, never as an organization-level file.
 */
export async function caseNamedNonCaseDocumentIds(exec: SqlExecutor, organizationId: string, documentIds: readonly string[]) {
  if (!documentIds.length) return new Set<string>()
  const rows = (await exec.query<{ id: string }>(`SELECT DISTINCT l.document_id::text AS id FROM public.document_links l
    WHERE l.organization_id=$1::uuid AND l.document_id=ANY($2::uuid[]) AND l.linked_entity_type::text NOT IN('case','grievance')
      AND (EXISTS(SELECT FROM public.claims c WHERE c.organization_id=l.organization_id AND (c.claim_id=l.linked_entity_id OR c.id=l.linked_entity_id))
        OR EXISTS(SELECT FROM public.grievances g WHERE g.organization_id=l.organization_id AND g.id=l.linked_entity_id)
        OR EXISTS(SELECT FROM public.document_links k WHERE k.organization_id=l.organization_id AND k.document_id=l.document_id AND k.linked_entity_type::text IN('case','grievance')))`,
    [organizationId, [...new Set(documentIds)]])).rows
  return new Set(rows.map(row => row.id))
}
