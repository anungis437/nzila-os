/** Actual current producer closure; source capture is not institutional or runtime qualification. */
import { afterEach, expect, it } from 'vitest'
import path from 'node:path'
import { protectedWorkflowSourcePaths, protectedNativeQualificationSourcePaths, NATIVE_QUALIFICATION_SOURCE_FILES, STAGING_FORWARD_OPERATOR_SOURCE_FILES,protectedStagingForwardOperatorSourcePaths, protectedToolingSourceDependencies as collect } from './protected-workflow-source'
const root=path.resolve(__dirname,'../../../..')
it('binds actual documentary/adjudication policy, command, native programme and mounted UI sources',()=>{
 const files=protectedWorkflowSourcePaths(root)
 for(const relative of [
  'scripts/bootstrap-v2/protected-workflow-source.ts','scripts/bootstrap-v2/workflow-source-families.ts',
  'db/auth/case-decision-guards.ts','db/auth/case-decision-json-source.ts',
  'db/migrations-platform/0120_case_disposition_adjudicability.sql',
  'lib/procedural-rules/case-workflow.ts','lib/procedural-rules/case-source.ts',
  'lib/procedural-rules/definition-schema.ts','lib/procedural-rules/client/model.ts',
  'lib/deadline-engine/deadline-day.ts','lib/api/crud-factory.ts',
  'app/api/arbitrations/route.ts','app/api/arbitrations/[id]/route.ts','app/api/grievances/[id]/status/route.ts',
  'components/procedure/adjudication-referral-console.tsx','components/procedure/representation-console.tsx',
  'components/procedure/rule-administration-console.tsx','components/procedure/controls.tsx',
  'components/grievances/grievance-detail-console.tsx',
 ])expect(files,relative).toContain('apps/union-eyes/'+relative)
 expect(files).toEqual([...new Set(files)].sort())
 expect(files.some(file=>file.includes('/__tests__/')||/\.(?:test|spec)\./.test(file))).toBe(false)
})

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import { createHash } from 'node:crypto'
const prefix='tooling/scripts/lib/'
const fixturePrefix=path.join(os.tmpdir(),'ue-protected-owner-')
const ownedFixtures:string[]=[]
afterEach(()=>{for(const fixture of ownedFixtures.splice(0)){assert(fixture.startsWith(fixturePrefix));fs.rmSync(fixture,{recursive:true})}})
function fixture(files:Record<string,string>){const root=fs.mkdtempSync(fixturePrefix);ownedFixtures.push(root);for(const[name,text]of Object.entries(files)){const file=path.join(root,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text)}return{root,run:(seeds=[prefix+'union-eyes-root.ts'])=>collect(root,seeds)}}
const code='throw Error("SOURCE_FILES_MUST_NOT_EXECUTE");export const value=1;'

it('binds all17 previously omitted source dependencies and immutable953authority bytes',()=>{
 const current=protectedWorkflowSourcePaths(root)
 for(const file of ["tooling/scripts/lib/ue-deadline-pending-index-retirement.ts", "tooling/scripts/lib/ue-disposable-container-ownership.mjs", "tooling/scripts/lib/ue-guarded-postgres-dump.mjs", "tooling/scripts/lib/ue-historical-protocol-admission-v1.mjs", "tooling/scripts/lib/ue-historical-protocol-definition-v1.json", "tooling/scripts/lib/ue-historical-protocol-source-v1.mjs", "tooling/scripts/lib/ue-historical-qualification.mjs", "tooling/scripts/lib/ue-migration-lineage-certification.mjs", "tooling/scripts/lib/ue-preserving-forward-shape-source.json", "tooling/scripts/lib/ue-preserving-forward-shapes.ts", "tooling/scripts/lib/ue-staging-0017-ownership.mjs", "tooling/scripts/lib/ue-staging-clone-qualification.mjs", "tooling/scripts/lib/ue-staging-historical-lineage.mjs", "tooling/scripts/lib/ue-v2-staging-candidate.json", "tooling/scripts/restore-union-eyes-snapshot.mjs", "tooling/scripts/write-union-eyes-current-catalog.ts", "apps/union-eyes/lib/operations/catalog-authority-contract.json"] as const)assert(current.includes(file),file)
 const bytes=fs.readFileSync(path.join(root,"apps/union-eyes/lib/operations/catalog-authority-contract.json"));assert.equal(createHash('sha256').update(bytes).digest('hex'),"04799e960c0feeaf12afb7462cf856eff4bd2d64762fbe46dc31b6d0e5fcb638");assert.equal(JSON.parse(bytes.toString()).payload.entries.length,953)
 assert.deepEqual(current,[...new Set(current)].sort())
})
it('transitive extensionless source and immutable JSON are captured without executing either module',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import './ue-nonprefix';"+code,[prefix+'ue-nonprefix.ts']:"import value from './ue-data.json';"+code,[prefix+'ue-data.json']:'{"version":1}'})
 assert.deepEqual(f.run(),[prefix+'ue-data.json',prefix+'ue-nonprefix.ts',prefix+'union-eyes-root.ts'])
})

