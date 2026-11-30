/** Owned native PG16 component orchestration. Controlled identity/case ports;
 * actual0120 restricted-role/FORCE-RLS/concurrency/audit, not canonical HTTP or release proof. */
import assert from 'node:assert/strict'
import {execFileSync,spawnSync} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {createRequire} from 'node:module'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import pg from 'pg'
// The app package's .ts modules are CommonJS under tsx; use its registered
// CJS loader rather than requesting a synthetic ESM named export.
const require=createRequire(import.meta.url)
const {nativePostgres16Image}:typeof import('./native-postgres-image')=require('./native-postgres-image.ts')
const app=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),root=path.resolve(app,'../..')
const selected='db/auth/__tests__/case-decision-concurrency.postgres.test.ts'
const expected=[
 'PG16 restricted-role decision order and audit rollback keeps later append order even when that writer transaction started first, and refuses stale eligible referral',
 'PG16 restricted-role decision order and audit rollback rolls a real restricted-role decision back when its audit is absent',
 'PG16 restricted-role decision order and audit rollback rolls a real restricted-role decision back when its audit is wrong ordinal',
]
const inputs=[selected,'db/auth/__tests__/case-decision-fixtures.ts','db/auth/case-decision-guards.ts','db/auth/case-decision-json-source.ts','db/migrations-platform/0120_case_disposition_adjudicability.sql','scripts/bootstrap-v2/native-postgres-image.ts','scripts/bootstrap-v2/run-case-decision-native.mts','vitest.case-decision-native.config.ts']
const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex')
const sources=()=>Object.fromEntries(inputs.map(name=>[name,sha(readFileSync(path.join(app,name)))]))
const docker=(args:string[])=>execFileSync('docker',args,{encoding:'utf8',timeout:120000}).trim()
async function main(){
 assert.deepEqual(process.argv.slice(2,3),['--out']);assert.equal(process.argv.length,4)
 const out=path.resolve(process.argv[3]);assert.ok(path.isAbsolute(process.argv[3]));mkdirSync(out,{mode:0o700})
 const emit=(name:string,value:unknown)=>writeFileSync(path.join(out,name),JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'})
 const before=sources(),owner=randomUUID(),name='ue-case-decision-'+owner,password=randomUUID(),database='ue_case_decision_component_'+owner.replaceAll('-',''),image=nativePostgres16Image()
 let container:string|undefined,client:pg.Client|undefined,primary:unknown
 const cleanup:unknown[]=[]
 try{
  container=docker(['run','-d','--pull','never','--name',name,'--label','nzila.mission=UE_CASE_DECISION_COMPONENT','--label','nzila.qualification-owner='+owner,'--memory','768m','--cpus','2','--tmpfs','/var/lib/postgresql/data:rw,size=384m','-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD='+password,image])
  for(let attempt=0;;attempt++){try{docker(['exec',container,'pg_isready','-h','127.0.0.1','-U','postgres']);break}catch(error){if(attempt>=120)throw error;await new Promise(resolve=>setTimeout(resolve,100))}}
  const port=Number(docker(['port',container,'5432/tcp']).split(':').at(-1));assert.ok(Number.isInteger(port)&&port>1024&&port<=65535)
  client=new pg.Client({host:'127.0.0.1',port,user:'postgres',password,database:'postgres'});await client.connect()
  const server=(await client.query<{version:string;version_num:string}>('SELECT version(),current_setting(\'server_version_num\') AS version_num')).rows[0]
  assert.ok(Number(server.version_num)>=160000&&Number(server.version_num)<170000)
  await client.query('CREATE ROLE union_eyes_runtime NOLOGIN NOBYPASSRLS NOSUPERUSER;CREATE ROLE union_eyes_system NOLOGIN NOBYPASSRLS NOSUPERUSER;')
  assert.match(database,/^ue_case_decision_component_[a-f0-9]+$/);await client.query('CREATE DATABASE "'+database+'"')
  await client.end();client=undefined
  emit('FIXTURE.json',{classification:'OWNED_PG16_SYNTHETIC_PORT_COMPONENT_ONLY',owner,name,id:container,image,database,host:'127.0.0.1',server,sources:before,canonicalOrInstitutionalOrHttpQualified:false})
  const url=new URL('postgresql://127.0.0.1:'+port+'/'+database);url.username='postgres';url.password=password
  const command=[path.join(root,'node_modules/vitest/vitest.mjs'),'run','--config','vitest.case-decision-native.config.ts',selected,'--maxWorkers=1','--no-file-parallelism','--reporter=json','--outputFile='+path.join(out,'results.json')]
  const environment:NodeJS.ProcessEnv={...process.env,UE_CASE_DECISION_COMPONENT_URL:url.toString(),UE_CASE_DECISION_COMPONENT_CACHE_DIR:path.join(out,'vite-cache')};delete environment.UE_NATIVE_TEMPLATE_URL
  const run=spawnSync(process.execPath,command,{cwd:app,env:environment,encoding:'utf8',timeout:240000,maxBuffer:4*1024*1024})
  writeFileSync(path.join(out,'test.log'),(run.stdout??'')+(run.stderr??''),{mode:0o600,flag:'wx'})
  if(run.error)throw run.error
  const report=JSON.parse(readFileSync(path.join(out,'results.json'),'utf8'))
  const files=report.testResults??[];assert.equal(files.length,1);assert.equal(path.resolve(files[0].name),path.join(app,selected))
  const assertions=files[0].assertionResults??[];assert.deepEqual(assertions.map((row:{fullName:string})=>row.fullName).sort(),[...expected].sort())
  assert.ok(assertions.every((row:{status:string})=>row.status==='passed'));assert.equal(report.numTotalTests,3);assert.equal(report.numPassedTests,3);assert.equal(report.numFailedTests,0);assert.equal(report.numPendingTests,0);assert.equal(report.numTodoTests??0,0);assert.equal(run.status,0)
  assert.deepEqual(sources(),before)
  emit('SELECTION_AND_SOURCE.json',{selected,expected,actual:assertions.map((row:{fullName:string})=>row.fullName),passed:3,skipped:0,sourceBefore:before,sourceAfter:sources()})
 }catch(error){primary=error}
 finally{
  try{await client?.end()}catch(error){cleanup.push(error)}
  if(container)try{
   const [actual]=JSON.parse(docker(['inspect',container]));assert.equal(actual.Id,container);assert.equal(actual.Name,'/'+name);assert.equal(actual.Config.Labels['nzila.mission'],'UE_CASE_DECISION_COMPONENT');assert.equal(actual.Config.Labels['nzila.qualification-owner'],owner)
   docker(['rm','-f','-v',container]);emit('CLEANUP.json',{owner,name,id:container,removed:true})
  }catch(error){cleanup.push(error)}
  try{assert.deepEqual(sources(),before)}catch(error){cleanup.push(error)}
 }
 if(primary||cleanup.length){emit('FAILURE.json',{primary:primary instanceof Error?primary.name:null,cleanupErrors:cleanup.map(error=>error instanceof Error?error.name:'UnknownError'),nativeQualification:'FAILED_OR_UNEXECUTED'});throw new AggregateError([...(primary?[primary]:[]),...cleanup],'OWNED_CASE_DECISION_COMPONENT_FAILED')}
 emit('RECEIPT.json',{classification:'ACTUAL_OWNED_PG16_COMPONENT_NOT_CANONICAL_HTTP_OR_RELEASE',passed:3,skipped:0,exactTestIdentities:expected,sourceUnchanged:true,cleanupCompleted:true})
}
main().catch(()=>{process.stderr.write('OWNED_CASE_DECISION_COMPONENT_FAILED: inspect private output receipts; no native pass is inferred.\n');process.exitCode=1})
