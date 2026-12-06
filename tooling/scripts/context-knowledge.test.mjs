import test from 'node:test'
import assert from 'node:assert/strict'
import {inspectKnowledge,resolveIndexLink} from './context-knowledge.mjs'
const sha='a'.repeat(40)
function fixture(){
 const path='governance/docs/CORPORATE_INDEX.md'
 const doc={schemaVersion:1,authority:'discovery-only',observedAt:sha,anchors:[
 {id:'corporate-index',path,role:'INDEX',lifecycle:'HISTORICAL',access:'REVIEW_REQUIRED',observedBlob:sha},
 {id:'charter',path:'docs/charter.md',role:'INFORMATIVE',lifecycle:'WORKING_DRAFT',access:'INTERNAL_ONLY',observedBlob:sha}],
 bundles:[{id:'sample',routeIds:['sample'],anchorIds:['corporate-index','charter'],scopes:['docs']}],
 relationships:[{from:'corporate-index',to:'charter',kind:'REFERENCES',basis:'corporate-index',status:'DISCOVERY_ONLY'}],
 unresolved:[{id:'adoption',basis:'charter',status:'NOT_PROVEN'}]}
 const routes={routes:[{id:'sample',sources:[path,'docs/charter.md']}]}
 const entries=new Map([path,'docs/charter.md','governance/corporate/a.md'].map(p=>[p,{mode:'100644',sha}]))
 const index='- [A](../corporate/a.md)'
 return {doc,routes,entries,index,run(){return inspectKnowledge(doc,routes,entries,index)}}
}
test('metadata cannot qualify adoption or publication',()=>{const f=fixture();assert.equal(f.run().qualification,'NOT_PROVEN');assert.equal(f.run().summary.corporateReview,0);assert.equal(f.run().records[1].access,'INTERNAL_ONLY')})
test('authority escalation rejected',()=>{const f=fixture();f.doc.authority='authorization';assert.throws(()=>f.run())})
test('corpus lifecycle escalation rejected',()=>{const f=fixture();f.doc.anchors[1].lifecycle='CONTROLLED';assert.throws(()=>f.run())})
test('symlink or missing anchor rejected',()=>{const f=fixture();f.entries.set('docs/charter.md',{mode:'120000',sha});assert.throws(()=>f.run());f.entries.delete('docs/charter.md');assert.throws(()=>f.run())})
test('repository escape rejected; directory and root-local links supported',()=>{assert.throws(()=>resolveIndexLink('../../../secret'));assert.equal(resolveIndexLink('../corporate/finance/'),'governance/corporate/finance');assert.equal(resolveIndexLink('../../platform/architecture'),'platform/architecture')})
test('duplicate and overstated relationships rejected',()=>{const f=fixture();f.doc.relationships.push({...f.doc.relationships[0]});assert.throws(()=>f.run());f.doc.relationships.pop();f.doc.relationships[0].kind='ADOPTS';assert.throws(()=>f.run())})
test('source drift makes relationships review-required',()=>{const f=fixture();f.entries.set('docs/charter.md',{mode:'100644',sha:'b'.repeat(40)});const r=f.run();assert.equal(r.summary.changedAnchors,1);assert.equal(r.summary.changedRelationships,1)})
test('stale corporate index links are visible',()=>{const f=fixture();assert.equal(inspectKnowledge(f.doc,f.routes,f.entries,f.index+'\n- [Missing](../corporate/missing.md)').summary.corporateReview,1)})
test('invalid route and unbound anchor rejected',()=>{const f=fixture();f.doc.bundles[0].routeIds=['missing'];assert.throws(()=>f.run());f.doc.bundles[0].routeIds=['sample'];f.doc.bundles[0].anchorIds.pop();assert.throws(()=>f.run())})
test('unknown access label rejected',()=>{const f=fixture();f.doc.anchors[1].access='PUBLIC_APPROVED';assert.throws(()=>f.run())})
