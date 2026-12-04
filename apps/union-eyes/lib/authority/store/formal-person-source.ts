import type {FormalPersonIdentityResolution} from '../represented-member-identity'
import {AuthorityStoreError,isPrincipalId,type SqlExecutor} from './executor'

/** Only the fixed source-owned, session-bound case projection is accepted. Unexpected transport
 * remains an infrastructure error; it must not become an empty person or a successful read.
 */
export async function readFormalPersonIdentity(exec:SqlExecutor,organizationId:string,caseId:string):Promise<FormalPersonIdentityResolution>{
 const rows=(await exec.query<{identity:unknown}>(
  'SELECT public.ue_case_represented_identity_v1($1::uuid,$2::uuid) AS identity',[organizationId,caseId])).rows
 if(rows.length!==1)throw new Error('Formal person identity source transport unavailable')
 const v=rows[0].identity
 // NULL is the fixed SQL function's explicit session/tenant/source denial. A missing
 // helper/ACL still throws from the query and is never disguised as business denial.
 if(v===null)throw new AuthorityStoreError('DENIED','Current canonical case identity source is not authorized')
 if(!v||typeof v!=='object'||Array.isArray(v))throw new Error('Formal person identity source unavailable')
 const value=v as Record<string,unknown>
 const reasons=['person_identity_requires_review','canonical_standing_not_current',null]
 if(Object.keys(value).length!==7||!['consistent','principalUserId','knownCanonicalUserId','basis','currentCanonicalStanding','reason','identityLineageSha256'].every(key=>Object.prototype.hasOwnProperty.call(value,key))||typeof value.consistent!=='boolean'||typeof value.currentCanonicalStanding!=='boolean'
  ||!['explicit_canonical','verified_legacy_canonical','governed_reconciliation','unresolved'].includes(String(value.basis))
  ||(value.identityLineageSha256!==null&&(typeof value.identityLineageSha256!=='string'||!/^[a-f0-9]{64}$/.test(value.identityLineageSha256)))
  ||!reasons.includes(value.reason as typeof reasons[number])
  ||(value.principalUserId!==null&&!isPrincipalId(value.principalUserId))
  ||(value.knownCanonicalUserId!==null&&!isPrincipalId(value.knownCanonicalUserId))
  ||(value.principalUserId!==null&&(!value.consistent||!value.currentCanonicalStanding||value.basis==='unresolved'
   ||value.principalUserId!==value.knownCanonicalUserId)))throw new Error('Malformed formal person identity source')
 return value as unknown as FormalPersonIdentityResolution
}
