import test from 'node:test'
import assert from 'node:assert/strict'
import {REQUIRED_CHECKS, REPO_CHECKS, summarizeQualification} from './context-qualification-core.mjs'
const candidate='a'.repeat(40), other='b'.repeat(40)
const fixture=()=>({candidate,finalHead:candidate,initialClean:true,finalClean:true,checks:REQUIRED_CHECKS.map(id=>({id,status:'PASS',exitCode:0,candidate}))})
test('all local checks pass but never qualify or grant execution',()=>{const r=summarizeQualification(fixture());assert.equal(r.localExecution,'PASS');assert.equal(r.qualification,'NOT_PROVEN');assert.equal(r.executionAllowed,false)})
test('missing or skipped checks remain incomplete',()=>{const f=fixture();f.checks.pop();assert.equal(summarizeQualification(f).localExecution,'INCOMPLETE');f.checks.push({id:'knowledge',status:'NOT_RUN'});assert.equal(summarizeQualification(f).localExecution,'INCOMPLETE')})
test('nonzero command fails qualification execution',()=>{const f=fixture();f.checks[0]={id:'skills',status:'FAIL',exitCode:1};assert.equal(summarizeQualification(f).localExecution,'FAIL')})
test('dirty and changed candidates fail even with passing checks',()=>{for(const x of [{initialClean:false},{finalClean:false},{finalHead:other}])assert.equal(summarizeQualification({...fixture(),...x}).localExecution,'FAIL')})
test('foreign, duplicate and stale passing checks rejected',()=>{const f=fixture();assert.throws(()=>summarizeQualification({...f,checks:[...f.checks,f.checks[0]]}));assert.throws(()=>summarizeQualification({...f,checks:[...f.checks,{id:'arbitrary',status:'PASS',candidate,exitCode:0}]}));f.checks[0].candidate=other;assert.throws(()=>summarizeQualification(f))})
test('passing status with nonzero exit is rejected',()=>{const f=fixture();f.checks[0].exitCode=1;assert.throws(()=>summarizeQualification(f))})
test('optional repository checks cannot be silently omitted',()=>{const f={...fixture(),repoChecks:true};assert.equal(summarizeQualification(f).localExecution,'INCOMPLETE');f.checks.push(...REPO_CHECKS.map(id=>({id,status:'PASS',exitCode:0,candidate})));assert.equal(summarizeQualification(f).localExecution,'PASS')})
