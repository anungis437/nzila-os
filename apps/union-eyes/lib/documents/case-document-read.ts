/** Case-document decisions share one complete canonical principal/resource read set. */
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { activeMembershipSource } from '@/lib/authority/store/active-membership-source'
import { enforceDocumentRead } from '@/lib/authority/store/enforce'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'
import type { Decision } from '@/lib/authority/ontology'
export async function caseDocumentReadDecisionsIn(tx: RLSTx, actor: { organizationId: string; userId: string }, documentIds: readonly string[]) {
  const ids = [...new Set(documentIds)].sort(), decisions = new Map<string, Decision>()
  if (!ids.length) return decisions
  const exec = drizzleExecutor(tx)
  // Every linked identifier: a non-case label can name a case, and a document can sit on several cases.
  const links = (await exec.query<{ id: string }>(`SELECT DISTINCT linked_entity_id::text AS id FROM public.document_links
    WHERE organization_id=$1::uuid AND document_id=ANY($2::uuid[])`, [actor.organizationId, ids])).rows
  await lockAuthorityReadSet(exec, { principalUserId: actor.userId, organizationId: actor.organizationId,
    resourceIds: [...ids, ...links.map(link => link.id)] })
  for (const documentId of ids) decisions.set(documentId, await enforceDocumentRead(exec, { memberships: activeMembershipSource },
    { principalUserId: actor.userId, organizationId: actor.organizationId, documentId, authenticated: true }))
  return decisions
}
export async function caseDocumentReadAllowedIn(tx: RLSTx, actor: { organizationId: string; userId: string }, documentId: string) {
  return (await caseDocumentReadDecisionsIn(tx, actor, [documentId])).get(documentId)?.effect === 'allow'
}