it('literal exports require dynamicimport importtypes and importmeta JSON all close their owned edges',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"export {value} from './ue-export';import required=require('./ue-require');const later=import('./ue-later.mjs');type X=import('./ue-types').X;const data=new URL('./ue-data.json',import.meta.url);",[prefix+'ue-export.ts']:code,[prefix+'ue-require.ts']:code,[prefix+'ue-later.mjs']:code,[prefix+'ue-types.d.ts']:'export interface X {}',[prefix+'ue-data.json']:'[]'})
 assert.deepEqual(f.run(),Object.keys({[prefix+'union-eyes-root.ts']:1,[prefix+'ue-export.ts']:1,[prefix+'ue-require.ts']:1,[prefix+'ue-later.mjs']:1,[prefix+'ue-types.d.ts']:1,[prefix+'ue-data.json']:1}).sort())
})

it('explicit runtime mjs body and shadow declaration both bind their distinct transitive dependencies',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import './ue-shadow.mjs';",[prefix+'ue-shadow.mjs']:"import './ue-runtime-child.mjs';"+code,[prefix+'ue-shadow.d.mts']:"import type {X} from './ue-type-child';export interface Y extends X{}",[prefix+'ue-runtime-child.mjs']:code,[prefix+'ue-type-child.d.ts']:'export interface X {}'})
 assert.deepEqual(f.run(),[prefix+'union-eyes-root.ts',prefix+'ue-shadow.mjs',prefix+'ue-shadow.d.mts',prefix+'ue-runtime-child.mjs',prefix+'ue-type-child.d.ts'].sort())
})

it('extensionless value import cannot substitute its declaration for existing javascript runtime body',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import {value} from './ue-shadow';",[prefix+'ue-shadow.js']:code,[prefix+'ue-shadow.d.ts']:'export declare const value:number;'})
 assert.deepEqual(f.run(),[prefix+'union-eyes-root.ts',prefix+'ue-shadow.js',prefix+'ue-shadow.d.ts'].sort())
})

it('declaration-only runtime imports refuse while explicit and named type-only imports remain type sources',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import {X} from './ue-types';",[prefix+'ue-types.d.ts']:'export interface X {}'})
 assert.throws(()=>f.run(),/DECLARATION_WITHOUT_RUNTIME_BODY/)
 fs.writeFileSync(f.root+'/'+prefix+'union-eyes-root.ts',"import type {X} from './ue-types';import {type X as Y}from './ue-types';")
 assert.deepEqual(f.run(),[prefix+'union-eyes-root.ts',prefix+'ue-types.d.ts'].sort())
})

it('cycles duplicate edges and unreferenced ue facts do not expand the selected producer family',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import './ue-child';import './ue-child';",[prefix+'ue-child.ts']:"export *from './union-eyes-root';",[prefix+'ue-unreferenced-facts.mjs']:code})
 assert.deepEqual(f.run(),[prefix+'union-eyes-root.ts',prefix+'ue-child.ts'].sort())
})

it('source-file symlinks fail before binding target bytes',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import './ue-link.ts';",[prefix+'ue-real.ts']:code});fs.symlinkSync('ue-real.ts',f.root+'/'+prefix+'ue-link.ts')
 assert.throws(()=>f.run(),/SYMLINK_REFUSED/)
})

it('owned lexical import cannot follow a symlinked directory outside its source owner',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import './link/ue-body.ts';",'outside/ue-body.ts':code});fs.symlinkSync(f.root+'/outside',f.root+'/'+prefix+'link','dir')
 assert.throws(()=>f.run(),/SYMLINK_REFUSED/)
})

