/** Process framing/environment controls only. Protocol fixtures issue no source context, witness or database-admission evidence. */
import {it,expect} from 'vitest'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {managedDefaultPoolEnvironment,assertDefaultPoolServerTarget,assertManagedDefaultPoolChildResult,MANAGED_DEFAULT_POOL_PROOF_VERSION} from '../../../../tooling/scripts/lib/ue-v2-managed-default-pool-proof.mjs'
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
