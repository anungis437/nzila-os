/** A download holds its current principal and complete document/case read set through signing and audit settlement. */
import type { RLSTx } from '@/lib/db/with-rls-context'
import { drizzleExecutor } from '@/lib/authority/store/route-adapter'
import { lockAuthorityReadSet } from '@/lib/authority/store/read-lock'

export async function lockDocumentDownloadIn(tx: RLSTx, actor: { organizationId: string; userId: string }, documentId: string) {
  const exec = drizzleExecutor(tx)
  const links = (await exec.query<{ id: string }>(`SELECT DISTINCT linked_entity_id::text AS id FROM public.document_links
    WHERE organization_id=$1::uuid AND document_id=$2::uuid AND linked_entity_type::text IN('case','grievance')`, [actor.organizationId, documentId])).rows
  const delegationId = (await exec.query<{ id: string | null }>(
    "SELECT NULLIF(current_setting('app.authority_delegation_id',true),'') AS id")).rows[0]?.id ?? null
  await lockAuthorityReadSet(exec, { principalUserId: actor.userId, organizationId: actor.organizationId,
    resourceIds: [documentId, ...links.map(link => link.id)], delegationId })
}
