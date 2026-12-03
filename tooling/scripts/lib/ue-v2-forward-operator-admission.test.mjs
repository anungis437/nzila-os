/** Actual bounded ZIP/file controls plus mock metadata comparisons, never real CI/admission. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {test} from 'node:test'
import {observedStagingArtifactDefects,observedStagingRunDefects,observedStagingSourceCheckDefects,extractStagingObservationZip,OBSERVATION_ARCHIVE_LIMITS} from './ue-v2-forward-operator-admission.mjs'
import {STAGING_SOURCE_REQUIRED_CONTEXTS,STAGING_SOURCE_SECURITY_CHECKS} from './union-eyes-v2-staging-release.mjs'
const sha=bytes=>createHash('sha256').update(bytes).digest('hex'),C='c'.repeat(40)
const run={id:81001,run_attempt:2,path:'.github/workflows/ue-native-postgres.yml',head_sha:C,status:'completed',conclusion:'success',repository:{full_name:'anungis437/nzila-os'},head_repository:{full_name:'anungis437/nzila-os'},run_started_at:'2026-12-02T09:00:00Z',updated_at:'2026-12-02T10:00:00Z'}
function artifact(){return{reference:{id:'82001',name:'ue-native-pg-16-'+C,sha256:'a'.repeat(64)},actual:{id:82001,name:'ue-native-pg-16-'+C,digest:'sha256:'+'a'.repeat(64),expired:false,size_in_bytes:256,created_at:'2026-12-02T09:30:00Z',workflow_run:{id:81001}}}}
function checks(){return{sourceSha:C,requiredContexts:[...STAGING_SOURCE_REQUIRED_CONTEXTS],statuses:[],checkRuns:[...STAGING_SOURCE_REQUIRED_CONTEXTS.map(name=>({name,appId:15368})),...STAGING_SOURCE_SECURITY_CHECKS].map((policy,index)=>({id:83000+index,name:policy.name,app:{id:policy.appId},head_sha:C,status:'completed',conclusion:'success',started_at:'2026-12-02T09:00:00Z',completed_at:'2026-12-02T10:00:00Z'}))}}
function makeZip(entries){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'ue-observation-zip-test-'));fs.chmodSync(root,0o700);const archive=path.join(root,'artifact.zip')
 const python=String.raw`import json,stat,sys,zipfile
entries=json.load(sys.stdin)
with zipfile.ZipFile(sys.argv[1],'w')as package:
 for entry in entries:
  info=zipfile.ZipInfo(entry['name']);info.create_system=3;info.external_attr=entry.get('mode',stat.S_IFREG|0o600)<<16
  info.compress_type=zipfile.ZIP_DEFLATED if entry.get('deflate')else zipfile.ZIP_STORED
  package.writestr(info,entry.get('data','').encode('utf8'))
`
 try{execFileSync('python3',['-I','-c',python,archive],{input:JSON.stringify(entries),stdio:['pipe','pipe','pipe'],timeout:30000,maxBuffer:1024**2})}catch(error){fs.rmSync(root,{recursive:true});throw error}
 return{root,archive,reference(){const data=fs.readFileSync(archive);return{sha256:sha(data),zipBytes:data.length}},dispose(){fs.rmSync(root,{recursive:true})}}
}
function withZip(entries,work){const zip=makeZip(entries);try{return work(zip)}finally{zip.dispose()}}
function central(archive,mutate){const bytes=fs.readFileSync(archive),index=bytes.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));assert(index>=0);mutate(bytes,index);fs.writeFileSync(archive,bytes)}
function rejectedZip(entries,pattern=/ZIP_/){withZip(entries,zip=>assert.throws(()=>extractStagingObservationZip(zip.archive,zip.reference()),pattern))}

test('mock artifact metadata comparison binds exact ID/name/ZIPdigest/attempt and is not actual admission',()=>{
 const{reference,actual}=artifact();assert.deepEqual(observedStagingArtifactDefects(reference,actual,run),[])
 for(const mutate of[a=>{a.id=1},a=>{a.name='foreign'},a=>{a.digest='sha256:'+'b'.repeat(64)},a=>{a.expired=true},a=>{a.size_in_bytes=OBSERVATION_ARCHIVE_LIMITS.zipBytes+1},a=>{a.created_at='2026-12-01T00:00:00Z'},a=>{a.workflow_run.id=1}]){const changed=structuredClone(actual);mutate(changed);assert(observedStagingArtifactDefects(reference,changed,run).length>0)}
})
test('mock run comparison refuses wrong workflow/head/attempt/repository and failed source job before download',()=>{
 const expected={id:'81001',attempt:2,workflow:run.path,source:C,jobs:['Canonical current Django + Drizzle PostgreSQL 16'],scope:'native'}
 const observed={run:structuredClone(run),jobs:[{name:expected.jobs[0],head_sha:C,run_id:81001,run_attempt:2,status:'completed',conclusion:'success'}]}
 assert.deepEqual(observedStagingRunDefects(observed,expected),[])
 for(const mutate of[o=>{o.run.path='.github/workflows/ci.yml'},o=>{o.run.head_sha='0'.repeat(40)},o=>{o.run.run_attempt=1},o=>{o.run.head_repository.full_name='other/repo'},o=>{o.jobs[0].conclusion='failure'},o=>{o.jobs[0].head_sha='0'.repeat(40)},o=>{o.jobs[0].run_attempt=1}]){const changed=structuredClone(observed);mutate(changed);assert(observedStagingRunDefects(changed,expected).length>0)}
})
test('mock actualC source checks retain CodeQL aggregate, all16 and security review/provider bindings',()=>{
 const positive=checks();assert.deepEqual(observedStagingSourceCheckDefects(positive),[])
 for(const mutate of[o=>{o.checkRuns.find(row=>row.name==='CodeQL').conclusion='failure'},o=>{o.checkRuns.find(row=>row.name==='CodeQL').app.id=15368},o=>{o.checkRuns.find(row=>row.name==='Merge Authority / Unit Tests').conclusion='failure'},o=>{o.checkRuns.find(row=>row.name==='Security Design Review Required').status='in_progress'},o=>{o.checkRuns.find(row=>row.name==='Gitleaks').head_sha='0'.repeat(40)},o=>{o.requiredContexts.pop()}]){const changed=structuredClone(positive);mutate(changed);assert(observedStagingSourceCheckDefects(changed).length>0)}
})
test('source check comparison uses latest C/provider result and does not hide a newer pending status',()=>{
 const observation=checks(),old=observation.checkRuns.find(row=>row.name==='CodeQL')
 observation.checkRuns.push({...old,id:1,started_at:'2026-12-01T09:00:00Z',completed_at:'2026-12-01T10:00:00Z',conclusion:'failure'})
 observation.statuses.push({id:1,context:'CodeQL',state:'pending',updated_at:'2026-12-02T09:30:00Z'});assert.deepEqual(observedStagingSourceCheckDefects(observation),[])
 observation.statuses.push({id:2,context:'CodeQL',state:'pending',updated_at:'2026-12-02T10:01:00Z'});assert(observedStagingSourceCheckDefects(observation).includes('STATUS_NOT_PASSED:CodeQL'))
})
test('actual stored and deflated ZIP bytes extract exactly, input survives and only owned output is removed',()=>{
 withZip([{name:'receipt.json',data:'{"synthetic":true}'},{name:'logs/five.log',data:'actual ZIP control\n',deflate:true}],zip=>{
  const before=fs.readFileSync(zip.archive),extracted=extractStagingObservationZip(zip.archive,zip.reference())
  try{assert.equal(fs.readFileSync(path.join(extracted.directory,'receipt.json'),'utf8'),'{"synthetic":true}');assert.equal(extracted.report.files.length,2);assert.equal(extracted.report.zipSha256,sha(before));assert.equal(fs.lstatSync(path.join(extracted.directory,'logs/five.log')).mode&0o777,0o600)}finally{extracted.dispose()}
  assert.equal(fs.existsSync(extracted.directory),false);assert.deepEqual(fs.readFileSync(zip.archive),before)
 })
})
test('actual ZIP digest or byte-size mismatch cannot rely on metadata alone',()=>{
 withZip([{name:'receipt.json',data:'synthetic'}],zip=>{
  assert.throws(()=>extractStagingObservationZip(zip.archive,{...zip.reference(),sha256:'0'.repeat(64)}),/ZIP_DIGEST_DIFFERS/)
  assert.throws(()=>extractStagingObservationZip(zip.archive,{...zip.reference(),zipBytes:zip.reference().zipBytes+1}),/ZIP_SIZE_DIFFERS/)
 })
})
test('actual ZIP traversal, absolute, Windows, backslash and overlong paths fail before extraction',()=>{
 for(const name of['../outside','/absolute','C:/outside','..\\outside','double//part','a/'.repeat(33)+'file','x'.repeat(1025)])rejectedZip([{name,data:'synthetic'}],/ZIP_ENTRY_PATH_REFUSED/)
})
test('actual ZIP links and device/FIFO entries cannot create filesystem objects',()=>{
 for(const mode of[0o120777,0o020600,0o010600])rejectedZip([{name:'link',data:'../outside',mode}],/ZIP_LINK_OR_SPECIAL_ENTRY_REFUSED/)
})
test('actual ZIP duplicate, case/unicode aliases and file-directory conflicts fail closed',()=>{
 for(const entries of[[{name:'same',data:'a'},{name:'same',data:'b'}],[{name:'Same',data:'a'},{name:'same',data:'b'}],[{name:'\u00e9',data:'a'},{name:'e\u0301',data:'b'}],[{name:'parent',data:'a'},{name:'parent/child',data:'b'}]])rejectedZip(entries,/ZIP_DUPLICATE_ENTRY_REFUSED|ZIP_FILE_DIRECTORY_CONFLICT/)
})
test('actual ZIP declared huge entry, compression ratio, encrypted or unsupported encoding is refused',()=>{
 for(const mutate of[(bytes,index)=>bytes.writeUInt32LE(OBSERVATION_ARCHIVE_LIMITS.fileBytes+1,index+24),(bytes,index)=>{bytes.writeUInt32LE(100000,index+24);bytes.writeUInt32LE(1,index+20)},(bytes,index)=>bytes.writeUInt16LE(bytes.readUInt16LE(index+8)|1,index+8),(bytes,index)=>bytes.writeUInt16LE(99,index+10)])withZip([{name:'receipt.json',data:'synthetic'}],zip=>{central(zip.archive,mutate);assert.throws(()=>extractStagingObservationZip(zip.archive,zip.reference()),/ZIP_ENTRY_SIZE_OR_RATIO_REFUSED|ZIP_ENCODING_REFUSED/)})
})
test('actual ZIP entry-count and malformed-container guards remain bounded',()=>{
 rejectedZip(Array.from({length:OBSERVATION_ARCHIVE_LIMITS.entries+1},(_,index)=>({name:'empty-'+index,data:''})),/ZIP_ENTRY_COUNT_REFUSED/)
 withZip([{name:'receipt.json',data:'synthetic'}],zip=>{fs.writeFileSync(zip.archive,'not a ZIP');assert.throws(()=>extractStagingObservationZip(zip.archive,zip.reference()),/ZIP_EXTRACTION_REFUSED/)})
})
test('actual ZIP embedded NUL filename and failed extraction leave no owned output or caller-file damage',()=>{
 withZip([{name:'safeXfile',data:'synthetic'}],zip=>{
  const data=fs.readFileSync(zip.archive),name=Buffer.from('safeXfile');let offset=0
  while((offset=data.indexOf(name,offset))>=0){data[offset+4]=0;offset+=name.length}
  fs.writeFileSync(zip.archive,data);const before=new Set(fs.readdirSync(os.tmpdir()).filter(name=>name.startsWith('ue-chg-source-observation-')))
  assert.throws(()=>extractStagingObservationZip(zip.archive,zip.reference()),/ZIP_ENTRY_PATH_REFUSED/)
  assert.deepEqual(new Set(fs.readdirSync(os.tmpdir()).filter(name=>name.startsWith('ue-chg-source-observation-'))),before);assert.deepEqual(fs.readFileSync(zip.archive),data)
 })
})
