import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { safePath, parseTree, validateRoutes, buildGraph, classify, run, workspacePatterns, selectWorkspaces, reverseImpact, portfolioRoutes } from './context-inventory.mjs'

const tree = new Map([['docs/a.md',{mode:'100644'}],['docs/link.md',{mode:'120000'}]])
const catalog = sources => ({schemaVersion:1,authority:'discovery-only',routes:[{id:'one',purpose:'test',sources}]})

test('routes must use tracked regular files',()=>{
  assert.deepEqual(validateRoutes(catalog(['docs/a.md']),tree),[])
  for (const path of ['../a','/a','docs/../a','docs/link.md','missing.md','docs\\a.md','.git/config']) assert.ok(validateRoutes(catalog([path]),tree).length,path)
  assert.ok(validateRoutes(catalog(['docs/a.md','docs/a.md']),tree).length)
})
test('tree parser preserves spaces and mode',()=>{
  assert.equal(parseTree('100644 blob abc\tdocs/a b.md\0').get('docs/a b.md').mode,'100644')
  assert.throws(()=>parseTree('bad'))
})
test('classification never infers deletion',()=>{
  assert.equal(classify('docs/archive/file.md',{mode:'100644'}),'historical-candidate')
  assert.equal(classify('docs/link.md',{mode:'120000'}),'external-reference')
  assert.equal(classify('unknown.txt',{mode:'100644'}),'unclassified')
})
test('dependency graph exposes unresolved workspace references',()=>{
  const graph=buildGraph([{name:'a',path:'apps/a/package.json',dependencies:{b:'workspace:*',c:'workspace:*'}},{name:'b',path:'packages/b/package.json'}])
  assert.deepEqual(graph.edges,[{from:'a',to:'b',kind:'dependencies'}])
  assert.deepEqual(graph.unresolved,[{from:'a',to:'c',kind:'dependencies'}])
  assert.throws(()=>buildGraph([{name:'a'},{name:'a'}]))
})
test('unsafe paths rejected',()=>{
  for(const path of ['',null,'a//b','a/./b','a:b','a\u0000b']) assert.equal(safePath(path),false)
})

test('invalid authority and duplicate route IDs fail closed',()=>{
  const valid = catalog(['docs/a.md'])
  assert.ok(validateRoutes({...valid,authority:'approved'},tree).length)
  assert.ok(validateRoutes({...valid,routes:[...valid.routes,...valid.routes]},tree).length)
})

test('inventory reads the selected commit, not mutable checkout files',()=>{
  const root = mkdtempSync(join(tmpdir(),'nzila-context-'))
  const put = (path,content) => {
    const target = join(root,path)
    mkdirSync(dirname(target),{recursive:true})
    writeFileSync(target,content)
  }
  const git = (...args) => execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  try {
    git('init','-q')
    put('docs/context-architecture/routes.json',JSON.stringify(catalog(['docs/a.md'])))
    put('docs/a.md','fixture')
    put('pnpm-workspace.yaml','packages:\n  - "apps/*"\n  - "packages/*"\n')
    put('governance/portfolio/product-catalog.json',JSON.stringify({products:[{id:'a'},{id:'missing'}],engines:[{id:'shared',consumers:['a','unknown']}]}))
    put('apps/a/package.json',JSON.stringify({name:'a',dependencies:{b:'workspace:*',c:'workspace:*'}}))
    put('packages/b/package.json',JSON.stringify({name:'b'}))
    git('add','.')
    git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture')
    const sha = git('rev-parse','HEAD')
    const report = run(root,sha)
    assert.equal(report.commit,sha)
    assert.equal(report.classification.length,6)
    assert.deepEqual(report.graph.edges,[{from:'a',to:'b',kind:'dependencies'}])
    assert.equal(report.graph.unresolved.length,1)
    assert.equal(report.portfolio[1].directAppMatch,false)
    assert.equal(report.portfolio[0].routing,'DISCOVERY_CANDIDATE')
    assert.deepEqual(report.engines[0].unresolvedConsumers,['unknown'])
    assert.equal(report.qualification,'NOT_PROVEN')
    assert.deepEqual(run(root,sha),report)
    put('docs/context-architecture/routes.json','invalid JSON')
    assert.deepEqual(run(root,sha),report)
    git('add','.')
    git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','invalid')
    assert.throws(()=>run(root,'HEAD'))
    assert.throws(()=>run(root,'--help'))
    assert.deepEqual(run(root,sha),report)
  } finally { rmSync(root,{recursive:true,force:true}) }
})

test('workspace selection follows nested services, tooling and exclusions',()=>{
  const yaml='packages:\n  - "apps/*"\n  - "apps/*/services/*"\n  - "packages/*"\n  - "!packages/automation"\n  - "services/*"\n  - "tooling/*"\n'
  const candidates=['apps/a/package.json','apps/a/services/b/package.json','packages/automation/package.json','packages/c/package.json','services/d/package.json','tooling/e/package.json','other/f/package.json']
  assert.deepEqual(selectWorkspaces(candidates,workspacePatterns(yaml)),candidates.filter((_,i)=>i!==2&&i!==6))
  for (const bad of ['other: true','packages:\n - "**"','packages:\n - "../apps"','packages:\n - "apps/a*"']) assert.throws(()=>workspacePatterns(bad))
})
test('reverse impact handles transitive consumers, cycles and unknown workspaces',()=>{
  const graph=buildGraph([{name:'a',path:'apps/a/package.json',dependencies:{b:'workspace:*'}},{name:'b',path:'packages/b/package.json',dependencies:{c:'workspace:*'}},{name:'c',path:'packages/c/package.json',dependencies:{b:'workspace:*'}},{name:'d',path:'apps/d/package.json'}])
  assert.deepEqual(reverseImpact(graph,['c']),['a','b','c'])
  assert.deepEqual(reverseImpact(graph,['d']),['d'])
  assert.deepEqual(reverseImpact(graph,['c','d']),['a','b','c','d'])
  assert.throws(()=>reverseImpact(graph,['missing']))
})

test('portfolio routes preserve explicit ordering and flag missing bindings',()=>{
  const entries = new Map([['apps/a/package.json',{mode:'100644'}],['apps/a/AGENTS.md',{mode:'100644'}],['apps/a/README.md',{mode:'120000'}]])
  const routes={routes:[{id:'a',sources:['docs/first.md','docs/second.md']}]}
  const products=[{id:'a'},{id:'b'}]
  const engines=[{id:'engine',consumers:['a','not-listed']}]
  const result=portfolioRoutes(products,engines,routes,entries,[{name:'a',path:'apps/a/package.json'}])
  assert.deepEqual(result.products[0].sources,['docs/first.md','docs/second.md','governance/portfolio/product-catalog.json','apps/a/AGENTS.md','apps/a/package.json'])
  assert.equal(result.products[0].routing,'EXPLICIT')
  assert.equal(result.products[1].routing,'UNBOUND')
  assert.deepEqual(result.engines[0].unresolvedConsumers,['not-listed'])
  assert.throws(()=>portfolioRoutes([{id:'../bad'}],[],routes,entries,[]))
})
