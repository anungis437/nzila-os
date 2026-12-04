/** Actual restricted PG transport proof. Imported only by native qualification and the private prebuild probe. */
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {sql} from 'drizzle-orm'
import {db} from '@nzila/db'
import {evaluateCatalogAdmission,CATALOG_POSTGRES_VERSION_QUERY} from '../../lib/operations/catalog-admission'
import {admissionQueries,type CatalogRow} from '../../lib/operations/catalog-admission-core.mjs'
import {canonicalAdmissionQueriesForMajor} from '../../lib/operations/canonical-catalog-admission'
import {catalogSnapshotExecutor,compileCatalogSnapshot} from '../../lib/operations/catalog-admission-batch'
import {canonicalPostgresMajor} from '../../../../packages/db/src/auth-storage-authority/membership-semantics'
import readContract from '../../lib/operations/__fixtures__/catalog-admission-pg16-read-contract.json'
type Execute=(statement:string)=>Promise<CatalogRow[]>
export const NATIVE_CATALOG_TRANSACTION_IDENTITY_QUERY=`SELECT session_user::text AS login,current_user::text AS role,
 pg_catalog.pg_backend_pid() AS backend_pid,pg_catalog.transaction_timestamp()::text AS transaction_started,
 pg_catalog.current_setting('transaction_read_only') AS read_only,pg_catalog.current_setting('transaction_isolation') AS isolation,pg_catalog.current_setting('jit') AS jit`
/** Real default pool, one repeatable-read transaction. Operation errors roll back its SET LOCAL role.
 * This is a test transport seam, never an authority or expected-catalogue producer. */
export async function withNativeCatalogReadOnlySnapshot<T>(operation:(execute:Execute)=>Promise<T>){
 return db.transaction(async tx=>{
  await tx.execute(sql.raw('SET LOCAL ROLE union_eyes_runtime'))
  await tx.execute(sql.raw('SET LOCAL jit=off'))
  const execute:Execute=async statement=>Array.from(await tx.execute(sql.raw(statement))) as CatalogRow[]
  const before=await execute(NATIVE_CATALOG_TRANSACTION_IDENTITY_QUERY)
  assert.equal(before.length,1);assert.equal(before[0].role,'union_eyes_runtime');assert.equal(before[0].read_only,'on');assert.equal(before[0].isolation,'repeatable read');assert.equal(before[0].jit,'off')
  assert.equal(typeof before[0].login,'string');assert.equal(typeof before[0].backend_pid,'number');assert.equal(typeof before[0].transaction_started,'string')
  const value=await operation(execute)
  assert.deepEqual(await execute(NATIVE_CATALOG_TRANSACTION_IDENTITY_QUERY),before,'Every serial source read must retain one real transaction/backend identity')
  return{value,identity:before[0]}
 },{accessMode:'read only',isolationLevel:'repeatable read'})
}
/** Preserve every source slot, including duplicate SQL identities. Envelopes contain only real engine rows. */
export async function collectNativeCatalogSourceSnapshot(execute:Execute,statements:readonly string[]){
 const envelope:CatalogRow[]=[]
 for(const [index,statement]of statements.entries()){
  const result=await execute(compileCatalogSnapshot([statement]));catalogSnapshotExecutor([statement],result)
  envelope.push({...result[0],query_index:index})
 }
 return catalogSnapshotExecutor(statements,envelope)
}
export async function proveNativeCatalogReadTransport(){
 assert.equal(process.env.UE_CANONICAL_BOOTSTRAP_V2,'1')
 const url=new URL(process.env.DATABASE_URL??'');assert.ok(['127.0.0.1','localhost'].includes(url.hostname),'Owned local database required')
 const login=decodeURIComponent(url.username)
 const facts=async()=>Array.from(await db.execute(sql.raw("SELECT session_user AS login,current_user AS role,has_schema_privilege(current_user,'public','USAGE') AS public_usage,current_setting('jit') AS jit")))
 const before=await facts();assert.equal(before.length,1);assert.equal(before[0].login,login);assert.equal(before[0].role,login);assert.equal(before[0].public_usage,false)
 // No executor argument: exercise the actual application's single-statement default snapshot first.
 const batched=await evaluateCatalogAdmission();assert.equal(batched.ok,true,batched.violations.join('\n'));assert.equal(batched.applicationReady,false)
 const sourceReads:string[]=[],logicalReads:string[]=[]
 const snapshot=await withNativeCatalogReadOnlySnapshot(async execute=>{
  const version=await execute(CATALOG_POSTGRES_VERSION_QUERY);assert.equal(version.length,1)
  const major=canonicalPostgresMajor(version[0].server_version_num)
  const expected=[...admissionQueries.map(query=>query.sql),...canonicalAdmissionQueriesForMajor(major)]
  const replay=await collectNativeCatalogSourceSnapshot(async statement=>{
   const result=await execute(statement);sourceReads.push(expected[sourceReads.length]);return result
  },expected)
  const serial=await evaluateCatalogAdmission(async statement=>{
   if(statement===CATALOG_POSTGRES_VERSION_QUERY)return version
   logicalReads.push(statement);return replay(statement)
  })
  assert.deepEqual(sourceReads,expected,'Actual serial source reads must preserve the full ordered programme and multiplicities')
  assert.deepEqual([...new Set(logicalReads)].sort(),[...new Set(expected)].sort(),'Inspector must consume the complete closed source snapshot; repeated metadata revalidation uses that same snapshot')
  if(major===16){
   const hash=(statement:string)=>createHash('sha256').update(statement).digest('hex')
   assert.deepEqual(sourceReads.map(hash),readContract.reads.map(read=>read.sha256),'Every ordered actual read must match its independently named frozen source identity, without fixed counts')
  }
  return{serial,major,expectedReads:expected.length}
 })
 assert.deepEqual(snapshot.value.serial,batched)
 assert.deepEqual(await facts(),before,'SET LOCAL role and JIT controls must never escape into pooled unscoped reads')
 let denied=false;try{await db.execute(sql.raw('SELECT id FROM public.claims LIMIT 0'))}catch(error){const e=error as {code?:string;cause?:{code?:string}};denied=e.code==='42501'||e.cause?.code==='42501'}
 assert.equal(denied,true,'Unscoped login must remain unable to read business relations')
 return{postgresMajor:snapshot.value.major,expectedReads:snapshot.value.expectedReads,actualSerialReads:sourceReads.length,logicalInspectorReads:logicalReads.length,
  defaultBatchPassed:true,serialEqualsBatch:true,independentSourceReadContractMatched:snapshot.value.major===16,
  oneSerialReadOnlyTransaction:true,repeatableReadSnapshot:true,stableBackendAndTransactionIdentity:true,allSerialTransactionsReadOnly:true,
  pooledIdentityRestored:true,unscopedBusinessReadRefused:true,businessRowsRead:0}
}
