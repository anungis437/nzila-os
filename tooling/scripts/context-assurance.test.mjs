import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { assess } from './context-assurance.mjs'
import { inspect } from './context-drift.mjs'

function fixture() {
  const root=mkdtempSync(join(tmpdir(),'nzila-assure-'))
  const put=(path,text)=>{const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,text)}
  const json=(path,value)=>put(path,JSON.stringify(value))
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  const commit=message=>{git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm',message);return git('rev-parse','HEAD')}
  git('init','-q')
  put('AGENTS.md','policy');put('CLAUDE.md','policy');put('docs/context-architecture/AGENTS.md','router');put('docs/a.md','source');put('register.json','register')
  put('governance/portfolio/README.md','catalog interpretation');put('packages/platform-contracts/src/registry.ts','registry fixture')
  json('governance/portfolio/product-catalog.json',{products:[{id:'a'},{id:'missing'}],engines:[{id:'engine',consumers:['a','unknown']}]})
  put('pnpm-workspace.yaml','packages:\n - "apps/*"\n - "packages/*"\n')
  json('apps/a/package.json',{name:'@nzila/a',dependencies:{missing:'workspace:*'}})
  json('apps/other/package.json',{name:'@nzila/other'})
  json('docs/context-architecture/routes.json',{schemaVersion:1,authority:'discovery-only',routes:[{id:'sample',purpose:'fixture',sources:['docs/a.md']}]})
  json('docs/context-architecture/processes.json',{schemaVersion:1,authority:'discovery-only',processes:[{id:'sample-process',route:'sample',source:'docs/a.md',boundary:'no authority',stages:[{id:'01-review',input:'candidate',output:'finding',check:'review'}]}]})
  return {root,put,json,commit,first:commit('baseline'),close:()=>rmSync(root,{recursive:true,force:true})}
}

test('single structural assurance run covers explicit and generated plans for both hosts',()=>{
  const f=fixture()
  try {
    const r=assess(f.root,f.first)
    assert.equal(r.counts.plans,6);assert.equal(r.counts.products,2);assert.equal(r.debt.unboundProducts,1)
    assert.equal(r.debt.uncataloguedApps,1);assert.equal(r.debt.unresolvedWorkspaceReferences,1);assert.equal(r.debt.unresolvedEngineConsumers,1)
    assert.equal(r.structural,'PASS');assert.equal(r.qualification,'NOT_PROVEN')
    f.put('CLAUDE.md','divergence');assert.deepEqual(assess(f.root,f.first),r)
    assert.throws(()=>assess(f.root,f.commit('parity drift')),/Root policy parity/)
  } finally {f.close()}
})
test('dynamic product drift detects dependency impact and local policies; missing bindings rejected',async()=>{
  const f=fixture()
  try {
    assert.equal((await inspect(f.root,'product:a',f.first,f.first,'claude','register.json')).status,'SAME_CANDIDATE')
    f.json('apps/other/package.json',{name:'@nzila/other',dependencies:{'@nzila/a':'workspace:*'}})
    const second=f.commit('consumer added'), r=await inspect(f.root,'product:a',f.first,second)
    assert.equal(r.kind,'product');assert.equal(r.status,'CONTEXT_DRIFT_REVIEW_REQUIRED');assert.ok(r.changes.some(c=>c.kind==='product'))
    f.put('apps/a/CLAUDE.md','scoped policy');const third=f.commit('local policy')
    assert.ok((await inspect(f.root,'product:a',second,third,'claude')).changes.some(c=>c.path==='apps/a/CLAUDE.md'))
    await assert.rejects(inspect(f.root,'product:missing',f.first,f.first),/Unresolved product binding/)
    await assert.rejects(inspect(f.root,'product:unknown',f.first,f.first),/Unknown catalog product/)
  } finally {f.close()}
})
