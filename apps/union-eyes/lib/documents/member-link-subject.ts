/** The member a `member` link names, resolved on the server. The caller is the subject only through their own active membership row. */
import type { SqlExecutor } from '@/lib/authority/store/executor'

/**
 * Documents for which the caller is the subject of every `member` link: the link names the caller's own active, undeleted
 * membership in this organization (by membership id or principal id). A link naming anyone else, a removed membership or
 * another tenant never makes the caller a subject.
 */
export async function memberSubjectDocumentIdsIn(exec: SqlExecutor, organizationId: string, userId: string, documentIds: readonly string[]) {
  const ids = [...new Set(documentIds)]
  if (!ids.length || !userId) return new Set<string>()
  const rows = (await exec.query<{ id: string }>(`SELECT DISTINCT l.document_id::text AS id FROM public.document_links l
    WHERE l.organization_id=$1::uuid AND l.document_id=ANY($2::uuid[]) AND l.linked_entity_type::text='member'
      AND NOT EXISTS(SELECT FROM public.document_links k WHERE k.organization_id=l.organization_id AND k.document_id=l.document_id
        AND k.linked_entity_type::text='member' AND NOT EXISTS(SELECT FROM public.organization_members m
          WHERE m.organization_id=k.organization_id AND m.user_id=$3 AND m.status='active' AND m.deleted_at IS NULL
            AND (m.id=k.linked_entity_id OR m.user_id=k.linked_entity_id::text)))`,
  [organizationId, ids, userId])).rows
  return new Set(rows.map((row) => row.id))
}
