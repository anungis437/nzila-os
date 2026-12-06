import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { validateProcesses, scopedSources, makePlan, runPlan } from './context-plan.mjs'

const route = {id:'sample',purpose:'fixture',sources:['docs/domain/a.md','docs/domain/b.md']}
const routes = {schemaVersion:1,authority:'discovery-only',routes:[route]}
const processCatalog = {schemaVersion:1,authority:'discovery-only',processes:[{id:'sample-process',route:'sample',source:'docs/domain/a.md',boundary:'No authority grant',stages:[{id:'01-review',input:'candidate',output:'finding',check:'review'}]}]}
const entries = new Map(['AGENTS.md','CLAUDE.md','docs/context-architecture/AGENTS.md','docs/AGENTS.md','docs/domain/AGENTS.md','docs/domain/CLAUDE.md',...route.sources].map(path=>[path,{mode:'100644',sha:path}]))

test('process contract validates links, ordering and non-authority',()=>{
  assert.deepEqual(validateProcesses(processCatalog,routes),[])
  for (const mutate of [p=>p.authority='approved',p=>p.processes[0].source='other.md',p=>p.processes[0].stages[0].id='02-review',p=>p.processes[0].stages[0].check='',p=>p.processes.push(p.processes[0])]) {
    const p=structuredClone(processCatalog); mutate(p); assert.ok(validateProcesses(p,routes).length)
  }
})
test('ancestor policies are ordered and deduplicated; Claude policy preserved',()=>{
  assert.deepEqual(scopedSources(route.sources,entries),['AGENTS.md','docs/AGENTS.md','docs/context-architecture/AGENTS.md','docs/domain/AGENTS.md',...route.sources])
  assert.deepEqual(scopedSources(route.sources,entries,'claude'),['AGENTS.md','CLAUDE.md','docs/AGENTS.md','docs/context-architecture/AGENTS.md','docs/domain/AGENTS.md','docs/domain/CLAUDE.md',...route.sources])
})
test('missing or nonregular policy and invalid source fail closed',()=>{
  const altered=new Map(entries); altered.set('docs/AGENTS.md',{mode:'120000'})
  assert.throws(()=>scopedSources(route.sources,altered))
  altered.delete('AGENTS.md'); assert.throws(()=>scopedSources(route.sources,altered))
  assert.throws(()=>scopedSources(['../escape'],entries))
  assert.throws(()=>scopedSources(route.sources,entries,'unknown'))
})
test('budget is advisory and never removes required sources',()=>{
  const plan=makePlan({route,entries,sizeOf:()=>100,maxBytes:1,maxFiles:1})
  assert.equal(plan.budget.status,'REVIEW_REQUIRED')
  assert.equal(plan.fileCount,6); assert.equal(plan.totalBytes,600)
  assert.equal(plan.authority,'discovery-only'); assert.equal(plan.qualification,'NOT_PROVEN')
  assert.equal(makePlan({route,entries,sizeOf:()=>100}).budget.status,'WITHIN_BUDGET')
  assert.throws(()=>makePlan({route,entries,sizeOf:()=>-1}))
  assert.throws(()=>makePlan({route,entries,sizeOf:()=>1,maxBytes:0}))
})
test('real synthetic Git fixture produces stable metadata-only plans',()=>{
  const root=mkdtempSync(join(tmpdir(),'nzila-plan-'))
  const put=(path,content)=>{const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,content)}
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  try {
    git('init','-q')
    for(const path of entries.keys()) put(path,'PRIVATE_CONTENT_SENTINEL')
    put('docs/context-architecture/routes.json',JSON.stringify(routes))
    put('docs/context-architecture/processes.json',JSON.stringify(processCatalog))
    git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture')
    const sha=git('rev-parse','HEAD'), plan=runPlan(root,'sample',sha)
    assert.equal(plan.commit,sha);assert.equal(plan.totalBytes,6*24)
    assert.deepEqual(plan.processes,['sample-process'])
    assert.ok(!JSON.stringify(plan).includes('PRIVATE_CONTENT_SENTINEL'))
    put('docs/domain/a.md','changed checkout');assert.deepEqual(runPlan(root,'sample',sha),plan)
    assert.throws(()=>runPlan(root,'unknown',sha));assert.throws(()=>runPlan(root,'sample','--help'))
    put('docs/context-architecture/processes.json','{}');git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','bad')
    assert.throws(()=>runPlan(root,'sample','HEAD'));assert.deepEqual(runPlan(root,'sample',sha),plan)
  } finally {rmSync(root,{recursive:true,force:true})}
})
