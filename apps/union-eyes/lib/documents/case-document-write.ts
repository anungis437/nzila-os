/** Case document writes use the same typed parents and transaction-bound authority as casework. */
import { ApiError } from '@/lib/api/errors'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { decideCase, drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { kernelCaseAccess } from '@/lib/services/case-access-service'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import { loadProcedureParentIn, type ProcedureCaseKind } from '@/lib/procedural-rules/case-source'

export interface DocumentWriteActor { organizationId: string; userId: string }
export interface DocumentCaseTarget { kind: ProcedureCaseKind; id: string }

/** Other entity labels cannot stand in for either public case IDs or internal primary row IDs. */
export async function resolveDocumentCaseLinkIn(tx: RLSTx, actor: DocumentWriteActor,
  link: { linkedEntityType?: string | null; linkedEntityId?: string | null }): Promise<DocumentCaseTarget | null> {
  if (!link.linkedEntityId) {
    if (link.linkedEntityType === 'case' || link.linkedEntityType === 'grievance') throw ApiError.badRequest('A case document requires its case identifier.')
    return null
  }
  if (link.linkedEntityType === 'case' || link.linkedEntityType === 'grievance') {
    // Both spellings name a case by its public identifier. The spelling chooses the model only where both hold the identifier
    // (a governed same-id continuation); otherwise the model that holds it is the case, as the read authority resolves it.
    const spelled: ProcedureCaseKind = link.linkedEntityType === 'case' ? 'claim' : 'grievance'
    const held = (await drizzleExecutor(tx).query<{ claim: boolean; grievance: boolean }>(`SELECT
      EXISTS(SELECT FROM public.claims WHERE organization_id=$1::uuid AND claim_id=$2::uuid) AS claim,
      EXISTS(SELECT FROM public.grievances WHERE organization_id=$1::uuid AND id=$2::uuid) AS grievance`,
    [actor.organizationId, link.linkedEntityId])).rows[0]
    const other: ProcedureCaseKind = spelled === 'claim' ? 'grievance' : 'claim'
    return { kind: held && !held[spelled] && held[other] ? other : spelled, id: link.linkedEntityId }
  }
  const named = await drizzleExecutor(tx).query<{ present: boolean }>(`SELECT EXISTS(
    SELECT FROM public.claims WHERE organization_id=$1::uuid AND (claim_id=$2::uuid OR id=$2::uuid)
    UNION ALL SELECT FROM public.grievances WHERE organization_id=$1::uuid AND id=$2::uuid
  ) AS present`, [actor.organizationId, link.linkedEntityId])
  if (named.rows[0]?.present) throw ApiError.badRequest('A case document requires the matching case type and public identifier.')
  return null
}

/** All principal/resource locks precede parent/document row locks; callers re-enter this before committing. */
export async function requireDocumentCaseWriteIn(tx: RLSTx, actor: DocumentWriteActor,
  target: DocumentCaseTarget, documentIds: readonly string[] = [], operation: 'upload' | 'modify' | 'relabel' = 'upload') {
  const exec = drizzleExecutor(tx)
  const delegation = (await exec.query<{ id: string | null }>(
    "SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') AS id")).rows[0]?.id ?? null
  await lockAuthorityReadSet(exec, { principalUserId: actor.userId, organizationId: actor.organizationId,
    resourceIds: [target.id, ...documentIds], delegationId: delegation })
  if ((await decideCase(tx, { ...actor, caseId: target.id, action: 'case:read' })).effect !== 'allow') throw ApiError.notFound('Case')
  const parent = await loadProcedureParentIn(tx, actor.organizationId, target.id, target.kind, true)
  if (parent.kind === 'claim' && parent.governedFormalMirror) throw ApiError.conflict('This primary phase continues in a formal grievance.')
  if ((await decideCase(tx, { ...actor, caseId: target.id, action: operation === 'upload' ? 'case:upload_evidence' : 'case:modify_document' })).effect !== 'allow') throw ApiError.notFound('Case')
  if (operation === 'relabel' && !(await kernelCaseAccess(tx, { ...actor, grievanceId: target.id })).isPrimaryOwner)
    throw ApiError.forbidden('Only the primary owner of the linked case can change this document label')
  return parent
}

export async function requireExistingCaseDocumentWriteIn(tx: RLSTx, actor: DocumentWriteActor, documentId: string, operation: 'upload' | 'modify' | 'relabel' = 'modify') {
  const links = (await drizzleExecutor(tx).query<{ linked_entity_type: string; linked_entity_id: string }>(
    'SELECT linked_entity_type::text,linked_entity_id::text FROM public.document_links WHERE organization_id=$1::uuid AND document_id=$2::uuid',
    [actor.organizationId, documentId])).rows
  let target: DocumentCaseTarget | null = null
  for (const link of links) {
    const found = await resolveDocumentCaseLinkIn(tx, actor, { linkedEntityType: link.linked_entity_type, linkedEntityId: link.linked_entity_id })
    if (found) {
      if (target || links.length !== 1) throw ApiError.conflict('The document requires one unambiguous case link.')
      target = found
    }
  }
  if (target) await requireDocumentCaseWriteIn(tx, actor, target, [documentId], operation)
  else await lockAuthorityReadSet(drizzleExecutor(tx), { principalUserId: actor.userId, organizationId: actor.organizationId, resourceIds: [documentId] })
  return target
}
