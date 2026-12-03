/** Closed existing-operator asset and source paths; no admission decision or IO. */
import assert from 'node:assert/strict'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
const commonAssets=[
 'operator-build-binding.json','catalog-queries.json','expected-catalog.json','export-qualification.json','schema.sql',
 'source-plan.json','source-forward-bundle.json','committed-source-files.json',
 ...['artifact-manifest.json','catalog-queries.json','expected-catalog.json','export-qualification.json','layout.json','manifest.json','migration-metadata.json','roles.sql','schema-restore.sql','schema.sql','source-plan.json'].map(name=>'baseline/'+name),
]
export const FORWARD_OPERATOR_QUALIFICATION_ASSETS=Object.freeze([...commonAssets].sort())
export const FORWARD_OPERATOR_REQUIRED_ASSETS=Object.freeze([...commonAssets,'source-admission.json','change-record.json','release-manifest.json'].sort())
export function assertForwardOperatorAssetInventory(manifest,{qualificationOnly=false}={}){
 assert.equal(manifest.version,2,'UE_UPGRADE_MANAGED_SOURCE_PACKAGE_REQUIRED')
 assert.equal(manifest.qualificationOnly,qualificationOnly,'UE_UPGRADE_PACKAGE_PHASE_MISMATCH')
 const names=qualificationOnly?FORWARD_OPERATOR_QUALIFICATION_ASSETS:FORWARD_OPERATOR_REQUIRED_ASSETS
 assert.deepEqual(manifest.requiredFiles,names,'UE_UPGRADE_CLOSED_ASSET_INVENTORY_REQUIRED')
 assert.deepEqual(Object.keys(manifest.files).sort(),names,'UE_UPGRADE_CLOSED_ASSET_INVENTORY_REQUIRED')
 for(const digest of Object.values(manifest.files))assert.match(digest,/^[a-f0-9]{64}$/,'UE_UPGRADE_ASSET_DIGEST_REQUIRED')
}
export function operatorSourceRelativePath(name){
 assert.equal(typeof name,'string');assert(!path.isAbsolute(name)&&!name.includes('\\')&&!name.split('/').some(part=>!part||part==='.'||part==='..'),'UE_UPGRADE_SOURCE_PATH_REFUSED')
 assert.equal(path.posix.normalize(name),name,'UE_UPGRADE_SOURCE_PATH_REFUSED')
 return name
}
export function operatorSourceOrigin(containerRoot,name){
 assert.equal(containerRoot,'/app/ue-forward-upgrade','UE_UPGRADE_CLOSED_CONTAINER_ROOT_REQUIRED')
 return pathToFileURL(path.join(containerRoot,'source',operatorSourceRelativePath(name))).href
}

export function operatorAssemblyRuntimeBaseImage(dockerfile){
 assert.equal(typeof dockerfile,'string')
 const first=dockerfile.split(/\r?\n/).find(line=>/^FROM\s/i.test(line))
 const matched=/^FROM (node:[0-9]+(?:\.[0-9]+)*-slim@sha256:[a-f0-9]{64}) AS base$/.exec(first??'')
 assert(matched&&Number(matched[1].match(/^node:([0-9]+)/)[1])>=22,'UE_UPGRADE_SOURCE_PINNED_NODE_RUNTIME_REQUIRED')
 return matched[1]
}
