import test from 'node:test'
import assert from 'node:assert/strict'
import { deriveContracts, rootParity } from './context-contracts.mjs'

const sources = ['governance/portfolio/product-catalog.json','governance/portfolio/README.md','packages/platform-contracts/src/registry.ts']
const entries = new Map([...sources,'AGENTS.md','CLAUDE.md','docs/ue.md','apps/ue/AGENTS.md','apps/ue/package.json','apps/demo/package.json','apps/demo/README.md'].map(path=>[path,{mode:'100644',sha:'a'.repeat(40)}]))
const inventory = {
  graph:{nodes:[{name:'@nzila/ue',path:'apps/ue/package.json'},{name:'@nzila/demo-app',path:'apps/demo/package.json'}]},
  portfolio:[{id:'ue',directAppMatch:true,routing:'EXPLICIT',sources:['docs/ue.md']},{id:'demo',directAppMatch:true,routing:'DISCOVERY_CANDIDATE',sources:[]},{id:'missing',directAppMatch:false,routing:'UNBOUND',sources:[]}],
  engines:[{id:'identity-engine',consumers:['ue']}],
  reverseImpact:[{workspace:'@nzila/ue',affected:['@nzila/ue']},{workspace:'@nzila/demo-app',affected:['@nzila/demo-app']}],
  uncataloguedApps:['unregistered']
}

test('all catalog objects retained; actual package name and engine links preserved',()=>{
  const report=deriveContracts(inventory,entries)
  assert.equal(report.contracts.length,3)
  assert.equal(report.contracts[1].workspace.packageName,'@nzila/demo-app')
  assert.deepEqual(report.contracts[0].engineReferences,['identity-engine'])
  assert.deepEqual(report.contracts[0].declaredImpact,['@nzila/ue'])
  assert.equal(report.contracts[2].binding,'UNBOUND')
  assert.equal(report.contracts[2].workspace,null)
  assert.deepEqual(report.uncataloguedApps,['unregistered'])
  assert.equal(report.qualification,'NOT_PROVEN')
})
test('explicit source order, app policies and isolated demo docs preserved',()=>{
  const {contracts}=deriveContracts(inventory,entries)
  assert.equal(contracts[0].sources[0],'docs/ue.md')
  assert.ok(contracts[0].sources.includes('apps/ue/AGENTS.md'))
  assert.ok(contracts[1].sources.includes('apps/demo/README.md'))
  assert.ok(!contracts[1].sources.includes('docs/ue.md'))
  assert.equal(contracts[1].registryReconciliation,'REVIEW_REQUIRED')
})
test('missing sources, duplicate IDs and false workspace matches rejected',()=>{
  const absent=new Map(entries);absent.delete(sources[0]);assert.throws(()=>deriveContracts(inventory,absent))
  const missing=new Map(entries);missing.set('docs/ue.md',{mode:'120000'});assert.throws(()=>deriveContracts(inventory,missing))
  assert.throws(()=>deriveContracts({...inventory,portfolio:[...inventory.portfolio,inventory.portfolio[0]]},entries))
  assert.throws(()=>deriveContracts({...inventory,portfolio:[{...inventory.portfolio[0],directAppMatch:false}]},entries))
  assert.throws(()=>deriveContracts({...inventory,portfolio:[{id:'../secret',directAppMatch:false}]},entries))
})
test('root policy parity is exact and fail closed',()=>{
  assert.equal(rootParity(entries),'MATCH')
  const changed=new Map(entries);changed.set('CLAUDE.md',{mode:'100644',sha:'b'.repeat(40)})
  assert.equal(rootParity(changed),'DIVERGED')
  changed.set('CLAUDE.md',{mode:'120000',sha:'a'.repeat(40)})
  assert.equal(rootParity(changed),'MISSING_OR_NONREGULAR')
  changed.delete('CLAUDE.md');assert.equal(rootParity(changed),'MISSING_OR_NONREGULAR')
})
