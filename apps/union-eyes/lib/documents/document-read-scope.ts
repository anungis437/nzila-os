/**
 * One read decision for every document consumer (repository list and detail, download issuance, search, related and
 * precedent documents, AI retrieval). A document is judged on ALL of its stored links, never on whichever row a join
 * returned first:
 *  - a malformed stored link refuses the whole document;
 *  - any link that names a case (either case spelling, or a non-case label whose identifier is a case of this tenant)
 *    makes it a case document, decided by the canonical kernel on every linked case;
 *  - otherwise it is a member-personal or organization-level document (document-member-scope.ts).
 */
import type { RLSTx } from '@/lib/db/with-rls-context'
import type { Decision } from '@/lib/authority/ontology'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { isUuid } from '@/lib/authority/store/executor'
import { caseDocumentReadDecisionsIn } from './case-document-read'
import { caseNamedNonCaseDocumentIds } from './case-document-target'
import { isCaseDocumentLinkType } from './case-link'
import { allDocumentLinksWellFormed, type DocumentLinkFact } from './document-links'
import { memberSubjectDocumentIdsIn } from './member-link-subject'
import { isNonCaseDocumentVisible } from '@/lib/services/document-member-scope'

export interface DocumentReadScope {
  /** Every stored link per document; an empty list is an unlinked document. Absent for an id that is not a document id. */
  links: ReadonlyMap<string, ReadonlyArray<DocumentLinkFact>>
  caseBound: ReadonlySet<string>
  caseReads: ReadonlyMap<string, Decision>
  memberSubjects: ReadonlySet<string>
  /** The caller's active, unexpired, unrevoked view grants. */
  grants: ReadonlyMap<string, { canDownload: boolean }>
}

export type DocumentReadBasis = 'case_authority' | 'explicit_grant' | 'member_subject' | 'org_scope_access'

/** Reads the facts for `documentIds` inside the caller's organization transaction. */
export async function loadDocumentReadScopeIn(
  tx: RLSTx,
  actor: { organizationId: string; userId: string },
  documentIds: readonly string[],
): Promise<DocumentReadScope> {
  const ids = [...new Set(documentIds.filter((id) => isUuid(id)))].sort()
  const exec = drizzleExecutor(tx)
  const links = new Map<string, DocumentLinkFact[]>(ids.map((id) => [id, []]))
  if (ids.length) {
    const rows = (await exec.query<{ document_id: string; linked_entity_type: string | null; linked_entity_id: string | null }>(
      `SELECT document_id::text,linked_entity_type::text,linked_entity_id::text FROM public.document_links
        WHERE organization_id=$1::uuid AND document_id=ANY($2::uuid[]) ORDER BY document_id,linked_entity_type::text,linked_entity_id::text`,
      [actor.organizationId, ids])).rows
    for (const row of rows) links.get(row.document_id)?.push({ linkedEntityType: row.linked_entity_type, linkedEntityId: row.linked_entity_id })
  }
  const wellFormed = ids.filter((id) => allDocumentLinksWellFormed(links.get(id)!))
  const caseTyped = wellFormed.filter((id) => links.get(id)!.some((link) => isCaseDocumentLinkType(link.linkedEntityType)))
  const nonCaseLinked = wellFormed.filter((id) => !caseTyped.includes(id) && links.get(id)!.length > 0)
  const caseNamed = await caseNamedNonCaseDocumentIds(exec, actor.organizationId, nonCaseLinked)
  const caseBound = new Set([...caseTyped, ...caseNamed])
  const caseReads = await caseDocumentReadDecisionsIn(tx, actor, [...caseBound])
  const memberLinked = nonCaseLinked.filter((id) => !caseBound.has(id) && links.get(id)!.some((link) => link.linkedEntityType === 'member'))
  const memberSubjects = await memberSubjectDocumentIdsIn(exec, actor.organizationId, actor.userId, memberLinked)
  const grants = new Map<string, { canDownload: boolean }>()
  if (ids.length) {
    for (const grant of (await exec.query<{ document_id: string; can_download: boolean | null }>(
      `SELECT document_id::text,bool_or(COALESCE(can_download,false)) AS can_download FROM public.document_access_grants
        WHERE organization_id=$1::uuid AND user_id=$2 AND document_id=ANY($3::uuid[]) AND status='active' AND can_view=true
          AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > NOW()) GROUP BY document_id`,
      [actor.organizationId, actor.userId, ids])).rows) grants.set(grant.document_id, { canDownload: grant.can_download === true })
  }
  return { links, caseBound, caseReads, memberSubjects, grants }
}

/** Whether a document needs a representative-role answer at all (organization-level documents only). */
export function needsStaffEligibility(scope: DocumentReadScope, documentId: string): boolean {
  const links = scope.links.get(documentId)
  return Boolean(links) && allDocumentLinksWellFormed(links!) && !scope.caseBound.has(documentId)
    && !links!.some((link) => link.linkedEntityType === 'member')
}

export function decideDocumentRead(
  scope: DocumentReadScope,
  document: { id: string; privacyLabel?: string | null; uploadedBy?: string | null },
  context: { userId: string; isStaff: boolean; hasExplicitGrant?: boolean },
): { allowed: boolean; basis: DocumentReadBasis | null } {
  const hasExplicitGrant = context.hasExplicitGrant ?? scope.grants.has(document.id)
  const links = scope.links.get(document.id)
  if (!links || !allDocumentLinksWellFormed(links)) return { allowed: false, basis: null }
  if (scope.caseBound.has(document.id)) {
    const allowed = scope.caseReads.get(document.id)?.effect === 'allow'
    return { allowed, basis: allowed ? 'case_authority' : null }
  }
  const memberSubject = scope.memberSubjects.has(document.id)
  const allowed = isNonCaseDocumentVisible({
    isStaff: context.isStaff, hasExplicitGrant, links, memberSubject,
    privacyLabel: document.privacyLabel, uploadedBy: document.uploadedBy, userId: context.userId,
  })
  if (!allowed) return { allowed: false, basis: null }
  return { allowed, basis: hasExplicitGrant ? 'explicit_grant' : memberSubject ? 'member_subject' : 'org_scope_access' }
}
