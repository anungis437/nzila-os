/** Test-only admission of a standard owned canonical clone; never an operator fallback for application work. */
import assert from 'node:assert/strict'
import { nativeActionUrl } from '../../scripts/runtime/native-canonical-fixture'
export function assertOperationalOwnedClone(operatorValue:string){
 const operator=new URL(operatorValue)
 assert.ok(['postgres:','postgresql:'].includes(operator.protocol))
 assert.ok(['127.0.0.1','localhost','[::1]'].includes(operator.hostname),'Owned native clone must use loopback')
 assert.match(decodeURIComponent(operator.pathname.slice(1)),/^ue_native_[A-Za-z0-9_]+$/)
 assert.ok(operator.username&&operator.password&&!operator.search&&!operator.hash)
 assert.ok(process.env.UE_NATIVE_OPERATOR_URL===operatorValue,'Explicit owned operator contract required')
 assert.ok(process.env.UE_AUTHORITY_COMBINED_URL===operatorValue,'Canonical authority must use the same owned clone')
 const values=[nativeActionUrl('union_eyes_runtime',operatorValue),nativeActionUrl('union_eyes_system',operatorValue),process.env.AUTH_DATABASE_URL,process.env.AUTH_SYSTEM_DATABASE_URL]
 const principals=new Set([operator.username])
 for(const value of values){
  assert.ok(value,'All four restricted native credentials are required')
  const restricted=new URL(value)
  assert.ok(['postgres:','postgresql:'].includes(restricted.protocol))
  assert.equal(restricted.host,operator.host);assert.equal(restricted.pathname,operator.pathname)
  assert.ok(restricted.username&&restricted.password&&!restricted.search&&!restricted.hash)
  assert.ok(!principals.has(restricted.username),'Operator/runtime/system/auth/auth-system identities must be distinct')
  principals.add(restricted.username)
 }
 assert.equal(principals.size,5)
}
