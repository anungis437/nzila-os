/** Pure fixture credential-boundary validation; these synthetic URLs are never connected. */
import { afterEach,describe,expect,it,vi } from 'vitest'
import { assertOperationalOwnedClone } from './operational-owned-clone'
const operator='postgresql://fixture_operator:synthetic_only@127.0.0.1:54321/ue_native_fixture'
function environment(){
 vi.stubEnv('UE_CANONICAL_BOOTSTRAP_V2','1');vi.stubEnv('UE_NATIVE_OPERATOR_URL',operator);vi.stubEnv('UE_AUTHORITY_COMBINED_URL',operator)
 for(const [name,user] of [['UE_NATIVE_RUNTIME_URL','fixture_runtime'],['UE_NATIVE_SYSTEM_URL','fixture_system'],['AUTH_DATABASE_URL','fixture_auth'],['AUTH_SYSTEM_DATABASE_URL','fixture_auth_system']]){
  const value=new URL(operator);value.username=user;vi.stubEnv(name,value.toString())
 }
}
afterEach(()=>vi.unstubAllEnvs())
describe('owned canonical operational test fixture admission',()=>{
 it('accepts only the standard explicit owned loopback/native4 tuple',()=>{environment();expect(()=>assertOperationalOwnedClone(operator)).not.toThrow()})
 it.each(['UE_NATIVE_RUNTIME_URL','UE_NATIVE_SYSTEM_URL','AUTH_DATABASE_URL','AUTH_SYSTEM_DATABASE_URL'])('rejects absent or operator fallback credentials in %s',key=>{
  environment();vi.stubEnv(key,'');expect(()=>assertOperationalOwnedClone(operator)).toThrow()
  vi.stubEnv(key,operator);expect(()=>assertOperationalOwnedClone(operator)).toThrow()
 })
 it('rejects foreign server/database, duplicate restricted identities and unsupported database prefixes',()=>{
  for(const alter of [(value:URL)=>{value.hostname='remote.invalid'},(value:URL)=>{value.pathname='/ue_native_other'},(value:URL)=>{value.username='fixture_system'}]){
   environment();const value=new URL(process.env.UE_NATIVE_RUNTIME_URL!);alter(value);vi.stubEnv('UE_NATIVE_RUNTIME_URL',value.toString());expect(()=>assertOperationalOwnedClone(operator)).toThrow()
  }
  environment();expect(()=>assertOperationalOwnedClone(operator.replace('ue_native_fixture','live_database'))).toThrow()
 })
})
