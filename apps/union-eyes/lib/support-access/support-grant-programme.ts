/** Availability only. Current source admission verifies complete code/ACL/policy/trigger identities separately. */
import {sql} from 'drizzle-orm'
import {ApiError} from '@/lib/api/errors'
import type {RLSTx} from '@/lib/db/with-rls-context'
export async function requireSupportGrantProgramme(tx:Pick<RLSTx,'execute'>){
 const result=await tx.execute(sql`SELECT to_regprocedure('public.ue_support_grant_audit_guard()') IS NOT NULL
  AND to_regprocedure('public.ue_support_grant_audit_immutable()') IS NOT NULL
  AND EXISTS(SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.ue_support_access_grants') AND attname='authority_protocol_version' AND NOT attisdropped) AS present`)
 const rows=(Array.isArray(result)?result:(result as unknown as {rows:Array<{present:boolean}>}).rows) as Array<{present:boolean}>
 if(rows[0]?.present!==true)throw ApiError.capabilityUnavailable('Verified support consent storage is unavailable in this environment')
}