it('test and fixture imports are refused instead of absorbed into production commitments',()=>{
 for(const name of ['ue-child.test.ts','__tests__/child.ts','__fixtures__/child.ts']){const f=fixture({[prefix+'union-eyes-root.ts']:"import './"+name+"';",[prefix+name]:code});assert.throws(()=>f.run(),/SCOPE_OR_TEST_REFUSED/)}
})

it('unresolved relative owned module refuses rather than silently omitting its body',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import './ue-absent';"});assert.throws(()=>f.run(),/UNRESOLVED/)
})

it('malformed owned executable source and invalid immutable JSON each refuse',()=>{
 const broken=fixture({[prefix+'union-eyes-root.ts']:"import './ue-broken';",[prefix+'ue-broken.ts']:'export {;'});assert.throws(()=>broken.run(),/PARSE_REFUSED/)
 const json=fixture({[prefix+'union-eyes-root.ts']:"import data from './ue-broken.json';",[prefix+'ue-broken.json']:'{"'});assert.throws(()=>json.run(),SyntaxError)
})

it('literal directory URLs neither absorb unrelated trees nor bypass symlink protection',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"new URL('./owned/',import.meta.url);",[prefix+'owned/ue-unselected.ts']:code});assert.deepEqual(f.run(),[prefix+'union-eyes-root.ts'])
 fs.writeFileSync(f.root+'/'+prefix+'union-eyes-root.ts',"new URL('./link/nested/',import.meta.url);");fs.mkdirSync(f.root+'/outside/nested',{recursive:true});fs.symlinkSync(f.root+'/outside',f.root+'/'+prefix+'link','dir');assert.throws(()=>f.run(),/SYMLINK_REFUSED/)
})

it('outside-owner and package imports remain separate ownership boundaries',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:"import '../../../apps/other-product/invalid.ts';import 'unavailable-external-package';",'apps/other-product/invalid.ts':'export {;'});assert.deepEqual(f.run(),[prefix+'union-eyes-root.ts'])
})


it('same-owner seeds reject traversal aliases empty segments and backslashes before filesystem access',()=>{
 const f=fixture({[prefix+'union-eyes-root.ts']:code,'outside.ts':code})
 for(const seed of ['tooling/scripts/../../outside.ts','tooling/scripts/../../../outside.ts','tooling/scripts/lib/../outside.ts','tooling/scripts//lib/union-eyes-root.ts','tooling/scripts/./lib/union-eyes-root.ts','tooling/scripts/..\\..\\outside.ts'])
  assert.throws(()=>f.run([seed]),/NONCANONICAL_PATH/)
})

it('binds native workflow CLI programmes and immutable inputs while retaining the exact test boundary', async()=>{
 const {parse}=await import('yaml')
 const selected=protectedWorkflowSourcePaths(root)
 for(const name of NATIVE_QUALIFICATION_SOURCE_FILES)assert(selected.includes(name),'Unbound native acceptance source: '+name)
 const workflow=parse(fs.readFileSync(path.join(root,'.github/workflows/ue-native-postgres.yml'),'utf8')) as {jobs:Record<string,{steps:Array<{run?:string}>}>}
 const commands=Object.values(workflow.jobs).flatMap(job=>job.steps.map(step=>step.run??''))
 const invoked=[...new Set(commands.flatMap(command=>[...command.matchAll(/tooling\/scripts\/[A-Za-z0-9_./-]+\.(?:json|[cm]?[jt]s)\b/g)].map(match=>match[0])))].filter(name=>!/\.(?:test|spec)\./.test(name))
 assert(invoked.includes('tooling/scripts/provision-ue-native-historical-contexts.mjs'))
 for(const name of invoked)assert(selected.includes(name),'Workflow source entrypoint/input is outside its registered owner: '+name)
 for(const name of ['tooling/scripts/lib/ue-historical-native-bindings.test.mjs','apps/union-eyes/db/__tests__/enhanced-rbac.postgres.test.ts','apps/union-eyes/db/__tests__/fixtures/additional-historical-case.ts'])assert(!selected.includes(name),'Tests must remain outside production source commitments: '+name)
 assert(Object.isFrozen(NATIVE_QUALIFICATION_SOURCE_FILES))
})

