import { sql,type SQL } from 'drizzle-orm'
import type { RLSTx } from '@/lib/db/with-rls-context'
/** Exact typed scope for audit alias a. JSON prose containing a UUID is never a relationship. */
export function canonicalCaseAuditScopeSql(organizationId:string,caseId:string|SQL){return sql`
 a.organization_id=${organizationId}::uuid AND a.resource_id=${caseId}
 AND (a.resource_type IN('claim','claims','case','cases') OR
  (a.resource_type='grievance' AND a.action='nar.decision.proof'
   AND a.details->'narRecord'->>'resourceId'=${caseId}
   AND a.details->'narRecord'->>'organizationId'=${organizationId}
   AND a.details->'narRecord'->>'decisionType'='union.grievance.intake.submitted'))`}
export const canonicalCaseAuditHeaderSql=sql`a.id,a.audit_id AS "auditId",a.created_at AS "createdAt",
 a.organization_id AS "organizationId",a.user_id AS "userId",a.action,a.resource_type AS "resourceType",a.resource_id AS "resourceId",
 a.content_hash AS "contentHash",a.previous_hash AS "previousHash"`
/** Optional bounds never silently truncate: a bounded caller requests a sentinel and refuses excess rows. */
export async function readCanonicalCaseAudit(tx:RLSTx,organizationId:string,caseId:string,options:{limit?:number;headersOnly?:boolean}={}){
 if(options.limit!==undefined&&(!Number.isInteger(options.limit)||options.limit<1||options.limit>1001))throw new RangeError('CASE_AUDIT_BOUND_INVALID')
 const limit=options.limit===undefined?sql``:sql`LIMIT ${options.limit}`
 const result=await tx.execute(sql`SELECT ${canonicalCaseAuditHeaderSql},CASE WHEN ${options.headersOnly!==true} THEN a.details ELSE NULL END AS details
 FROM public.audit_logs a WHERE ${canonicalCaseAuditScopeSql(organizationId,caseId)} ORDER BY a.created_at DESC,a.id DESC ${limit}`)
 const rows=Array.isArray(result)?result:(result as unknown as {rows?:unknown[]}).rows
 if(!Array.isArray(rows))throw new Error('CASE_AUDIT_RESULT_SHAPE_UNAVAILABLE')
 return rows
}
