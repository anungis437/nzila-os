import assert from 'node:assert/strict'
import test from 'node:test'
import {FORWARD_OPERATOR_REQUIRED_ASSETS,FORWARD_OPERATOR_QUALIFICATION_ASSETS,assertForwardOperatorAssetInventory,operatorSourceRelativePath,operatorSourceOrigin,operatorAssemblyRuntimeBaseImage} from './ue-v2-forward-operator-package-contract.mjs'
const inventory=()=>({version:2,qualificationOnly:false,requiredFiles:[...FORWARD_OPERATOR_REQUIRED_ASSETS],files:Object.fromEntries(FORWARD_OPERATOR_REQUIRED_ASSETS.map(name=>[name,'a'.repeat(64)]))})
test('the closed managed source package includes the independent predecessor, current plan and bundle without credentials',()=>{
 assertForwardOperatorAssetInventory(inventory());assert(Object.isFrozen(FORWARD_OPERATOR_REQUIRED_ASSETS))
 for(const name of ['baseline/manifest.json','baseline/layout.json','baseline/migration-metadata.json','source-plan.json','source-forward-bundle.json'])assert(FORWARD_OPERATOR_REQUIRED_ASSETS.includes(name))
 assert(!FORWARD_OPERATOR_REQUIRED_ASSETS.some(name=>/password|credential|connection|environment/.test(name)))
})
test('old generic package version cannot substitute for managed source admission',()=>{const value=inventory();value.version=1;assert.throws(()=>assertForwardOperatorAssetInventory(value),/MANAGED_SOURCE_PACKAGE_REQUIRED/)})
test('missing or additional private files cannot be laundered into the published operator inventory',()=>{
 for(const mutate of [value=>{delete value.files['baseline/migration-metadata.json']},value=>{value.files['admin-password.json']='a'.repeat(64)},value=>value.requiredFiles.push('extra.json'),value=>{value.files['schema.sql']='not-a-digest'}]){const value=inventory();mutate(value);assert.throws(()=>assertForwardOperatorAssetInventory(value))}
})
test('per-module origins preserve each original source asset anchor inside the fixed operations image',()=>{
 assert.equal(operatorSourceOrigin('/app/ue-forward-upgrade','tooling/scripts/lib/union-eyes-current-admission-source.ts'),'file:///app/ue-forward-upgrade/source/tooling/scripts/lib/union-eyes-current-admission-source.ts')
 assert.equal(new URL('../../../apps/union-eyes/db/auth/current-admission-source-contract.json',operatorSourceOrigin('/app/ue-forward-upgrade','tooling/scripts/lib/union-eyes-current-admission-source.ts')).href,'file:///app/ue-forward-upgrade/source/apps/union-eyes/db/auth/current-admission-source-contract.json')
})
test('traversal aliases and absolute or foreign container roots are refused before file IO',()=>{
 for(const value of ['/etc/passwd','../outside','apps/../outside','apps//source','apps/./source','apps\\source',''])assert.throws(()=>operatorSourceRelativePath(value),/SOURCE_PATH_REFUSED/)
 assert.throws(()=>operatorSourceOrigin('/tmp/other','tooling/scripts/source.ts'),/CLOSED_CONTAINER_ROOT_REQUIRED/)
})

test('unadmitted engineering assembly omits future approval and image files and cannot impersonate an admitted inventory',()=>{
 const value={version:2,qualificationOnly:true,requiredFiles:[...FORWARD_OPERATOR_QUALIFICATION_ASSETS],files:Object.fromEntries(FORWARD_OPERATOR_QUALIFICATION_ASSETS.map(name=>[name,'a'.repeat(64)]))}
 assertForwardOperatorAssetInventory(value,{qualificationOnly:true})
 assert(!value.requiredFiles.includes('source-admission.json'));assert(!value.requiredFiles.includes('release-manifest.json'))
 assert.throws(()=>assertForwardOperatorAssetInventory(value),/PACKAGE_PHASE_MISMATCH/)
})

test('qualification runtime derives only the immutable Node base from the exact application Dockerfile',()=>{
 const base='node:22-slim@sha256:'+'a'.repeat(64)
 assert.equal(operatorAssemblyRuntimeBaseImage('# app runtime\nFROM '+base+' AS base\nRUN true'),base)
 for(const value of ['FROM node:22-slim AS base','FROM ${RUNTIME_IMAGE} AS base','FROM node:20-slim@sha256:'+'a'.repeat(64)+' AS base','FROM '+base+' AS other','FROM attacker.example/node:22-slim@sha256:'+'a'.repeat(64)+' AS base'])assert.throws(()=>operatorAssemblyRuntimeBaseImage(value),/SOURCE_PINNED_NODE_RUNTIME_REQUIRED/)
})
