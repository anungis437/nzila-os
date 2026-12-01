import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {stripTypeScriptTypes} from 'node:module'
import {isDeepStrictEqual} from 'node:util'
import {compileFunction} from 'node:vm'
import {qualifyManagedReadAdmission} from './ue-managed-read-admission.mjs'

// Execute the actual unchanged source guard, not a copied verdict or a second
// implementation. Only its two SQL transport constants are controlled ports.
const guardSource=readFileSync(new URL('./union-eyes-companion-source-context.ts',import.meta.url),'utf8')
const start=guardSource.indexOf('async function readInstalledSourceProof(')
const end=guardSource.indexOf('\n}\n',start)+2
assert(start>=0&&end>start,'ACTUAL_INSTALLED_TRANSACTION_GUARD_REQUIRED')
const guard=compileFunction(stripTypeScriptTypes(guardSource.slice(start,end))+'\nreturn readInstalledSourceProof',
  ['CATALOG_INSTALLED_PROFILE_QUERY','CATALOG_INSTALLED_TARGET_QUERY','isDeepStrictEqual'])(
  'CONTROLLED_INSTALLED_ATTESTATION_READ','CONTROLLED_INSTALLED_TARGET_READ',isDeepStrictEqual)

function controlledClient({fault,drift}={}) {
  const events=[], primary=Error('controlled original refusal'), cleanup=Error('controlled rollback refusal')
  let transaction=null, epoch=0
  const target=()=>({databaseOid:'1234',serverStarted:'2026-12-01 00:00:00.000000',serverVersion:160012,
    backendPid:321,transactionStarted:'controlled-'+(transaction??++epoch)})
  const client={query:async statement=>{
    events.push(statement)
    if(statement.startsWith('BEGIN')){transaction=++epoch;if(fault==='begin')throw primary;return{rows:[]}}
    if(statement==='ROLLBACK'){transaction=null;if(fault==='rollback'||fault==='both')throw cleanup;return{rows:[]}}
    if(statement==='COMMIT'){if(fault==='commit')throw primary;transaction=null;return{rows:[]}}
    if(statement==='CONTROLLED_INSTALLED_ATTESTATION_READ'){
      if(fault==='attestation'||fault==='both')throw primary
      return{rows:[{proof:{version:'UE_FIXED_INSTALLED_SOURCE_PROOF/1',target:target()}}]}
    }
    assert.equal(statement,'CONTROLLED_INSTALLED_TARGET_READ')
    if(fault==='target')throw primary
    const value=target()
    if(drift==='backend')value.backendPid++
    if(drift==='transaction')value.transactionStarted+='-different'
    if(drift==='database')value.databaseOid='5678'
    return{rows:[{target:value}]}
  }}
  const evaluate=async execute=>{await guard(execute);if(fault==='admission')return{ok:false,violations:['controlled violation']};return{ok:true,violations:[]}}
  return{client,evaluate,events,primary,cleanup,isIdle:()=>transaction===null}
}
test('reproduces the real guard refusal for separate autocommit attestation and target reads',async()=>{
  const f=controlledClient()
  await assert.rejects(f.evaluate(async statement=>(await f.client.query(statement)).rows),/UE_INSTALLED_SOURCE_DATABASE_TRANSACTION_BINDING_REQUIRED/)
  assert.deepEqual(f.events,['CONTROLLED_INSTALLED_ATTESTATION_READ','CONTROLLED_INSTALLED_TARGET_READ'])
})
test('keeps actual source attestation and target validation on one client/read transaction then commits',async()=>{
  const f=controlledClient();assert.deepEqual(await qualifyManagedReadAdmission(f.client,f.evaluate),{ok:true,violations:[]})
  assert.deepEqual(f.events,['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY','CONTROLLED_INSTALLED_ATTESTATION_READ','CONTROLLED_INSTALLED_TARGET_READ','COMMIT'])
  assert(f.isIdle());assert(f.events.every(sql=>!/^SET|^GRANT|^REVOKE|^INSERT|^UPDATE|^DELETE/.test(sql)))
})
for(const drift of ['backend','transaction','database'])test(`the unchanged source guard still refuses ${drift} drift and rolls back`,async()=>{
  const f=controlledClient({drift});await assert.rejects(qualifyManagedReadAdmission(f.client,f.evaluate),/UE_INSTALLED_SOURCE_DATABASE_TRANSACTION_BINDING_REQUIRED/)
  assert.equal(f.events.at(-1),'ROLLBACK');assert(!f.events.includes('COMMIT'));assert(f.isIdle())
})
for(const fault of ['begin','attestation','target','commit'])test(`preserves the original ${fault} refusal after bounded rollback`,async()=>{
  const f=controlledClient({fault});await assert.rejects(qualifyManagedReadAdmission(f.client,f.evaluate),error=>error===f.primary)
  assert.equal(f.events.at(-1),'ROLLBACK');assert.equal(f.events.filter(sql=>sql==='ROLLBACK').length,1);assert(f.isIdle())
})
test('rejects negative admission and rolls back before any positive result or commit',async()=>{
  const f=controlledClient({fault:'admission'});await assert.rejects(qualifyManagedReadAdmission(f.client,f.evaluate),/PACKAGED_CATALOG_ADMISSION/)
  assert.equal(f.events.at(-1),'ROLLBACK');assert(!f.events.includes('COMMIT'));assert(f.isIdle())
})
test('retains primary and rollback failures together instead of masking either or reporting success',async()=>{
  const f=controlledClient({fault:'both'})
  await assert.rejects(qualifyManagedReadAdmission(f.client,f.evaluate),error=>error instanceof AggregateError&&error.cause===f.primary&&error.errors[0]===f.primary&&error.errors[1]===f.cleanup)
  assert.equal(f.events.at(-1),'ROLLBACK');assert(!f.events.includes('COMMIT'))
})
test('rejects incomplete client/snapshot ports without opening a transaction',async()=>{
  const f=controlledClient()
  await assert.rejects(qualifyManagedReadAdmission({},f.evaluate),/UE_MANAGED_ADMISSION_CLIENT_REQUIRED/)
  await assert.rejects(qualifyManagedReadAdmission(f.client,null),/UE_MANAGED_ADMISSION_SNAPSHOT_REQUIRED/)
  assert.deepEqual(f.events,[])
})
