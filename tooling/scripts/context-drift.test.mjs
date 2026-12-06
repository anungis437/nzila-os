import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { commitId, trackedBlob, snapshot, compareSnapshots, inspect } from './context-drift.mjs'

const oid = c=>c.repeat(40)
const blob=(path,c='a',mode='100644')=>({path,blob:oid(c),mode})
const base={commit:oid('a'),route:'sample',host:'generic',sources:[blob('AGENTS.md'),blob('docs/a.md')],controls:[blob('routes.json')],register:blob('register.json')}

test('same candidate never confers approval; changed commit requires revalidation',()=>{
  assert.equal(compareSnapshots(base,base).status,'SAME_CANDIDATE')
  const report=compareSnapshots(base,{...base,commit:oid('b')})
  assert.equal(report.status,'CANDIDATE_CHANGED_REVALIDATE')
  assert.equal(report.qualification,'NOT_PROVEN')
})
test('source, policy, catalog and register changes are explicit',()=>{
  const after={...base,commit:oid('b'),sources:[blob('AGENTS.md','b'),blob('docs/new.md')],controls:[blob('routes.json','c')],register:blob('register.json','d')}
  const report=compareSnapshots(base,after)
  assert.equal(report.status,'CONTEXT_DRIFT_REVIEW_REQUIRED')
  assert.deepEqual(report.changes.map(x=>[x.kind,x.change]),[['source','MODIFIED'],['source','REMOVED'],['source','ADDED'],['catalog','MODIFIED'],['register','MODIFIED']])
})
test('order, mode and incompatible route/host/register detected',()=>{
  assert.equal(compareSnapshots(base,{...base,sources:[...base.sources].reverse()}).changes[0].change,'REORDERED')
  assert.equal(compareSnapshots(base,{...base,sources:[blob('AGENTS.md','a','100755'),base.sources[1]]}).changes[0].change,'MODIFIED')
  for(const changed of [{host:'claude'},{route:'other'},{register:null}]) assert.throws(()=>compareSnapshots(base,{...base,...changed}))
})
test('real Git metadata detects drift and refuses fabricated plans and nonregular paths',()=>{
  const root=mkdtempSync(join(tmpdir(),'nzila-drift-'))
  const put=(path,text)=>{const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,text)}
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  const commit=message=>{git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm',message);return commitId(root,'HEAD')}
  const plan=sha=>({commit:sha,route:'sample',host:'generic',authority:'discovery-only',sources:[trackedBlob(root,sha,'AGENTS.md'),trackedBlob(root,sha,'docs/a.md')]})
  try {
    git('init','-q')
    put('AGENTS.md','policy');put('docs/a.md','source');put('register.json','state')
    put('docs/context-architecture/routes.json','routes');put('docs/context-architecture/processes.json','processes')
    symlinkSync('a.md',join(root,'docs/link.md'))
    const first=commit('baseline'), old=snapshot(root,plan(first),'register.json')
    assert.throws(()=>trackedBlob(root,first,'docs/link.md'))
    assert.throws(()=>trackedBlob(root,first,'../secret'))
    assert.throws(()=>trackedBlob(root,first,'docs/*'))
    assert.throws(()=>snapshot(root,{...plan(first),sources:[{path:'AGENTS.md',blob:oid('f')}]},'register.json'))
    assert.throws(()=>snapshot(root,{...plan(first),authority:'approved'}))
    assert.throws(()=>commitId(root,'--help'))
    put('register.json','changed checkout');assert.deepEqual(snapshot(root,plan(first),'register.json'),old)
    put('docs/context-architecture/processes.json','new process');const second=commit('change')
    assert.deepEqual(compareSnapshots(old,snapshot(root,plan(second),'register.json')).changes.map(x=>x.kind),['catalog','register'])
    rmSync(join(root,'register.json'));const third=commit('remove register')
    assert.throws(()=>snapshot(root,plan(third),'register.json'))
  } finally {rmSync(root,{recursive:true,force:true})}
})

test('integrated plan regeneration detects newly scoped policies and CLI review status',async()=>{
  const root=mkdtempSync(join(tmpdir(),'nzila-resume-'))
  const put=(path,text)=>{const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,text)}
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  const commit=message=>{git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm',message);return commitId(root,'HEAD')}
  const cli=(...args)=>spawnSync(process.execPath,[new URL('./context-drift.mjs',import.meta.url).pathname,...args],{cwd:root,encoding:'utf8'})
  try {
    git('init','-q')
    put('AGENTS.md','policy');put('CLAUDE.md','host policy');put('docs/context-architecture/AGENTS.md','router');put('docs/domain/a.md','source');put('register.json','register')
    put('docs/context-architecture/routes.json',JSON.stringify({schemaVersion:1,authority:'discovery-only',routes:[{id:'sample',purpose:'fixture',sources:['docs/domain/a.md']}]}))
    put('docs/context-architecture/processes.json',JSON.stringify({schemaVersion:1,authority:'discovery-only',processes:[{id:'sample-process',route:'sample',source:'docs/domain/a.md',boundary:'no authority',stages:[{id:'01-review',input:'candidate',output:'finding',check:'review'}]}]}))
    const first=commit('baseline')
    assert.equal(cli('sample',first,first,'claude','register.json').status,0)
    put('docs/domain/CLAUDE.md','new local policy');const second=commit('new policy')
    const report=await inspect(root,'sample',first,second,'claude','register.json')
    assert.deepEqual(report.changes,[{kind:'source',path:'docs/domain/CLAUDE.md',change:'ADDED'}])
    assert.equal(cli('sample',first,second,'claude','register.json').status,2)
    assert.equal((await inspect(root,'sample',first,second,'generic','register.json')).status,'CANDIDATE_CHANGED_REVALIDATE')
    assert.equal(cli('sample',first,second,'generic','missing.json').status,1)
    assert.equal(cli('sample',first,second,'unknown').status,1)
  } finally {rmSync(root,{recursive:true,force:true})}
})
