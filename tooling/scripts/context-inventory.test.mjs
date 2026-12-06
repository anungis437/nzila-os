import test from 'node:test'
import assert from 'node:assert/strict'
import { safePath, parseTree, validateRoutes, buildGraph, classify } from './context-inventory.mjs'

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
