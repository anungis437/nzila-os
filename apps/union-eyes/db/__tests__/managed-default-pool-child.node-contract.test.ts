/** Process framing/environment controls only. Protocol fixtures issue no source context, witness or database-admission evidence. */
import {it,expect} from 'vitest'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {managedDefaultPoolEnvironment,assertDefaultPoolServerTarget,assertManagedDefaultPoolChildResult,MANAGED_DEFAULT_POOL_PROOF_VERSION,managedDefaultPoolFailureDiagnostic} from '../../../../tooling/scripts/lib/ue-v2-managed-default-pool-proof.mjs'
const target={database:'ue_v2_staging',databaseOid:'12345',serverStarted:'2026-11-30 12:00:00.000000',serverVersion:160012}
const url='postgresql://ue_staging_runtime:synthetic-runtime-only@127.0.0.1:55498/ue_v2_staging'
const flags=['defaultBatchPassed','serialEqualsBatch','independentSourceReadContractMatched','oneSerialReadOnlyTransaction','repeatableReadSnapshot','stableBackendAndTransactionIdentity','allSerialTransactionsReadOnly','pooledIdentityRestored','unscopedBusinessReadRefused'] as const
const protocol=()=>({version:MANAGED_DEFAULT_POOL_PROOF_VERSION,passed:true,poolClosed:true,target:{...target},proof:{postgresMajor:16,expectedReads:3,actualSerialReads:3,logicalInspectorReads:4,businessRowsRead:0,defaultBatchPassed:true,serialEqualsBatch:true,independentSourceReadContractMatched:true,oneSerialReadOnlyTransaction:true,repeatableReadSnapshot:true,stableBackendAndTransactionIdentity:true,allSerialTransactionsReadOnly:true,pooledIdentityRestored:true,unscopedBusinessReadRefused:true}})
const processResult=(value=protocol())=>({status:0,signal:null,error:undefined,stdout:JSON.stringify(value)})
it('whitelists only local runtime transport and system execution environment without handing operator/provider credentials to the child',()=>{
 const env=managedDefaultPoolEnvironment({PATH:'/controlled/bin',HOME:'/controlled/home',PGPASSWORD:'operator-secret',SYSTEM_DATABASE_URL:'operator-url',UE_RUNTIME_OPERATOR_DATABASE_URL:'operator-url',AZURE_CLIENT_SECRET:'provider-secret',NODE_OPTIONS:'--require=unreviewed'},url,55498,'/controlled/source')
 expect(env.DATABASE_URL).toBe(url);expect(env.TSX_TSCONFIG_PATH).toBe('/controlled/source/apps/union-eyes/tsconfig.json')
 expect(env.DATABASE_POOL_SIZE).toBe('1');expect(env.UE_CANONICAL_BOOTSTRAP_V2).toBe('1')
 expect(Object.keys(env).sort()).toEqual(['PATH','HOME','TSX_TSCONFIG_PATH','NODE_ENV','UE_ENVIRONMENT','UE_CANONICAL_BOOTSTRAP_V2','DATABASE_POOL_SIZE','DATABASE_URL'].sort())
 expect(JSON.stringify(env)).not.toContain('operator-secret');expect(JSON.stringify(env)).not.toContain('provider-secret')
})
it('refuses remote or mixed targets and startup role/query options rather than inheriting a pool identity',()=>{
 for(const candidate of [url.replace('127.0.0.1','remote.invalid'),url.replace(':55498/',':55499/'),url.replace('/ue_v2_staging','/retained_database'),url.replace('ue_staging_runtime:','uev2admin:'),url+'?options=-c%20role%3Dunion_eyes_runtime',url+'#alternate',url.replace(':synthetic-runtime-only@','@')])expect(()=>managedDefaultPoolEnvironment({},candidate,55498,'/controlled/source')).toThrow()
})
it('accepts only complete actual server identity fields, never a serialized witness or caller mode',()=>{
 expect(assertDefaultPoolServerTarget(target)).toEqual(target)
 for(const wrong of [{...target,database:'retained_database'},{...target,databaseOid:'not-oid'},{...target,serverVersion:150012},{...target,serverVersion:170001},{...target,mode:'managed'},{...target,transactionId:'pretend-witness'}])expect(()=>assertDefaultPoolServerTarget(wrong)).toThrow()
})
it('validates a closed process-message fixture without turning it into installed-source authority',()=>{
 expect(assertManagedDefaultPoolChildResult(processResult(),target)).toEqual(protocol())
})
it('requires successful exit, signal-free completion and a valid exact structured outcome together',()=>{
 for(const wrong of [{...processResult(),status:1},{...processResult(),signal:'SIGTERM'},{...processResult(),error:new Error('controlled process failure')},{...processResult(),stdout:'not-json'},{...processResult(),stdout:JSON.stringify({...protocol(),operatorSupplied:true})}])expect(()=>assertManagedDefaultPoolChildResult(wrong,target)).toThrow()
})
it('refuses every absent or failed genuine-transport result flag and failed pool cleanup',()=>{
 for(const flag of flags){const value=protocol();value.proof[flag]=false;expect(()=>assertManagedDefaultPoolChildResult(processResult(value),target)).toThrow()}
 const value=protocol();value.poolClosed=false;expect(()=>assertManagedDefaultPoolChildResult(processResult(value),target)).toThrow()
})
it('refuses another server, incomplete ordered reads, unsupported version and any business-row read',()=>{
 for(const mutate of [(p:ReturnType<typeof protocol>)=>p.target.databaseOid='54321',(p:ReturnType<typeof protocol>)=>p.proof.actualSerialReads=2,(p:ReturnType<typeof protocol>)=>p.proof.postgresMajor=15,(p:ReturnType<typeof protocol>)=>p.proof.businessRowsRead=1]){const value=protocol();mutate(value);expect(()=>assertManagedDefaultPoolChildResult(processResult(value),target)).toThrow()}
})
it('actual child entry refuses missing owned invocation before source/pool work and redacts untrusted arguments',()=>{
 const entry=fileURLToPath(new URL('../../../../tooling/scripts/lib/ue-v2-managed-default-pool-proof.mjs',import.meta.url)),secret='UNTRUSTED_SECRET_MUST_NOT_ECHO'
 const child=spawnSync(process.execPath,[entry,'--invalid',secret],{encoding:'utf8'})
 expect(child.status).toBe(1);expect(child.stdout).toBe('');expect(child.stderr).not.toContain(secret)
 expect(JSON.parse(child.stderr)).toMatchObject({passed:false,stage:'OWNED_DEFAULT_POOL_PROOF'})
})

