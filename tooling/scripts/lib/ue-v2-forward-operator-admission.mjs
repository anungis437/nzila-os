/** Read-only actual Git/GitHub observations for the existing CHG gate.
 * No caller transport/boolean, admission issuance, Azure access or secret reads. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {createHash,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {pathToFileURL} from 'node:url'
import {canonicalJson} from './union-eyes-deployment-safety.mjs'
import {STAGING_SOURCE_ADMISSION_SCOPES,STAGING_SOURCE_REQUIRED_CONTEXTS,STAGING_SOURCE_SECURITY_CHECKS} from './union-eyes-v2-staging-release.mjs'
const REPOSITORY='anungis437/nzila-os',FLOOR=3*1024**3
export const OBSERVATION_ARCHIVE_LIMITS=Object.freeze({zipBytes:256*1024**2,fileBytes:128*1024**2,totalBytes:512*1024**2,entries:4096,ratio:1000})
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const identifier=value=>{assert(typeof value==='string'&&/^[1-9][0-9]{0,19}$/.test(value),'OBSERVATION_ID_REQUIRED');return String(value)}
const commit=value=>{assert.match(value,/^[a-f0-9]{40}$/);return value}
const digest=value=>assert.match(value,/^[a-f0-9]{64}$/)
const floor=(directory,reserve=0)=>{const x=fs.statfsSync(directory);assert(x.bavail*x.bsize>=FLOOR+reserve,'OBSERVATION_THREE_GIB_REQUIRED')}
export class StagingObservationRefusal extends Error {
 constructor(defects){super('UE_STAGING_SOURCE_OBSERVATION_REFUSED:'+defects.join(';'));this.name='StagingObservationRefusal';this.defects=[...defects]}
}
function ownedDirectory(){
 const parent=fs.realpathSync(os.tmpdir());floor(parent)
 const directory=fs.mkdtempSync(path.join(parent,'ue-chg-source-observation-'));fs.chmodSync(directory,0o700)
 const nonce=randomUUID(),marker=path.join(directory,'.observation-owner.json')
 fs.writeFileSync(marker,JSON.stringify({nonce,directory}),{flag:'wx',mode:0o600})
 let disposed=false
 return{directory,dispose(){if(disposed)return;const stat=fs.lstatSync(directory);assert(stat.isDirectory()&&!stat.isSymbolicLink());assert.equal(path.dirname(fs.realpathSync(directory)),parent);assert.deepEqual(JSON.parse(fs.readFileSync(marker,'utf8')),{nonce,directory});fs.rmSync(directory,{recursive:true});disposed=true}}
}
/** The CLI never shells interpolated values or prints command errors/tokens. */
function actualIO(repoRoot){
 assert(path.isAbsolute(repoRoot));assert(fs.lstatSync(repoRoot).isDirectory())
 const env={...process.env,GH_HOST:'github.com',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'}
 const run=(command,args,extra={})=>execFileSync(command,args,{cwd:repoRoot,env,stdio:['ignore','pipe','pipe'],maxBuffer:32*1024**2,timeout:120000,...extra})
 const git=args=>run('git',['--no-optional-locks',...args])
 assert(/^(?:https:\/\/github\.com\/anungis437\/nzila-os(?:\.git)?|git@github\.com:anungis437\/nzila-os\.git)$/.test(git(['remote','get-url','origin']).toString().trim()),'OBSERVATION_REPOSITORY_REQUIRED')
 const api=endpoint=>JSON.parse(run('gh',['api','--hostname','github.com',endpoint]))
 const pages=endpoint=>JSON.parse(run('gh',['api','--hostname','github.com','--paginate','--slurp',endpoint]))
 const main=api('repos/'+REPOSITORY+'/git/ref/heads/main').object.sha;commit(main)
 function onMain(source){
  commit(source)
  if(source===main)return true
  const comparison=api('repos/'+REPOSITORY+'/compare/'+source+'...'+main)
  return comparison.base_commit?.sha===source&&comparison.merge_base_commit?.sha===source&&comparison.behind_by===0&&['ahead','identical'].includes(comparison.status)
 }
 return{repoRoot,run,git,api,pages,onMain,main}
}
export function observedStagingArtifactDefects(reference,artifact,run){
 const defects=[]
 if(!reference||typeof reference.id!=='string'||!/^[1-9][0-9]{0,19}$/.test(reference.id)||!/^[a-f0-9]{64}$/.test(reference.sha256??'')||!artifact||String(artifact.id)!==String(reference.id)||artifact.name!==reference.name||artifact.digest!=='sha256:'+reference.sha256||artifact.expired!==false)defects.push('ARTIFACT_ID_NAME_DIGEST_OR_EXPIRY_DIFFERS')
 if(!Number.isSafeInteger(artifact?.size_in_bytes)||artifact.size_in_bytes<1||artifact.size_in_bytes>OBSERVATION_ARCHIVE_LIMITS.zipBytes)defects.push('ARTIFACT_ARCHIVE_SIZE_REFUSED')
 const created=Date.parse(artifact?.created_at),started=Date.parse(run?.run_started_at),ended=Date.parse(run?.updated_at)
 if(!Number.isFinite(created)||!Number.isFinite(started)||!Number.isFinite(ended)||created<started||created>ended||(artifact?.workflow_run&&String(artifact.workflow_run.id)!==String(run?.id)))defects.push('ARTIFACT_ATTEMPT_PROVENANCE_DIFFERS')
 return defects
}
export function observedStagingSourceCheckDefects(observation){
 const defects=[],source=observation?.sourceSha
 if(!/^[a-f0-9]{40}$/.test(source??'')||!Array.isArray(observation?.requiredContexts)||observation.requiredContexts.length!==16||new Set(observation.requiredContexts).size!==16||!STAGING_SOURCE_REQUIRED_CONTEXTS.every(name=>observation.requiredContexts.includes(name))||!Array.isArray(observation?.checkRuns)||!Array.isArray(observation?.statuses))return['ACTUAL_SOURCE_CHECK_SURFACE_REQUIRED']
 for(const policy of[...STAGING_SOURCE_REQUIRED_CONTEXTS.map(name=>({name,appId:15368})),...STAGING_SOURCE_SECURITY_CHECKS]){
  const check=observation.checkRuns.filter(row=>row?.name===policy.name&&row?.head_sha===source&&row?.app?.id===policy.appId).sort((left,right)=>Date.parse(right.started_at??right.completed_at)-Date.parse(left.started_at??left.completed_at)||Number(right.id)-Number(left.id))[0]
  if(!check||!/^[1-9][0-9]{0,19}$/.test(String(check.id))||check.status!=='completed'||check.conclusion!=='success'||!Number.isFinite(Date.parse(check.started_at))||!Number.isFinite(Date.parse(check.completed_at)))defects.push('CHECK_NOT_PASSED:'+policy.name)
  const status=observation.statuses.filter(row=>row?.context===policy.name).sort((left,right)=>Date.parse(right.updated_at)-Date.parse(left.updated_at)||Number(right.id)-Number(left.id))[0]
  if(status&&(!Number.isFinite(Date.parse(status.updated_at))||(status.sha!==undefined&&status.sha!==source)||((!check||Date.parse(status.updated_at)>=Date.parse(check.completed_at??check.started_at))&&status.state!=='success')))defects.push('STATUS_NOT_PASSED:'+policy.name)
 }
 return defects
}
async function sourceCheckObservations(io,source){
 commit(source)
 const location='tooling/ci/merge-authority/surface.mjs',bytes=io.git(['show',source+':'+location])
 // Never execute arbitrary Git bytes: the trusted local contract must be exact C.
 assert.equal(sha(fs.readFileSync(path.join(io.repoRoot,location))),sha(bytes),'OBSERVATION_SOURCE_CONTRACT_DIFFERS')
 const surface=await import(pathToFileURL(path.join(io.repoRoot,location)).href)
 const actual=io.api('repos/'+REPOSITORY+'/git/commits/'+source)
 const tree=io.git(['rev-parse',source+'^{tree}']).toString().trim();assert.equal(actual.sha,source);assert.equal(actual.tree?.sha,tree)
 return{sourceSha:source,requiredContexts:[...surface.CANONICAL_CONTEXTS.map(row=>row.name),...surface.SECRET_AUTHORITY_CONTEXTS],
  checkRuns:io.pages('repos/'+REPOSITORY+'/commits/'+source+'/check-runs?filter=latest&per_page=100').flatMap(page=>page.check_runs),
  statuses:io.pages('repos/'+REPOSITORY+'/commits/'+source+'/statuses?per_page=100').flat(),
  sourceContract:{path:location,sha256:sha(bytes)},mainSha:io.main,mainContained:io.onMain(source),applicationTreeSha:tree}
}
/** Observation only, useful for a real failed-source negative proof. Never issues authority. */
export async function loadStagingSourceCheckObservations(source,{repoRoot}){
 try{return await sourceCheckObservations(actualIO(repoRoot),source)}catch{throw new StagingObservationRefusal(['ACTUAL_SOURCE_CHECK_OBSERVATION_FAILED'])}
}
const SAFE_ZIP_PYTHON=String.raw`
import hashlib,json,os,re,stat,sys,unicodedata,zipfile
os.umask(0o077)
archive,target,expected,size,limits=sys.argv[1:]
limits=json.loads(limits)
def reject(code):raise ValueError(code)
def floor():
 x=os.statvfs(target)
 if x.f_bavail*x.f_frsize<3*1024**3:reject('ZIP_THREE_GIB_REQUIRED')
try:
 flags=os.O_RDONLY|getattr(os,'O_NOFOLLOW',0)
 descriptor=os.open(archive,flags)
 with os.fdopen(descriptor,'rb') as stream:
  metadata=os.fstat(stream.fileno())
  if not stat.S_ISREG(metadata.st_mode) or metadata.st_size!=int(size) or metadata.st_size>limits['zipBytes']:reject('ZIP_SIZE_DIFFERS')
  digest=hashlib.sha256()
  for chunk in iter(lambda:stream.read(1024*1024),b''):digest.update(chunk)
  if digest.hexdigest()!=expected:reject('ZIP_DIGEST_DIFFERS')
  stream.seek(0)
  with zipfile.ZipFile(stream) as package:
   entries=package.infolist()
   if not entries or len(entries)>limits['entries']:reject('ZIP_ENTRY_COUNT_REFUSED')
   names=set();files=set();total=0
   for entry in entries:
    name=entry.orig_filename;parts=name.rstrip('/').split('/')
    if name!=entry.filename or len(name.encode('utf8'))>1024 or len(parts)>32 or not name or '\\' in name or '\x00' in name or name.startswith('/') or re.match(r'^[A-Za-z]:',name) or any(part in ('','.','..')for part in parts):reject('ZIP_ENTRY_PATH_REFUSED')
    normalized=unicodedata.normalize('NFC','/'.join(parts)).casefold()
    if normalized in names:reject('ZIP_DUPLICATE_ENTRY_REFUSED')
    names.add(normalized)
    kind=stat.S_IFMT(entry.external_attr>>16)
    if kind not in (0,stat.S_IFREG,stat.S_IFDIR) or (kind==stat.S_IFDIR and not entry.is_dir()) or (kind==stat.S_IFREG and entry.is_dir()) or stat.S_ISLNK(entry.external_attr>>16):reject('ZIP_LINK_OR_SPECIAL_ENTRY_REFUSED')
    if entry.flag_bits&1 or entry.compress_type not in (zipfile.ZIP_STORED,zipfile.ZIP_DEFLATED):reject('ZIP_ENCODING_REFUSED')
    if entry.file_size>limits['fileBytes'] or entry.file_size<0 or entry.compress_size<0 or (entry.file_size and entry.file_size/max(entry.compress_size,1)>limits['ratio']):reject('ZIP_ENTRY_SIZE_OR_RATIO_REFUSED')
    total+=entry.file_size
    if total>limits['totalBytes']:reject('ZIP_TOTAL_SIZE_REFUSED')
    if not entry.is_dir():files.add(normalized)
   for name in names:
    parts=name.split('/')
    if any('/'.join(parts[:n])in files for n in range(1,len(parts))):reject('ZIP_FILE_DIRECTORY_CONFLICT')
   observed=0;rows=[]
   for entry in entries:
    destination=os.path.join(target,*entry.filename.rstrip('/').split('/'))
    if os.path.commonpath((os.path.realpath(target),os.path.realpath(destination)))!=os.path.realpath(target):reject('ZIP_ENTRY_ESCAPE_REFUSED')
    if entry.is_dir():os.makedirs(destination,mode=0o700,exist_ok=True);continue
    os.makedirs(os.path.dirname(destination),mode=0o700,exist_ok=True)
    count=0;digest=hashlib.sha256()
    with package.open(entry)as source,open(destination,'xb')as output:
     os.chmod(destination,0o600)
     for chunk in iter(lambda:source.read(1024*1024),b''):
      count+=len(chunk);observed+=len(chunk)
      if count>limits['fileBytes'] or observed>limits['totalBytes']:reject('ZIP_STREAM_SIZE_REFUSED')
      floor();output.write(chunk);digest.update(chunk)
    if count!=entry.file_size:reject('ZIP_ENTRY_SIZE_DIFFERS')
    rows.append({'name':entry.filename,'bytes':count,'sha256':digest.hexdigest()})
   print(json.dumps({'ok':True,'zipSha256':expected,'zipBytes':metadata.st_size,'uncompressedBytes':observed,'files':rows}))
except BaseException as error:
 code=str(error)if re.fullmatch(r'ZIP_[A-Z0-9_]+',str(error))else'ZIP_EXTRACTION_REFUSED'
 print(json.dumps({'ok':False,'code':code}));sys.exit(1)
`
/** Actual ZIP bytes and safe owned extraction, not trust in gh's name-based unzip. */
export function extractStagingObservationZip(archive,{sha256,zipBytes}){
 digest(sha256);assert(Number.isSafeInteger(zipBytes)&&zipBytes>0&&zipBytes<=OBSERVATION_ARCHIVE_LIMITS.zipBytes)
 const input=fs.lstatSync(archive);assert(input.isFile()&&!input.isSymbolicLink(),'OBSERVATION_ZIP_REGULAR_FILE_REQUIRED')
 const owned=ownedDirectory(),directory=path.join(owned.directory,'contents');fs.mkdirSync(directory,{mode:0o700})
 try{
  let report
  try{report=JSON.parse(execFileSync('python3',['-I','-c',SAFE_ZIP_PYTHON,archive,directory,sha256,String(zipBytes),JSON.stringify(OBSERVATION_ARCHIVE_LIMITS)],{stdio:['ignore','pipe','pipe'],timeout:120000,maxBuffer:4*1024**2}).toString())}
  catch(error){let code='ZIP_EXTRACTION_REFUSED';try{const failed=JSON.parse(String(error.stdout));if(/^ZIP_[A-Z0-9_]+$/.test(failed.code))code=failed.code}catch{}throw new StagingObservationRefusal([code])}
  assert.equal(report.ok,true);assert.equal(report.zipSha256,sha256);assert.equal(report.zipBytes,zipBytes);floor(directory)
  return{directory,report,dispose:()=>owned.dispose()}
 }catch(error){try{owned.dispose()}catch(cleanup){throw new AggregateError([error,cleanup],'Observation archive extraction and owned cleanup failed')}throw error}
}
function readArtifactFile(directory,name,limit=OBSERVATION_ARCHIVE_LIMITS.fileBytes){
 assert(!path.isAbsolute(name)&&!name.includes('\\')&&!name.split('/').some(part=>!part||part==='.'||part==='..'))
 let current=directory
 for(const part of name.split('/')){current=path.join(current,part);const stat=fs.lstatSync(current);assert(!stat.isSymbolicLink(),'OBSERVATION_ARTIFACT_SYMLINK_REFUSED')}
 const stat=fs.lstatSync(current);assert(stat.isFile()&&stat.size<=limit,'OBSERVATION_ARTIFACT_FILE_SIZE_OR_KIND_REFUSED');return fs.readFileSync(current)
}
function observeRun(io,runId,attempt){
 const id=identifier(runId);assert(Number.isSafeInteger(attempt)&&attempt>0)
 const base='repos/'+REPOSITORY+'/actions/runs/'+id
 return{run:io.api(base+'/attempts/'+attempt),jobs:io.pages(base+'/attempts/'+attempt+'/jobs?per_page=100').flatMap(page=>page.jobs),artifacts:io.pages(base+'/artifacts?per_page=100').flatMap(page=>page.artifacts)}
}
export function observedStagingRunDefects(observed,{id,attempt,workflow,source,jobs,scope}){
 const defects=[],run=observed?.run
 if(String(run?.id)!==String(id)||run?.run_attempt!==attempt||run?.path!==workflow||run?.head_sha!==source||run?.repository?.full_name!==REPOSITORY||run?.head_repository?.full_name!==REPOSITORY||run?.status!=='completed'||run?.conclusion!=='success')defects.push('RUN_NOT_QUALIFIED:'+scope)
 for(const name of jobs){const matches=Array.isArray(observed?.jobs)?observed.jobs.filter(job=>job?.name===name):[];if(matches.length!==1||matches[0].status!=='completed'||matches[0].conclusion!=='success'||(matches[0].run_id!==undefined&&String(matches[0].run_id)!==String(id))||(matches[0].head_sha!==undefined&&matches[0].head_sha!==source)||(matches[0].run_attempt!==undefined&&matches[0].run_attempt!==attempt))defects.push('JOB_NOT_PASSED:'+scope+':'+name)}
 return defects
}
function expectedArtifactNames(scope,source,id,attempt){
 return({ci:[`coverage-reports-${id}-union-eyes`],repositoryFive:[`repository-five-${source}`],native:[`ue-native-pg-16-${source}`],
  managedPreservation:[`ue-forward-upgrade-proof-${id}`],servedSource:[`ue-v2-next-engineering-${source}-${attempt}`,`ue-http-runtime-${source}`],
  security:[`ue-security-regression-${source}`],e2e:[...[1,2,3,4].map(shard=>`ue-e2e-worker-${id}-${attempt}-${shard}`),'ue-e2e-shard-receipt']})[scope]
}
function preflightReferences(admission){
 const scopes=Object.keys(STAGING_SOURCE_ADMISSION_SCOPES),source=commit(admission.applicationSourceSha)
 assert.equal(admission.schema,'UE_CHG_STAGING_SOURCE_ADMISSION/1');assert.equal(admission.environment,'STAGING');assert.equal(admission.productionAuthorized,false);assert.equal(admission.dataResetAuthorized,false)
 for(const map of[admission.ciRunIds,admission.ciRunAttempts,admission.ciArtifacts])assert(map&&Object.keys(map).length===scopes.length&&scopes.every(scope=>Object.hasOwn(map,scope)))
 const ids=[]
 for(const scope of scopes){
  const id=identifier(admission.ciRunIds[scope]),attempt=admission.ciRunAttempts[scope],wanted=expectedArtifactNames(scope,source,id,attempt),refs=admission.ciArtifacts[scope]
  assert(Number.isSafeInteger(attempt)&&attempt>0);ids.push(id);assert(Array.isArray(refs)&&refs.length===wanted.length&&new Set(refs.map(row=>row.id)).size===refs.length)
  assert.deepEqual(refs.map(row=>row.name).sort(),wanted.sort());for(const ref of refs){identifier(ref.id);digest(ref.sha256)}
 }
 ids.push(identifier(admission.applicationBuildRunId));assert.equal(new Set(ids).size,scopes.length+1);assert(Number.isSafeInteger(admission.applicationBuildRunAttempt)&&admission.applicationBuildRunAttempt>0)
 const ref=admission.releaseManifestArtifact;identifier(ref.id);digest(ref.sha256);digest(ref.manifestFileSha256);assert.equal(ref.name,'ue-v2-staging-release-manifest-'+source)
}
export async function loadStagingSourceAdmissionObservations(admission,{repoRoot}){
 const cleanups=[],archives=[],downloaded=new Map();let primary,zipTotal=0,uncompressedTotal=0
 try{
  preflightReferences(admission)
  const io=actualIO(repoRoot),source=commit(admission.applicationSourceSha),checks=await sourceCheckObservations(io,source)
  const failed=observedStagingSourceCheckDefects(checks);if(!checks.mainContained)failed.push('APPLICATION_SOURCE_NOT_ON_MAIN')
  if(failed.length)throw new StagingObservationRefusal(failed)
  const planBytes=io.git(['show',source+':docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json']),plan=JSON.parse(planBytes)
  const application={sourceSha:source,treeSha:checks.applicationTreeSha,planFileSha256:sha(planBytes),planDigest:sha(JSON.stringify(plan)),mainContained:checks.mainContained}
  const runs={}
  for(const[scope,policy]of Object.entries(STAGING_SOURCE_ADMISSION_SCOPES)){
   runs[scope]=observeRun(io,admission.ciRunIds[scope],admission.ciRunAttempts[scope])
   const jobs=[...policy.jobs]
   if(scope==='e2e'){assert(['pull_request','push'].includes(runs[scope].run.event));if(runs[scope].run.event==='push')assert.equal(runs[scope].run.head_branch,'main');jobs.push(...[1,2,3,4].map(shard=>`${runs[scope].run.event==='pull_request'?'UE PR E2E worker':'UE E2E worker'} (${shard}/4)`))}
   failed.push(...observedStagingRunDefects(runs[scope],{id:admission.ciRunIds[scope],attempt:admission.ciRunAttempts[scope],workflow:policy.path,source,jobs,scope}))
  }
  runs.build=observeRun(io,admission.applicationBuildRunId,admission.applicationBuildRunAttempt)
  const buildWorkflowMainContained=io.onMain(commit(runs.build.run.head_sha))
  failed.push(...observedStagingRunDefects(runs.build,{id:admission.applicationBuildRunId,attempt:admission.applicationBuildRunAttempt,workflow:'.github/workflows/ue-v2-staging-build.yml',source:runs.build.run.head_sha,jobs:['UE V2 Staging Build · Plan','UE V2 Staging Build · Build, push, manifest'],scope:'build'}))
  if(!buildWorkflowMainContained)failed.push('BUILD_WORKFLOW_NOT_ON_MAIN')
  // Validate every declared artifact against its own exact run before reading
  // any ZIP. An unrelated private artifact cannot reach a receipt oracle.
  for(const[scope,references]of[...Object.entries(admission.ciArtifacts),['build',[admission.releaseManifestArtifact]]])for(const reference of references){
   const observed=runs[scope],matches=observed.artifacts.filter(artifact=>String(artifact.id)===String(reference.id))
   if(matches.length!==1)failed.push('ARTIFACT_NOT_UNIQUE:'+scope)
   else failed.push(...observedStagingArtifactDefects(reference,matches[0],observed.run).map(defect=>defect+':'+scope))
  }
  if(failed.length)throw new StagingObservationRefusal(failed)
  function download(observed,reference){
   identifier(reference.id);digest(reference.sha256);const cacheKey=observed.run.id+':'+observed.run.run_attempt+':'+reference.id;if(downloaded.has(cacheKey))return downloaded.get(cacheKey);const matches=observed.artifacts.filter(artifact=>String(artifact.id)===String(reference.id));assert.equal(matches.length,1)
   const defects=observedStagingArtifactDefects(reference,matches[0],observed.run);if(defects.length)throw new StagingObservationRefusal(defects)
   assert(archives.length<16&&zipTotal+matches[0].size_in_bytes<=512*1024**2,'OBSERVATION_TOTAL_ARCHIVE_BYTES_REFUSED')
   // Bound command capture before writing: a response larger than the real
   // API ZIP size cannot consume unbounded disk through a redirected FD.
   const bytes=io.run('gh',['api','--hostname','github.com','repos/'+REPOSITORY+'/actions/artifacts/'+identifier(reference.id)+'/zip'],{maxBuffer:matches[0].size_in_bytes})
   assert.equal(bytes.length,matches[0].size_in_bytes,'OBSERVATION_ACTUAL_ZIP_SIZE_DIFFERS');assert.equal(sha(bytes),reference.sha256,'OBSERVATION_ACTUAL_ZIP_DIGEST_DIFFERS')
   floor(os.tmpdir(),bytes.length);const owned=ownedDirectory();cleanups.push(()=>owned.dispose());const file=path.join(owned.directory,'artifact.zip')
   fs.writeFileSync(file,bytes,{flag:'wx',mode:0o600})
   const extracted=extractStagingObservationZip(file,{sha256:reference.sha256,zipBytes:matches[0].size_in_bytes});cleanups.push(extracted.dispose)
   zipTotal+=extracted.report.zipBytes;uncompressedTotal+=extracted.report.uncompressedBytes;assert(uncompressedTotal<=1024**3,'OBSERVATION_TOTAL_EXTRACTED_BYTES_REFUSED')
   archives.push({runId:String(observed.run.id),runAttempt:observed.run.run_attempt,artifactId:String(reference.id),name:reference.name,...extracted.report});downloaded.set(cacheKey,extracted.directory);return extracted.directory
  }
  function scopedReference(scope,name){const matches=admission.ciArtifacts[scope].filter(reference=>reference.name===name);assert.equal(matches.length,1);return matches[0]}
  // Verify every declared ZIP, including CI/native/managed/security and the
  // independent legacy HTTP proof, before executing any artifact oracle.
  for(const scope of Object.keys(STAGING_SOURCE_ADMISSION_SCOPES))for(const reference of admission.ciArtifacts[scope])download(runs[scope],reference)
  const buildDirectory=download(runs.build,admission.releaseManifestArtifact),releaseManifestBytes=readArtifactFile(buildDirectory,'release-manifest.json'),releaseManifest=JSON.parse(releaseManifestBytes),releaseManifestFileSha256=sha(releaseManifestBytes)
  assert.equal(releaseManifestFileSha256,admission.releaseManifestArtifact.manifestFileSha256)
  const fiveDirectory=download(runs.repositoryFive,scopedReference('repositoryFive','repository-five-'+source)),repositoryFiveReceipt=JSON.parse(readArtifactFile(fiveDirectory,'receipt.json')),repositoryFiveLogSha256={}
  assert(Array.isArray(repositoryFiveReceipt.checks)&&repositoryFiveReceipt.checks.length===5)
  for(const check of repositoryFiveReceipt.checks){assert.match(check.log,/^(?:lint|typecheck|test-fast|validate-docs|governance-audit)\.log$/);repositoryFiveLogSha256[check.name]=sha(readArtifactFile(fiveDirectory,check.log))}
  const engineeringName='ue-v2-next-engineering-'+source+'-'+admission.ciRunAttempts.servedSource,engineeringDirectory=download(runs.servedSource,scopedReference('servedSource',engineeringName))
  const componentBytes=readArtifactFile(engineeringDirectory,'component-qualification.json'),component=JSON.parse(componentBytes)
  const expected={executionId:component.expected.executionId,sourceSha:source,sourcePlanDigest:application.planDigest,sourcePlanFileSha256:application.planFileSha256,boundarySourceDigest:sha(io.git(['show',source+':apps/union-eyes/scripts/bootstrap-v2/next-network-boundary.cjs']))}
  const verifier='apps/union-eyes/scripts/bootstrap-v2/next-acceptance.ts';assert.equal(sha(fs.readFileSync(path.join(repoRoot,verifier))),sha(io.git(['show',source+':'+verifier])))
  const nodeRequire=createRequire(path.join(repoRoot,'package.json')),load=nodeRequire('tsx/cjs/api').require,api=load(path.join(repoRoot,verifier),import.meta.url)
  assert.equal(typeof api.verifyNextEngineeringArtifacts,'function')
  const servedSourceEngineering={verification:api.verifyNextEngineeringArtifacts(engineeringDirectory,expected),expected,componentReceiptSha256:sha(componentBytes),rawArtifactsIndexSha256:sha(readArtifactFile(engineeringDirectory,'raw-artifacts.json'))}
  const e2eExpected={repository:REPOSITORY,headSha:source,headTree:application.treeSha,runId:Number(admission.ciRunIds.e2e),runAttempt:admission.ciRunAttempts.e2e,mode:runs.e2e.run.event==='pull_request'?'synthetic-pr':'canonical-main'},e2eWorkerReceipts=[]
  for(const shard of[1,2,3,4]){const name='ue-e2e-worker-'+admission.ciRunIds.e2e+'-'+admission.ciRunAttempts.e2e+'-'+shard;e2eWorkerReceipts.push(JSON.parse(readArtifactFile(download(runs.e2e,scopedReference('e2e',name)),'receipt.json')))}
  const e2eReceipt=JSON.parse(readArtifactFile(download(runs.e2e,scopedReference('e2e','ue-e2e-shard-receipt')),'ue-e2e-receipt.json'))
  const e2eVerifier='tooling/ci/ue-e2e-shard-receipts.mjs';assert.equal(sha(fs.readFileSync(path.join(repoRoot,e2eVerifier))),sha(io.git(['show',source+':'+e2eVerifier])))
  const e2eApi=await import(pathToFileURL(path.join(repoRoot,e2eVerifier)).href),e2eVerification=e2eApi.validateShardReceipts(e2eWorkerReceipts,e2eExpected);assert.equal(canonicalJson(e2eVerification),canonicalJson(e2eReceipt))
  const operatorSourceSha=io.git(['rev-parse','HEAD']).toString().trim(),operatorRuns=io.pages('repos/'+REPOSITORY+'/actions/workflows/ci.yml/runs?head_sha='+commit(operatorSourceSha)+'&per_page=100').flatMap(page=>page.workflow_runs).filter(run=>run.head_sha===operatorSourceSha).sort((left,right)=>Date.parse(right.created_at)-Date.parse(left.created_at))
  assert(operatorRuns.length>0);const operatorCi=operatorRuns[0];assert.equal(operatorCi.status,'completed');assert.equal(operatorCi.conclusion,'success');assert.equal(operatorCi.head_repository?.full_name,REPOSITORY);assert.equal(operatorCi.repository?.full_name,REPOSITORY);assert.equal(operatorCi.path,'.github/workflows/ci.yml')
  const operator={sourceSha:operatorSourceSha,treeSha:io.git(['rev-parse','HEAD^{tree}']).toString().trim(),mainContained:io.onMain(operatorSourceSha),ci:operatorCi};assert.equal(operator.mainContained,true)
  // Declare the Buffer property before hiding it: TS consumers retain its real
  // type, while JSON provenance excludes raw artifact bytes and never reformats them.
  const result={application,runs,sourceChecks:checks,buildWorkflowMainContained,releaseManifest,releaseManifestFileSha256,releaseManifestBytes,
   repositoryFiveReceipt,repositoryFiveLogSha256,servedSourceEngineering,e2eWorkerReceipts,e2eReceipt,e2eVerification,operator,archiveObservations:archives}
  Object.defineProperty(result,'releaseManifestBytes',{value:releaseManifestBytes,enumerable:false,writable:false,configurable:false})
  return result
 }catch(error){primary=error instanceof StagingObservationRefusal?error:new StagingObservationRefusal(['ACTUAL_GIT_GITHUB_OR_ARTIFACT_OBSERVATION_FAILED']);throw primary}
 finally{
  const failures=[];for(const dispose of cleanups.reverse())try{dispose()}catch(error){failures.push(error)}
  if(failures.length)throw new AggregateError([...(primary?[primary]:[]),...failures],'Owned staging observation cleanup failed')
 }
}
