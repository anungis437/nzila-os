import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { compilePublishedToolchainConfig, installPublishedToolchainLinks, assertPublishedToolchainConfig } from './ue-published-toolchain-config.mjs'
const W = process.env.UE_PUBLISHED_CONFIG_TEST_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const epochs = ['fbd697f5144ef369d818808079ed7fee84a945b9','ca194fc070aee492d96e81b6874f5ac98702b740','6a60c95c9de17e9343e0414bb51766afbc190054','3c57086c84ed81039afebc4bb0f98d99ce7ced2a']
function source(publication) {
 const git = args => execFileSync('git', ['-c','core.fsmonitor=false',...args], { cwd: W, maxBuffer: 64*1024**2, env: {...process.env,GIT_OPTIONAL_LOCKS:'0'} })
 const rows=git(['ls-tree','-rz','--full-tree',publication]).toString().split('\0').filter(Boolean)
 const entries=new Map(rows.map(row=>{const m=row.match(/^(\d+) blob ([a-f0-9]{40})\t(.+)$/);assert(m);return[m[3],{mode:m[1],blob:m[2]}]}))
 const changed=new Map(),read=name=>changed.has(name)?changed.get(name):git(['cat-file','blob',entries.get(name).blob])
 return {entries,read,changed}
}
for(const epoch of epochs) test('recovers actual rootless published config export/extends chain '+epoch,()=>{
 const input=source(epoch),result=compilePublishedToolchainConfig(input)
 assert.deepEqual(result.optionalRoot,[{path:'tsconfig.json',presentInPublication:false},{path:'tsconfig.base.json',presentInPublication:false}])
 assert.deepEqual(result.files.map(row=>row.path),['apps/union-eyes/tsconfig.json','packages/config/package.json','packages/config/tsconfig.base.json','packages/config/tsconfig.nextjs.json'])
 assert.equal(result.edges.length,3);assert.equal(result.currentConfigFallback,false)
})
for(const [name,mutate,pattern]of[
 ['missing required app config',s=>s.entries.delete('apps/union-eyes/tsconfig.json'),/Required published config absent/],
 ['missing required published base',s=>s.entries.delete('packages/config/tsconfig.base.json'),/Required published config absent/],
 ['published config cycle',s=>s.changed.set('packages/config/tsconfig.base.json',Buffer.from(JSON.stringify({extends:'./tsconfig.base.json'}))),/extends cycle/],
 ['escaping published export',s=>{const p=JSON.parse(s.read('packages/config/package.json'));p.exports['./tsconfig/nextjs']='../../../current.json';s.changed.set('packages/config/package.json',Buffer.from(JSON.stringify(p)))},/export escaped/],
 ['conditional unreviewed config export',s=>{const p=JSON.parse(s.read('packages/config/package.json'));p.exports['./tsconfig/nextjs']={default:'./tsconfig.nextjs.json'};s.changed.set('packages/config/package.json',Buffer.from(JSON.stringify(p)))},/fixed source path/],
 ['published config symlink',s=>s.entries.set('packages/config/tsconfig.base.json',{...s.entries.get('packages/config/tsconfig.base.json'),mode:'120000'}),/100644/],
])test('refuses '+name,()=>{const input=source(epochs[0]);mutate(input);assert.throws(()=>compilePublishedToolchainConfig(input),pattern)})
test('owned app overlay resolves exact published config and catches a changed asset',()=>{
 const input=source(epochs[0]),closure=compilePublishedToolchainConfig(input),root=fs.mkdtempSync(path.join(os.tmpdir(),'ue-config-owned-control-'))
 try{for(const row of closure.files){const p=path.join(root,row.path);fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,input.read(row.path))}installPublishedToolchainLinks(root,closure);assertPublishedToolchainConfig(root,closure);fs.appendFileSync(path.join(root,'packages/config/tsconfig.base.json'),' ');assert.throws(()=>assertPublishedToolchainConfig(root,closure),/Published config changed/)}finally{fs.rmSync(root,{recursive:true})}
})
test('refuses a shared app node_modules link without writing through it',()=>{
 const input=source(epochs[0]),closure=compilePublishedToolchainConfig(input),root=fs.mkdtempSync(path.join(os.tmpdir(),'ue-config-bridge-control-')),shared=fs.mkdtempSync(path.join(os.tmpdir(),'ue-config-shared-control-'))
 try{fs.mkdirSync(path.join(root,'apps/union-eyes'),{recursive:true});fs.mkdirSync(path.join(root,'packages/config'),{recursive:true});fs.symlinkSync(shared,path.join(root,'apps/union-eyes/node_modules'),'dir');assert.throws(()=>installPublishedToolchainLinks(root,closure),/Refuse shared dependency mutation/);assert.deepEqual(fs.readdirSync(shared),[])}finally{fs.rmSync(root,{recursive:true});fs.rmSync(shared,{recursive:true})}
})