// Host simulation covers this pure environment formatter only; no source
// context, installed witness, actual process or database proof is fabricated.
function onPlatform(platform:'darwin'|'linux',work:()=>void){
 const descriptor=Object.getOwnPropertyDescriptor(process,'platform')
 if(!descriptor)throw Error('Actual host platform descriptor required')
 Object.defineProperty(process,'platform',{...descriptor,value:platform})
 try{work()}finally{Object.defineProperty(process,'platform',descriptor)}
}
it('declares only exact bounded Darwin text-encoding metadata and leaves Linux environments closed',()=>{
 const key='__CF_USER_TEXT_ENCODING',value='0x1F5:0x0:0x2'
 onPlatform('darwin',()=>{
  expect(Reflect.get(managedDefaultPoolEnvironment({[key]:value},url,55498,'/controlled/source'),key)).toBe(value)
  expect(Reflect.get(managedDefaultPoolEnvironment({[key]:'0xFFFFFFFF:0Xffffffff:0x00000000'},url,55498,'/controlled/source'),key)).toBe('0xFFFFFFFF:0Xffffffff:0x00000000')
  const output=managedDefaultPoolEnvironment({[key]:value,__CF_OTHER:'untrusted',__CF_USER_TEXT_ENCODING_SQL:'operator-secret',NODE_OPTIONS:'--require=unsafe',UE_RUNTIME_OPERATOR_DATABASE_URL:'operator-url',PGPASSWORD:'provider-secret'},url,55498,'/controlled/source')
  expect(Object.keys(output).filter(name=>name.startsWith('__CF'))).toEqual([key])
  expect(JSON.stringify(output)).not.toMatch(/operator-secret|operator-url|provider-secret|--require=unsafe/)
 })
 onPlatform('linux',()=>expect(managedDefaultPoolEnvironment({[key]:value},url,55498,'/controlled/source')).not.toHaveProperty(key))
})
it('fails closed on every malformed present Darwin metadata value without echoing it',()=>{
 onPlatform('darwin',()=>{
  for(const value of ['',null,undefined,42,'1:2:3','0x1:0x2','0xG:0x0:0x0','0x100000000:0x0:0x0','0x0:0x0:0x0:0x0','0x0:0x0:0x0\n',' 0x0:0x0:0x0','postgresql://operator:PRIVATE_SECRET@retained.invalid/db']){
   try{managedDefaultPoolEnvironment({__CF_USER_TEXT_ENCODING:value},url,55498,'/controlled/source');throw Error('Malformed metadata unexpectedly accepted')}
   catch(error){expect(String(error)).toContain('UE_DEFAULT_POOL_CHILD_CF_ENCODING_INVALID');expect(String(error)).not.toContain('PRIVATE_SECRET')}
  }
 })
})
it('reports only a fixed phase safe name code and invariant prefix without arbitrary error detail',()=>{
 const error={name:'AssertionError',code:'ERR_ASSERTION',message:'UE_DEFAULT_POOL_CHILD_UNDECLARED_ENVIRONMENT:postgresql://operator:PRIVATE_SECRET@retained.invalid/db',stack:'PRIVATE_SECRET stack'}
 const diagnostic=managedDefaultPoolFailureDiagnostic(error,'ENVIRONMENT')
 expect(diagnostic).toEqual({version:MANAGED_DEFAULT_POOL_PROOF_VERSION,passed:false,stage:'OWNED_DEFAULT_POOL_PROOF',phase:'ENVIRONMENT',name:'AssertionError',code:'ERR_ASSERTION',invariant:'UE_DEFAULT_POOL_CHILD_UNDECLARED_ENVIRONMENT'})
 expect(JSON.stringify(diagnostic)).not.toContain('PRIVATE_SECRET')
 const malicious=managedDefaultPoolFailureDiagnostic({name:'Error\nPRIVATE_SECRET',code:'postgresql://PRIVATE_SECRET',message:'postgresql://PRIVATE_SECRET',stack:'PRIVATE_SECRET'},'PRIVATE_SECRET')
 expect(malicious).toMatchObject({phase:'UNKNOWN',name:'Error',code:null,invariant:null})
 expect(JSON.stringify(malicious)).not.toContain('PRIVATE_SECRET')
})
it('preserves safe nonzero child failure metadata while refusing every failure and ignoring malicious streams',()=>{
 const diagnostic=managedDefaultPoolFailureDiagnostic({name:'AssertionError',code:'ERR_ASSERTION',message:'UE_DEFAULT_POOL_CHILD_CF_ENCODING_INVALID'},'ENVIRONMENT')
 expect(()=>assertManagedDefaultPoolChildResult({...processResult(),status:1,stderr:JSON.stringify(diagnostic)},target)).toThrow('UE_DEFAULT_POOL_CHILD_NONZERO_EXIT:ENVIRONMENT:AssertionError:ERR_ASSERTION:UE_DEFAULT_POOL_CHILD_CF_ENCODING_INVALID')
 for(const stderr of ['postgresql://operator:PRIVATE_SECRET@retained.invalid/db',JSON.stringify({...diagnostic,password:'PRIVATE_SECRET'}),JSON.stringify({...diagnostic,name:'PRIVATE_SECRET://unsafe',code:'postgresql://PRIVATE_SECRET',invariant:'postgresql://PRIVATE_SECRET',phase:'PRIVATE_SECRET'})]){
  try{assertManagedDefaultPoolChildResult({...processResult(),status:1,stderr},target);throw Error('Nonzero child unexpectedly accepted')}
  catch(error){expect(String(error)).toContain('UE_DEFAULT_POOL_CHILD_NONZERO_EXIT');expect(String(error)).not.toContain('PRIVATE_SECRET')}
 }
 expect(assertManagedDefaultPoolChildResult(processResult(),target)).toEqual(protocol())
})
