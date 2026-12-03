import {sqlIn} from '@/lib/db/sql-in'
/**
 * One READ COMMITTED SQL snapshot for every selected case/notes/audit header; final authorization stays live.
 * Linked case documents are captured as canonical class facts only (never titles, names, locations or bytes) so the
 * service can decide and record each one through the shared restricted-class withholding decision.
 */
import { sql } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
import { caseHistoryVisibility } from '@/lib/cases/case-authorization'
import {
  canonicalCaseAuditScopeSql,
  canonicalCaseAuditHeaderSql,
} from '@/lib/cases/case-evidence-query'
export interface ExitDocumentClassFacts {
  id: string
  uploadedBy: string | null
  privacyLabel: string | null
  containsLegalPrivilege: boolean
  thirdPartySensitive: boolean
}
interface CapturedRow {
  caseId: string
  caseRecord: Record<string, unknown>
  notes: Record<string, unknown>[]
  auditTrail: Record<string, unknown>[]
  documentClassFacts: ExitDocumentClassFacts[]
  tooLarge: boolean
  sourceSnapshot: string
  capturedAt: string
}
export async function readExitCaseProjectionsIn(
  tx: RLSTx,
  organizationId: string,
  publicCaseIds: readonly string[],
) {
  if (
    !publicCaseIds.length ||
    publicCaseIds.length > 10 ||
    new Set(publicCaseIds).size !== publicCaseIds.length ||
    publicCaseIds.some((id) => !/^[a-f0-9-]{36}$/.test(id))
  )
    throw new RangeError('TENANT_EXIT_SOURCE_SCOPE_REFUSED')
  const result = await tx.execute(sql`SELECT c.claim_id::text AS "caseId",
  jsonb_build_object('claimId',c.claim_id,'organizationId',c.organization_id,'claimNumber',c.claim_number,'claimType',c.claim_type,'status',c.status,'priority',c.priority,
   'incidentDate',c.incident_date,'location',CASE WHEN octet_length(c.location)<=16384 THEN c.location ELSE NULL END,
   'description',CASE WHEN octet_length(c.description)<=131072 THEN c.description ELSE NULL END,
   'desiredOutcome',CASE WHEN octet_length(c.desired_outcome)<=131072 THEN c.desired_outcome ELSE NULL END,
   'filedDate',c.filed_date,'resolvedAt',c.resolved_at,'closedAt',c.closed_at,'createdAt',c.created_at,'updatedAt',c.updated_at) AS "caseRecord",
  coalesce(n.rows,'[]'::jsonb) AS notes,coalesce(a.rows,'[]'::jsonb) AS "auditTrail",coalesce(d.rows,'[]'::jsonb) AS "documentClassFacts",
  (coalesce(octet_length(c.location),0)>16384 OR coalesce(octet_length(c.description),0)>131072 OR coalesce(octet_length(c.desired_outcome),0)>131072 OR n.count>200 OR coalesce(n.too_large,false) OR a.count>200 OR d.count>200) AS "tooLarge",
  pg_current_snapshot()::text AS "sourceSnapshot",to_char(statement_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "capturedAt"
 FROM public.claims c
 LEFT JOIN LATERAL(SELECT count(*) AS count,bool_or(octet_length(message)>16384) AS too_large,
  jsonb_agg(jsonb_build_object('id',id,'updateId',update_id,'claimId',c.claim_id,'updateType',update_type,
   'message',CASE WHEN octet_length(message)<=16384 THEN message ELSE NULL END,'createdBy',created_by,'isInternal',is_internal,'visibilityScope',visibility_scope,'createdAt',created_at)
   ORDER BY created_at DESC,id DESC) AS rows
  FROM(SELECT id,update_id,update_type,message,created_by,is_internal,visibility_scope,created_at FROM public.claim_updates
   WHERE claim_id=c.id AND ${caseHistoryVisibility('internal')} ORDER BY created_at DESC,id DESC LIMIT 201) limited_notes)n ON true
 LEFT JOIN LATERAL(SELECT count(*) AS count,jsonb_agg(to_jsonb(headers) ORDER BY "createdAt" DESC,id DESC) AS rows
  FROM(SELECT ${canonicalCaseAuditHeaderSql} FROM public.audit_logs a
   WHERE ${canonicalCaseAuditScopeSql(organizationId, sql`c.claim_id::text`)} ORDER BY a.created_at DESC,a.id DESC LIMIT 201)headers)a ON true
 LEFT JOIN LATERAL(SELECT count(*) AS count,jsonb_agg(jsonb_build_object('id',facts.id,'uploadedBy',facts.uploaded_by,'privacyLabel',facts.privacy_label,
   'containsLegalPrivilege',facts.contains_legal_privilege,'thirdPartySensitive',facts.third_party_sensitive) ORDER BY facts.id) AS rows
  FROM(SELECT DISTINCT doc.id::text AS id,doc.uploaded_by,doc.privacy_label::text AS privacy_label,COALESCE(doc.contains_legal_privilege,false) AS contains_legal_privilege,
   (COALESCE(doc.contains_medical_sensitive,false) OR COALESCE(doc.medical_sensitive,false) OR COALESCE(doc.disciplinary_sensitive,false) OR COALESCE(doc.member_pii,false)) AS third_party_sensitive
   FROM public.documents doc JOIN public.document_links link ON link.organization_id=doc.organization_id AND link.document_id=doc.id
   WHERE doc.organization_id=c.organization_id AND doc.status='active' AND doc.deleted_at IS NULL
    AND link.linked_entity_type::text='case' AND link.linked_entity_id=c.claim_id ORDER BY 1 LIMIT 201)facts)d ON true
 WHERE c.organization_id=${organizationId}::uuid AND ${sqlIn(sql`c.claim_id`, publicCaseIds)} ORDER BY c.claim_id`)
  const rows = (
    Array.isArray(result) ? result : (result as unknown as { rows: CapturedRow[] }).rows
  ) as CapturedRow[]
  if (rows.some((row) => row.tooLarge)) throw new RangeError('TENANT_EXIT_SOURCE_TOO_LARGE')
  const first = rows[0]
  if (
    first &&
    rows.some(
      (row) => row.sourceSnapshot !== first.sourceSnapshot || row.capturedAt !== first.capturedAt,
    )
  )
    throw new Error('TENANT_EXIT_SOURCE_SNAPSHOT_INCOHERENT')
  return {
    cases: new Map(
      rows.map(({ caseId, caseRecord, notes, auditTrail, documentClassFacts }) => [
        caseId,
        { caseRecord, notes, auditTrail, documentClassFacts },
      ]),
    ),
    sourceCapture: first
      ? {
          contract: 'single_read_committed_statement' as const,
          snapshot: first.sourceSnapshot,
          capturedAt: first.capturedAt,
        }
      : null,
  }
}
