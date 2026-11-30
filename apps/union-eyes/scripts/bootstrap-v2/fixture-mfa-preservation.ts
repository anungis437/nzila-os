/** Private fixture readback only. Every MFA field except the two normal use
 * timestamps stays in the database fingerprint, including future source fields.
 * No encrypted credential or recovery material is returned by this query.
 */
import assert from 'node:assert/strict'

export const FIXTURE_MFA_SNAPSHOT_SQL=`SELECT m.user_id,
 md5((to_jsonb(m)-'last_used_at'-'updated_at')::text) AS authority_hash,
 m.last_used_at,m.updated_at,
 (SELECT count(*)::int FROM user_management.mfa_challenges c
  WHERE c.user_id=m.user_id AND c.method='totp' AND c.consumed_at IS NOT NULL) AS consumed_totp
 FROM user_management.mfa_totp m WHERE m.user_id=ANY($1::text[]) ORDER BY m.user_id`

export interface FixtureMfaSnapshot{
 user_id:string;authority_hash:string;last_used_at:Date|string|null;updated_at:Date|string|null;consumed_totp:number
}
const instant=(value:Date|string|null)=>{
 if(value===null)return null
 const result=value instanceof Date?value.getTime():Date.parse(value)
 assert.ok(Number.isFinite(result),'FINITE_MFA_USAGE_TIME_REQUIRED');return result
}
/** Login success must be independently observed through real consumed TOTP
 * challenges. A clock change alone is never an authentication receipt.
 */
export function assertFixtureMfaPreserved(before:readonly FixtureMfaSnapshot[],after:readonly FixtureMfaSnapshot[],loggedIn:ReadonlySet<string>){
 assert.equal(new Set(before.map(row=>row.user_id)).size,before.length,'EXACT_MFA_IDENTITY_SET_REQUIRED')
 assert.equal(new Set(after.map(row=>row.user_id)).size,after.length,'EXACT_MFA_IDENTITY_SET_REQUIRED')
 const stable=(rows:readonly FixtureMfaSnapshot[])=>rows.map(row=>({user_id:row.user_id,authority_hash:row.authority_hash})).sort((a,b)=>a.user_id.localeCompare(b.user_id))
 assert.deepEqual(stable(after),stable(before),'MFA_CREDENTIAL_ENROLLMENT_RECOVERY_OR_IDENTITY_CHANGED')
 for(const id of loggedIn)assert.ok(before.some(row=>row.user_id===id),'MFA_LOGIN_ACTOR_NOT_IN_SNAPSHOT')
 for(const old of before){
  const row=after.find(row=>row.user_id===old.user_id)!
  assert.match(row.authority_hash,/^[0-9a-f]{32}$/i,'COMPLETE_MFA_AUTHORITY_FINGERPRINT_REQUIRED')
  assert.ok(Number.isInteger(old.consumed_totp)&&old.consumed_totp>=0&&Number.isInteger(row.consumed_totp)&&row.consumed_totp>=0,'ACTUAL_MFA_CONSUMPTION_COUNT_REQUIRED')
  const oldUsed=instant(old.last_used_at),used=instant(row.last_used_at),oldUpdated=instant(old.updated_at),updated=instant(row.updated_at)
  if(loggedIn.has(row.user_id)){
   assert.ok(row.consumed_totp>=old.consumed_totp+1,'ACTUAL_NEW_CONSUMED_TOTP_CHALLENGE_REQUIRED')
   assert.ok(used!==null&&updated!==null,'SUCCESSFUL_MFA_USAGE_TIME_REQUIRED')
   if(oldUsed!==null)assert.ok(used>=oldUsed,'MFA_LAST_USED_TIME_REGRESSED')
   if(oldUpdated!==null)assert.ok(updated>=oldUpdated,'MFA_UPDATED_TIME_REGRESSED')
  }else{
   assert.deepEqual({used,updated,consumed:row.consumed_totp},{used:oldUsed,updated:oldUpdated,consumed:old.consumed_totp},'UNRELATED_MFA_USAGE_CHANGED')
  }
 }
}
