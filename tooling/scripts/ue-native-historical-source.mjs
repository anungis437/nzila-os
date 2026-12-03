import{publishedDependencyExports}from'./lib/ue-historical-module-namespace.mjs';
/** Owned native fixture compiler. No admission-target client, data or expected catalog is accepted.
 * Launch only after the proposed helper/source changes are applied and the whole source input is frozen. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn,spawnSync,execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath,pathToFileURL } from 'node:url'
const ROOT=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..')
const sha=value=>createHash('sha256').update(value).digest('hex'),ref=file=>({path:file,sha256:sha(fs.readFileSync(file))})
const [planPath,planSha]=process.argv.slice(2)
assert.ok(planPath&&planSha,'Root-reviewed execution plan path+digest required; no default native target is chosen')
assert.match(planSha,/^[a-f0-9]{64}$/);assert.equal(ref(planPath).sha256,planSha)
const plan=JSON.parse(fs.readFileSync(planPath)),W=plan.repoRoot,D=path.dirname(planPath)
assert.equal(plan.version,'REVIEWED_HISTORICAL_SOURCE_PREIMAGE_EXECUTION/1');assert.equal(plan.role,'INDEPENDENT_SOURCE_COMPILER')
assert.equal(W,ROOT)
assert.match(plan.runtimeId,/^hist-src-[a-z0-9-]{1,22}$/)
assert.ok(Number.isInteger(plan.port)&&plan.port>1024&&plan.port<65536)
assert.equal(plan.initialFreeBytesRequired,8*1024**3);assert.equal(plan.watchdogFreeBytes,2.5*1024**3)
assert.equal(plan.applicationOr54Qualification,false)
assert.equal(process.env.TSX_TSCONFIG_PATH,path.join(W,'apps/union-eyes/tsconfig.json'),'Explicit source app config required before any native resource')
assert.ok(!process.env.UE_DB_RESTORE_SNAPSHOT_URL&&process.env.UE_LINEAGE_REPLAY_OVERRIDE!=='1','Independent source compilation cannot restore or replay another lineage')
assert.ok(!process.env.DJANGO_SETTINGS_MODULE||process.env.DJANGO_SETTINGS_MODULE==='config.settings','Only shipped Django source settings may construct the source compiler')
assert.equal(plan.executionAuthorized,true)
const PORT_INSPECTOR=process.platform==='darwin'?'/usr/sbin/lsof':'/usr/bin/lsof'
fs.accessSync(PORT_INSPECTOR,fs.constants.F_OK|fs.constants.X_OK)
assert.equal(fs.statSync(PORT_INSPECTOR).isFile(),true,'Absolute listener inspector must be an executable file before full source snapshot')
const {sourceSnapshot,assertSource}=await import('./lib/ue-historical-native-state.mjs')
assert.equal(ref(plan.sourceSnapshot.path).sha256,plan.sourceSnapshot.sha256)
const frozen=JSON.parse(fs.readFileSync(plan.sourceSnapshot.path));const before=sourceSnapshot(W);assertSource(frozen,before)
const git=args=>execFileSync('git',args,{cwd:W,maxBuffer:64*1024*1024}),index=sha(git(['ls-files','--stage','-z']))
assert.equal(index,plan.indexDigest)
const changed=()=>[...new Set([...git(['diff','--name-only','HEAD']).toString().trim().split('\n'),...git(['ls-files','--others','--exclude-standard']).toString().trim().split('\n')].filter(Boolean))].sort()
assert.deepEqual(changed(),Object.keys(plan.changedPathHashes).sort())
for(const [name,expected]of Object.entries(plan.changedPathHashes))assert.equal(sha(fs.readFileSync(path.join(W,name))),expected)
const free=()=>Number(fs.statfsSync(W).bavail)*Number(fs.statfsSync(W).bsize)
const initialFree=free();assert.ok(initialFree>=plan.initialFreeBytesRequired,'Unchanged8GiB initial admission guard')
const state=path.join(W,'.ue-runtime/runs',plan.runtimeId),name='ue-runtime-pg-'+plan.runtimeId
assert.equal(fs.existsSync(state),false,'Source compiler must use a never-used owned runtime id, not reset/reuse')
const names=spawnSync('docker',['ps','--all','--quiet','--filter','name=^/'+name+'$'],{encoding:'utf8'});assert.equal(names.status,0,'Docker absence inspection must succeed');assert.equal(names.stdout.trim(),'','Source compiler name already exists; no --fresh reset is allowed')
const listener=spawnSync(PORT_INSPECTOR,['-nP','-iTCP:'+plan.port,'-sTCP:LISTEN'],{stdio:'ignore'});assert.ok([0,1].includes(listener.status),'Listener absence inspection must succeed');assert.equal(listener.status,1,'Source compiler listener is occupied')
assertSource(before,sourceSnapshot(W));assert.equal(index,sha(git(['ls-files','--stage','-z'])))
const output=plan.outputDirectory;assert.ok(path.isAbsolute(output)&&path.resolve(output)===output&&path.dirname(output)===D,'Output must be a new direct child of this reviewed private controller directory');assert.equal(fs.existsSync(output),false,'Use a new immutable execution directory')
fs.mkdirSync(output,{mode:0o700})
const stdoutFile=output+'/shipped-constructor.private.log',stderrFile=output+'/shipped-constructor.stderr.private.log'
const stdout=fs.openSync(stdoutFile,'wx',0o600),stderr=fs.openSync(stderrFile,'wx',0o600)
let child,watchdog,timeout,forceTimeout,watchdogTerminated=false,constructorTimedOut=false,minFree=initialFree
const record={classification:'INDEPENDENT_SOURCE_COMPILER_NOT_ADMISSION_TARGET',startedAt:new Date().toISOString(),plan:ref(planPath),sourceSnapshot:plan.sourceSnapshot,runtimeId:plan.runtimeId,port:plan.port,initialFree,sourceCompilerConstructed:false,sourcePreimagePublished:false,admissionTargetObservationsUsed:false,original54Executed:false,stagingTouched:false,productionTouched:false}
try {
  child=spawn(process.execPath,['--import','tsx','tooling/scripts/ue-runtime-up.mjs','db','--legacy-bootstrap','--fresh','--historical-qualification-prefix','--runtime-id',plan.runtimeId,'--port-db',String(plan.port),'--postgres-version','16'],{cwd:W,env:{...process.env,TSX_TSCONFIG_PATH:path.join(W,'apps/union-eyes/tsconfig.json')},stdio:['ignore',stdout,stderr],detached:true})
  timeout=setTimeout(()=>{constructorTimedOut=true;try{process.kill(-child.pid,'SIGTERM')}catch{};forceTimeout=setTimeout(()=>{try{process.kill(-child.pid,'SIGKILL')}catch{}},10000)},180000)
  watchdog=setInterval(()=>{const available=free();minFree=Math.min(minFree,available);if(available<plan.watchdogFreeBytes&&!watchdogTerminated){watchdogTerminated=true;try{process.kill(-child.pid,'SIGTERM')}catch{} }},1000)
  const code=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',(exit,signal)=>resolve({exit,signal}))})
  clearInterval(watchdog);clearTimeout(timeout);if(forceTimeout)clearTimeout(forceTimeout);fs.closeSync(stdout);fs.closeSync(stderr);record.constructorOutcome=code;record.watchdogTerminated=watchdogTerminated
  record.constructorTimedOut=constructorTimedOut;assert.equal(constructorTimedOut,false,'Owned source constructor180s timeout; preserve target')
  assert.equal(watchdogTerminated,false,'Owned source constructor stopped by disk watchdog; preserve target')
  assert.equal(code.exit,0,'Shipped source constructor failed; preserve this owned target and logs, no reset/reuse')
  assertSource(before,sourceSnapshot(W));assert.deepEqual(changed(),Object.keys(plan.changedPathHashes).sort());assert.equal(index,sha(git(['ls-files','--stage','-z'])))
  const actual=JSON.parse(execFileSync('docker',['inspect',name],{encoding:'utf8'}))[0]
  const {nativePostgres16Image}=publishedDependencyExports(await import(pathToFileURL(W+'/apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts')),['nativePostgres16Image'])
  const helper=await import(pathToFileURL(W+'/tooling/scripts/lib/ue-historical-qualification.mjs'))
  helper.validateHistoricalOwnedContainer(actual,{container:name,port:String(plan.port)},fs.readFileSync(W+'/.ue-runtime/runtime-owner.txt','utf8').trim(),nativePostgres16Image())
  const {deriveRuntimeCredentials,runtimeDatabaseUrl}=await import('./lib/ue-runtime-canonical-auth.mjs');const secret=JSON.parse(fs.readFileSync(W+'/.ue-runtime/secrets.json')).db;const operatorUrl=runtimeDatabaseUrl({database:'ue_runtime',port:plan.port,credential:deriveRuntimeCredentials(secret).operator});const pg=createRequire(W+'/package.json')('pg'),client=new pg.Client({connectionString:operatorUrl})
  const {compileHistoricalProtocolSource}=await import(pathToFileURL(W+'/tooling/scripts/lib/ue-historical-protocol-source-v1.mjs'))
  const {admissionQueries,historicalProtocolQueries,assessHistoricalProtocolAdmission}=await import(pathToFileURL(W+'/tooling/scripts/lib/ue-historical-protocol-admission-v1.mjs'))
  const {historicalProtocolCatalogProgramme,observeHistoricalProtocolCatalogue,historicalPreimageDigest,HISTORICAL_PREIMAGE_VERSION}=await import(pathToFileURL(W+'/tooling/scripts/lib/ue-historical-protocol-preimage-v1.mjs'))
  const profile=await compileHistoricalProtocolSource(W),programme=await historicalProtocolCatalogProgramme(W)
  await client.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL search_path=pg_catalog,public')
    const identity=(await client.query("SELECT current_database() AS database,current_user::text AS actor,current_setting('server_version_num')::int AS version")).rows[0]
    assert.equal(identity.database,'ue_runtime');assert.equal(identity.actor,'uev2admin');assert.ok(identity.version>=160000&&identity.version<170000)
    const prefix=await helper.assertExactHistoricalQualificationPrefix(client,{repoRoot:W}),snapshots={}
    for(const query of [...admissionQueries,...historicalProtocolQueries])snapshots[query.name]=(await client.query(query.sql)).rows
    const envelope=assessHistoricalProtocolAdmission(profile,snapshots,'INDEPENDENT_SOURCE_COMPILER_ONLY')
    assert.equal(envelope.ok,true,'Independent source output does not satisfy its immutable953+released-prefix envelope')
    const objects=await observeHistoricalProtocolCatalogue(client,programme)
    await client.query('ROLLBACK')
    const artifact={version:HISTORICAL_PREIMAGE_VERSION,postgresMajor:16,sourceDefinitionSha256:profile.definitionSha256,authorityOverlayDigest:profile.contract.digest,sourceCompiler:{role:'INDEPENDENT_SOURCE_COMPILER',fresh:true,runtimeId:plan.runtimeId,containerId:actual.Id,image:nativePostgres16Image(),sourceSnapshot:plan.sourceSnapshot,constructorLog:ref(stdoutFile),constructorStderr:ref(stderrFile)},sourcePrefix:prefix,queryDigest:programme.queryDigest,queries:programme.queries,inspector:programme.inspector,namespaceCoverage:programme.namespaceCoverage,namespaceCoverageDigest:programme.namespaceCoverageDigest,constructionInputs:programme.constructionInputs,catalogueDigest:historicalPreimageDigest(objects),objects,admissionTargetObservationsUsed:false,originalCases:54,original54Executed:false,outOfContext:profile.outOfContext,applicationReady:false}
    const file=output+'/INDEPENDENT_SOURCE_PROTOCOL_PREIMAGE.json';fs.writeFileSync(file,JSON.stringify(artifact,null,2)+'\n',{flag:'wx',mode:0o600})
    record.sourceCompilerConstructed=true;record.sourcePreimagePublished=true;record.artifact=ref(file);record.completeExpectedObjects=objects.length;record.sourceEnvelope=envelope;record.prefix=prefix
  }finally{await client.end()}
}catch(error){record.failure=String(error?.stack??error);throw error}
finally {
  if(watchdog)clearInterval(watchdog);if(timeout)clearTimeout(timeout);if(forceTimeout)clearTimeout(forceTimeout);record.minimumObservedFreeBytes=minFree
  let guardError
  try {assertSource(before,sourceSnapshot(W));assert.deepEqual(changed(),Object.keys(plan.changedPathHashes).sort());assert.equal(index,sha(git(['ls-files','--stage','-z'])));record.fullSourceScopeAndIndexHeld=true}
  catch(error){guardError=error;record.fullSourceScopeAndIndexHeld=false;record.sourceGuardFailure=String(error?.stack??error)}
  record.finishedAt=new Date().toISOString()
  const file=output+'/ACTUAL_SOURCE_COMPILER_PROCESS.json';fs.writeFileSync(file,JSON.stringify(record,null,2)+'\n',{flag:'wx',mode:0o600})
  process.stdout.write(JSON.stringify({receipt:ref(file),sourcePreimagePublished:record.sourcePreimagePublished,original54Executed:false})+'\n')
  if(guardError)throw guardError
}
