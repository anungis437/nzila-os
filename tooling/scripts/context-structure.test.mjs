import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { classify, workspacePatterns } from './context-inventory.mjs'
import { parseImporters, compareDependencies, cycles, surfaceMap, registryCrosswalk, engineCandidates, lockExplanations, reverseImpacts, declaredRelations, layerResolver } from './context-structure-core.mjs'
import { inspectStructure } from './context-structure.mjs'

const lock=`lockfileVersion: '9.0'\n\nimporters:\n\n  .: {}\n\n  apps/a:\n    dependencies:\n      '@nzila/p':\n        specifier: workspace:*\n        version: link:../../packages/p\n\n  packages/p:\n    dependencies:\n      '@nzila/a':\n        specifier: workspace:*\n        version: link:../../apps/a\n\npackages:\n  x: {}\n`
const layers={layers:{apps:{paths:['apps/*']},shared_packages:{paths:['packages/*']}},dependency_rules:[{from:'apps',may_depend_on:['shared_packages'],must_not_depend_on:['apps']},{from:'shared_packages',may_depend_on:['shared_packages'],must_not_depend_on:['apps']}],overrides:{allowed_cross_layer:[]}}
const manifests=[{name:'@nzila/a',path:'apps/a/package.json',dependencies:{'@nzila/p':'workspace:*'}},{name:'@nzila/p',path:'packages/p/package.json',dependencies:{'@nzila/a':'workspace:*'}}]
const catalog={products:[{id:'a'}],engines:[{id:'flow-engine',consumers:['a']}]}
const platform={apps:[{name:'a',path:'apps/a'}],platform_services:[]},apps={apps:[]},index={products:[{slug:'a'}]}

test('explicit structural taxonomy preserves old precedence and leaves unfamiliar paths unknown',()=>{
  const e={mode:'100644'};for(const [p,c] of [['migrations/001.sql','database-migration'],['services/s/src/index.ts','service-code'],['infrastructure/main.bicep','deployment-config'],['platform/products/a.json','platform-registry-or-service'],['.env.example','configuration-template'],['tests/a.ts','verification'],['docs/archive/x.md','historical-candidate'],['new-root/a','unclassified']])assert.equal(classify(p,e),c)
  assert.equal(classify('infrastructure/link',{mode:'120000'}),'external-reference');assert.throws(()=>workspacePatterns('packages:\n - "apps/*\''))
})
test('lock parser accounts for importer groups and rejects malformed or unsupported syntax',()=>{
  assert.equal(parseImporters(lock).size,3);assert.equal(parseImporters(lock).get('apps/a').get('dependencies').get('@nzila/p').version,'link:../../packages/p')
  for(const bad of [lock.replace('9.0','8.0'),lock.replace('version: link:../../packages/p','resolution: x'),lock.replace('        version: link:../../packages/p\n',''),lock.replace('  packages/p:','  apps/a:'),lock.replace('    dependencies:','    unknown:')])assert.throws(()=>parseImporters(bad))
})
test('manifest graph and lock links agree; explicit boundary violation and cycle retained',()=>{
  const g=compareDependencies(manifests,{name:'root',path:'package.json'},lock,layers);assert.equal(g.edges.length,2);assert.equal(g.lock.links.length,2);assert.deepEqual(g.lock.manifestInternalOnly,[]);assert.deepEqual(g.lock.lockInternalOnly,[]);assert.equal(g.architecture.blocked.length,1);assert.deepEqual(g.runtimeCycles,[['apps/a','packages/p']]);assert.equal(g.unresolved.length,0)
})
test('drift, escaping links, unknown workspace and unmapped layer are explicit',()=>{
  const extra={name:'service',path:'services/s/package.json',dependencies:{'@nzila/missing':'workspace:*','@nzila/p':'workspace:*'}}
  const g=compareDependencies([...manifests,extra],{path:'package.json'},lock.replace('link:../../packages/p','link:../../../escape'),layers)
  assert.deepEqual(g.lock.missingImporters,['services/s']);assert.equal(g.lock.unresolvedLinks.length,1);assert.equal(g.unresolved.length,1);assert.equal(g.architecture.unmapped.length,1);assert.ok(g.lock.manifestOnly.length);assert.ok(g.lock.manifestInternalOnly.length)
  assert.throws(()=>compareDependencies([...manifests,manifests[0]],null,lock,layers));assert.deepEqual(cycles(['a'],[{from:'a',to:'a'}]),[['a']])
})
test('path surfaces use nearest workspace; tags overlap and global artifacts remain visible',()=>{
  const nested={name:'s',path:'apps/a/services/s/package.json'},p=['apps/a/app/api/a/route.ts','apps/a/services/s/outbox/a.sql','packages/p/integrations/foo.ts','migrations/a.sql','infrastructure/main.bicep']
  const r=surfaceMap(p,[...manifests,nested]);assert.equal(r.totals.sql,2);assert.equal(r.totals.api,1);assert.equal(r.totals.event,1);assert.equal(r.totals.integration,1);assert.equal(r.totals.deployment,1);assert.equal(r.byWorkspace['apps/a/services/s'].sql,1);assert.equal(r.outsideWorkspace.sql,1)
})
test('registry omissions and engine candidates do not imply authority or runtime coverage',()=>{
  const r=registryCrosswalk(catalog,platform,apps,index,manifests.map(m=>m.path),manifests);assert.deepEqual(r[1].missingCatalogIds,['a']);assert.deepEqual(r[0].missingPaths,[])
  const e=engineCandidates(catalog,[...manifests,{name:'@nzila/flow-engine',path:'packages/flow-engine/package.json'}],[{from:'apps/a',to:'packages/p',kind:'dependencies'},{from:'packages/p',to:'packages/flow-engine',kind:'dependencies'}]);assert.deepEqual(e[0].declaredConsumers[0].direct,[]);assert.deepEqual(e[0].declaredConsumers[0].transitive,['packages/flow-engine']);assert.equal(e[0].qualification,'NOT_PROVEN')
})
test('integrated immutable Git structure report uses committed manifests, lock and registries',()=>{
  const root=mkdtempSync(join(tmpdir(),'nzila-structure-'));const put=(path,text)=>{const target=join(root,path);mkdirSync(dirname(target),{recursive:true});writeFileSync(target,text)};const json=(p,v)=>put(p,JSON.stringify(v));const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  try{git('init','-q');json('package.json',{name:'root'});for(const m of manifests)json(m.path,m);put('pnpm-workspace.yaml','packages:\n - "apps/*"\n - "packages/*"\n');put('pnpm-lock.yaml',lock);json('governance/portfolio/product-catalog.json',catalog);json('platform/registry/layers.json',layers);json('platform/registry/platform-registry.json',platform);json('platform/registry/apps.json',apps);json('platform/products/_index.json',index);put('migrations/a.sql','SELECT 1;');json('migrations/migration-manifest.json',{lockedThrough:'a.sql',migrations:[]});git('add','.');git('-c','user.name=fixture','-c','user.email=fixture@example.invalid','commit','-qm','fixture');const sha=git('rev-parse','HEAD');const a=inspectStructure(root,sha);assert.equal(a.graph.nodes.length,2);assert.equal(a.graph.edges.length,2);assert.equal(a.surfaces.totals.sql,1);assert.deepEqual(a.unclassified,[]);assert.equal(a.qualification,'NOT_PROVEN');put('pnpm-lock.yaml','dirty');assert.deepEqual(inspectStructure(root,sha),a);assert.throws(()=>inspectStructure(root,'--help'))}finally{rmSync(root,{recursive:true,force:true})}
})


