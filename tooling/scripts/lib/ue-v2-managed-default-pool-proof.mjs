/** Fixed owned local proof child: actual production default pool, no operator or custom executor. */
import assert from 'node:assert/strict'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {realpathSync} from 'node:fs'
import {createRequire} from 'node:module'
import {spawnSync} from 'node:child_process'
export const MANAGED_DEFAULT_POOL_PROOF_VERSION='UE_OWNED_MANAGED_DEFAULT_POOL_PROOF/1'
const ownFile=fileURLToPath(import.meta.url)
const ownRoot=path.resolve(path.dirname(ownFile),'../../..')
const flags=['defaultBatchPassed','serialEqualsBatch','independentSourceReadContractMatched','oneSerialReadOnlyTransaction','repeatableReadSnapshot','stableBackendAndTransactionIdentity','allSerialTransactionsReadOnly','pooledIdentityRestored','unscopedBusinessReadRefused']
export function assertDefaultPoolServerTarget(target){
 assert.ok(target&&typeof target==='object'&&!Array.isArray(target))
 assert.deepEqual(Object.keys(target).sort(),['database','databaseOid','serverStarted','serverVersion'])
 assert.equal(target.database,'ue_v2_staging');assert.match(target.databaseOid,/^[0-9]+$/)
 assert.ok(typeof target.serverStarted==='string'&&target.serverStarted.length>0&&target.serverStarted.length<=80)
 assert.ok(Number.isInteger(target.serverVersion)&&target.serverVersion>=160000&&target.serverVersion<170000)
 return target
}
export function managedDefaultPoolEnvironment(base,runtimeUrl,port,candidateRoot){
 assert.ok(path.isAbsolute(candidateRoot));assert.ok(Number.isInteger(port)&&port>=1024&&port<=65535)
 const url=new URL(runtimeUrl)
 assert.equal(url.protocol,'postgresql:');assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,String(port));assert.equal(url.pathname,'/ue_v2_staging')
 assert.equal(decodeURIComponent(url.username),'ue_staging_runtime');assert.ok(url.password.length>0);assert.equal(url.search,'');assert.equal(url.hash,'')
 const env=Object.fromEntries(['PATH','HOME','TMPDIR','LANG','LC_ALL','TZ','SYSTEMROOT','WINDIR'].filter(name=>typeof base[name]==='string').map(name=>[name,base[name]]))
 return {...env,TSX_TSCONFIG_PATH:path.join(candidateRoot,'apps/union-eyes/tsconfig.json'),NODE_ENV:'production',UE_ENVIRONMENT:'staging',UE_CANONICAL_BOOTSTRAP_V2:'1',DATABASE_POOL_SIZE:'1',DATABASE_URL:url.toString()}
}
/** Wire/result validation only: no source context or installed witness is accepted from JSON. */
export function assertManagedDefaultPoolChildResult(child,expectedTarget){
 assertDefaultPoolServerTarget(expectedTarget)
 assert.equal(child.error,undefined,'UE_DEFAULT_POOL_CHILD_PROCESS_ERROR');assert.equal(child.signal,null,'UE_DEFAULT_POOL_CHILD_SIGNAL');assert.equal(child.status,0,'UE_DEFAULT_POOL_CHILD_NONZERO_EXIT')
 const result=JSON.parse(child.stdout.trim())
 assert.deepEqual(Object.keys(result).sort(),['passed','poolClosed','proof','target','version'])
 assert.equal(result.version,MANAGED_DEFAULT_POOL_PROOF_VERSION);assert.equal(result.passed,true);assert.equal(result.poolClosed,true)
 assert.deepEqual(assertDefaultPoolServerTarget(result.target),expectedTarget,'UE_DEFAULT_POOL_CHILD_TARGET_MISMATCH')
 assert.ok(result.proof&&typeof result.proof==='object'&&!Array.isArray(result.proof));assert.deepEqual(Object.keys(result.proof).sort(),['postgresMajor','expectedReads','actualSerialReads','logicalInspectorReads','businessRowsRead',...flags].sort());assert.equal(result.proof.postgresMajor,16)
 assert.ok(Number.isInteger(result.proof.logicalInspectorReads)&&result.proof.logicalInspectorReads>0)
 assert.ok(Number.isInteger(result.proof.expectedReads)&&result.proof.expectedReads>0);assert.equal(result.proof.actualSerialReads,result.proof.expectedReads);assert.equal(result.proof.businessRowsRead,0)
 for(const flag of flags)assert.equal(result.proof[flag],true,'UE_DEFAULT_POOL_CHILD_REQUIRED_'+flag)
 return result
}
/** The caller has already attested this client/endpoint to its parent-created owned fixture. */
export function runManagedDefaultPoolProof({runtimeUrl,port,target,candidateRoot,baseEnvironment=process.env}){
 assert.equal(realpathSync(candidateRoot),realpathSync(ownRoot),'UE_DEFAULT_POOL_EXACT_CURRENT_SOURCE_REQUIRED')
 assertDefaultPoolServerTarget(target)
 const require=createRequire(path.join(candidateRoot,'package.json'))
 const child=spawnSync(process.execPath,['--import',require.resolve('tsx'),ownFile,'--owned-managed-default-pool',String(port),JSON.stringify(target)],{
  cwd:candidateRoot,env:managedDefaultPoolEnvironment(baseEnvironment,runtimeUrl,port,candidateRoot),encoding:'utf8',timeout:120000,maxBuffer:4*1024*1024,
 })
 return assertManagedDefaultPoolChildResult(child,target)
}
async function main(){
 const [operation,portText,targetText,...extra]=process.argv.slice(2)
 assert.equal(operation,'--owned-managed-default-pool');assert.equal(extra.length,0);assert.match(portText,/^[0-9]+$/)
 const port=Number(portText),expected=assertDefaultPoolServerTarget(JSON.parse(targetText))
 const env=managedDefaultPoolEnvironment(process.env,process.env.DATABASE_URL,port,ownRoot)
 assert.equal(process.env.TSX_TSCONFIG_PATH,env.TSX_TSCONFIG_PATH);assert.equal(process.env.UE_RUNTIME_OPERATOR_DATABASE_URL,undefined)
 for(const name of Object.keys(process.env))assert.ok(Object.hasOwn(env,name),'UE_DEFAULT_POOL_CHILD_UNDECLARED_ENVIRONMENT')
 for(const [name,value]of Object.entries(env))assert.equal(process.env[name],value,'UE_DEFAULT_POOL_CHILD_ENVIRONMENT_BINDING')
 const require=createRequire(path.join(ownRoot,'package.json')),load=require('tsx/cjs/api').require
 let db,result={version:MANAGED_DEFAULT_POOL_PROOF_VERSION,passed:false,poolClosed:false,target:null,proof:null}
 try{
  ;({db}=load(path.join(ownRoot,'packages/db/src/index.ts'),import.meta.url))
  const {sql}=require('drizzle-orm')
  const {CURRENT_ADMISSION_TARGET_QUERY}=load(path.join(ownRoot,'tooling/scripts/lib/union-eyes-current-metadata-observation.ts'),import.meta.url)
  const target=async()=>{const rows=Array.from(await db.execute(sql.raw(CURRENT_ADMISSION_TARGET_QUERY)));assert.equal(rows.length,1);const row=rows[0];return assertDefaultPoolServerTarget({database:row.database,databaseOid:row.databaseOid,serverStarted:row.serverStarted,serverVersion:row.serverVersion})}
  assert.deepEqual(await target(),expected,'UE_DEFAULT_POOL_INITIAL_SERVER_MISMATCH')
  const {proveNativeCatalogReadTransport}=load(path.join(ownRoot,'apps/union-eyes/db/__tests__/catalog-admission-native-check.ts'),import.meta.url)
  const proof=await proveNativeCatalogReadTransport()
  assert.deepEqual(await target(),expected,'UE_DEFAULT_POOL_FINAL_SERVER_MISMATCH')
  result={...result,passed:true,target:expected,proof}
 }finally{
  if(db){assert.equal(typeof db.$client?.end,'function');await db.$client.end({timeout:5});result.poolClosed=true}
  if(result.passed){assertManagedDefaultPoolChildResult({status:0,signal:null,stdout:JSON.stringify(result)},expected);console.log(JSON.stringify(result))}
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===ownFile)main().catch(error=>{console.error(JSON.stringify({version:MANAGED_DEFAULT_POOL_PROOF_VERSION,passed:false,stage:'OWNED_DEFAULT_POOL_PROOF',name:error.name,code:typeof error.code==='string'&&/^[A-Z0-9_]{1,64}$/.test(error.code)?error.code:null}));process.exitCode=1})