it('native CLI ownership is explicit and its selected literal closure neither executes source nor absorbs unrelated ue facts',()=>{
 const entries=Object.fromEntries(NATIVE_QUALIFICATION_SOURCE_FILES.map(name=>[name,name.endsWith('.json')?'{}':name.endsWith('.yml')?'name: fixture\njobs: {}\n':code]))
 entries['tooling/scripts/provision-ue-native-historical-contexts.mjs']="import './lib/ue-native-literal-child.mjs';"+code
 entries['tooling/scripts/lib/ue-native-literal-child.mjs']=code
 entries['tooling/scripts/lib/ue-unrelated-native-facts.mjs']='export {;'
 const f=fixture(entries)
 const explicit=protectedNativeQualificationSourcePaths(f.root)
 assert.deepEqual(explicit,[...NATIVE_QUALIFICATION_SOURCE_FILES])
 const actual=collect(f.root,explicit.filter(name=>name.startsWith('tooling/scripts/')))
 assert(actual.includes('tooling/scripts/lib/ue-native-literal-child.mjs'))
 assert(!actual.includes('tooling/scripts/lib/ue-unrelated-native-facts.mjs'))
 assert(actual.every(name=>!/\.(?:test|spec)\./.test(name)))
})

it('missing or symlinked native entrypoints and asset owners refuse before source-plan generation',()=>{
 const entries=Object.fromEntries(NATIVE_QUALIFICATION_SOURCE_FILES.map(name=>[name,name.endsWith('.json')?'{}':code]))
 const f=fixture(entries)
 for(const name of NATIVE_QUALIFICATION_SOURCE_FILES){
  const file=path.join(f.root,name),bytes=fs.readFileSync(file);fs.unlinkSync(file)
  assert.throws(()=>protectedNativeQualificationSourcePaths(f.root),/NATIVE_QUALIFICATION_SOURCE_FILE_REQUIRED/)
  fs.writeFileSync(file,bytes)
 }
 const entry=path.join(f.root,'tooling/scripts/provision-ue-native-historical-contexts.mjs');fs.unlinkSync(entry);fs.writeFileSync(path.join(f.root,'unowned.mjs'),code);fs.symlinkSync(path.join(f.root,'unowned.mjs'),entry)
 assert.throws(()=>protectedNativeQualificationSourcePaths(f.root),/NATIVE_QUALIFICATION_SOURCE_SYMLINK_REFUSED/)
})


it('binds the existing staging operator package workflow image and job without adding tests or unrelated tooling',()=>{
 const selected=protectedWorkflowSourcePaths(root)
 for(const name of STAGING_FORWARD_OPERATOR_SOURCE_FILES)assert(selected.includes(name),'Unbound existing staging operator source:'+name)
 assert.equal(STAGING_FORWARD_OPERATOR_SOURCE_FILES.length,14);assert(Object.isFrozen(STAGING_FORWARD_OPERATOR_SOURCE_FILES))
 assert(!selected.includes('tooling/scripts/test_run_ue_v2_forward_upgrade_job.py'))
 assert(!selected.includes('tooling/scripts/lib/ue-v2-forward-upgrade.test.ts'))
})
it('refuses missing or symlinked staging owner files before constructing a source plan',()=>{
 const f=fixture(Object.fromEntries(STAGING_FORWARD_OPERATOR_SOURCE_FILES.map(name=>[name,code])))
 assert.deepEqual(protectedStagingForwardOperatorSourcePaths(f.root),[...STAGING_FORWARD_OPERATOR_SOURCE_FILES])
 for(const name of STAGING_FORWARD_OPERATOR_SOURCE_FILES){const file=path.join(f.root,name);const bytes=fs.readFileSync(file);fs.unlinkSync(file);assert.throws(()=>protectedStagingForwardOperatorSourcePaths(f.root),/STAGING_OPERATOR_SOURCE_REQUIRED/);fs.writeFileSync(file,bytes)}
 const target=path.join(f.root,STAGING_FORWARD_OPERATOR_SOURCE_FILES[0]);fs.unlinkSync(target);fs.writeFileSync(path.join(f.root,'outside'),code);fs.symlinkSync(path.join(f.root,'outside'),target);assert.throws(()=>protectedStagingForwardOperatorSourcePaths(f.root),/STAGING_OPERATOR_SOURCE_REQUIRED/)
})