test('lock explanation separates matching overrides and peer transformations from unresolved drift',()=>{
  const graph={lock:{specifierDrift:[{key:['apps/a','dependencies','foo'],manifest:'^4.0.6',lock:'>=4.0.6'},{key:['apps/a','dependencies','bar'],manifest:'^1.0.0',lock:'^2.0.0'}],manifestOnly:[],lockOnly:[]}};const r=lockExplanations(graph,manifests,{pnpm:{overrides:{'foo@4':'>=4.0.6'}}},lock);assert.equal(r.specifiers[0].disposition,'DECLARED_OVERRIDE_MATCH');assert.equal(r.specifiers[1].disposition,'REVIEW_REQUIRED');assert.equal(r.specifiers[0].overrideKey,'foo@4')
})
test('reverse impact distinguishes all edges from non-development edges',()=>{
  const r=reverseImpacts(manifests,[{from:'apps/a',to:'packages/p',kind:'devDependencies'}]).find(x=>x.workspace==='packages/p');assert.deepEqual(r.all,['apps/a','packages/p']);assert.deepEqual(r.nonDev,['packages/p'])
})
test('declared relationships preserve missing route candidates, deployment and migration limits',()=>{
  const r=declaredRelations({platform:{platform_services:[{name:'p',path:'packages/p',used_by:['a'],apis:['test']}]},apps:{apps:[{name:'a',path:'apps/a',endpoints:{health:'/api/health',missing:'/api/missing'},integrations:['provider']}]},migrations:{lockedThrough:'a.sql',migrations:[{file:'a.sql',sha256:'f'.repeat(64)}]},deployments:[{path:'env.yml',text:'environment: staging\napps:\n  a:\n    port: 3000\ndatabase:\n  sku: example\n'}],paths:['apps/a/app/api/health/route.ts','migrations/a.sql'],manifests,edges:[{from:'apps/a',to:'packages/p',kind:'dependencies'}]});assert.equal(r.services[0].consumers[0].declaredDependency,true);assert.equal(r.appRelations[0].endpoints[0].disposition,'PATH_CANDIDATE_FOUND');assert.equal(r.appRelations[0].endpoints[1].disposition,'REVIEW_OTHER_ROUTE_MECHANISM_OR_DRIFT');assert.equal(r.deployments[0].apps[0].workspaceObserved,true);assert.equal(r.migrations.rows[0].tracked,true)
})


test('canonical layer patterns respect exclusions and reject unsupported or ambiguous declarations',()=>{
  const resolve=layerResolver({layers:{app:{paths:['apps/*']},platform:{paths:['packages/platform-*']},shared:{paths:['packages/*'],excludes:['packages/platform-*']}}});assert.equal(resolve('apps/a/services/s'),'app');assert.equal(resolve('packages/platform-auth'),'platform');assert.equal(resolve('packages/db'),'shared');assert.equal(resolve('services/s'),null);assert.throws(()=>layerResolver({layers:{a:{paths:['**']}}}));assert.throws(()=>layerResolver({layers:{a:{paths:['packages/*']},b:{paths:['packages/*']}}})('packages/p'))
})
