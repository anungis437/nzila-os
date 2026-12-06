#!/usr/bin/env node
import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {parseTree} from './context-inventory.mjs'
import {runPlan} from './context-plan.mjs'
import {inspectProducts} from './context-contracts.mjs'
import {commitId,trackedBlob,snapshot} from './context-drift.mjs'
import {profile,validateIntent,policyMetadata,makeReceipt,verifyReceiptShape,evaluateResume} from './context-handoff-core.mjs'
const controls=['pnpm-workspace.yaml','governance/portfolio/product-catalog.json','packages/platform-contracts/src/registry.ts','tooling/scripts/context-handoff-core.mjs','tooling/scripts/context-handoff.mjs','docs/context-architecture/routes.json','docs/context-architecture/processes.json','docs/context-architecture/institutional-map.json','docs/context-architecture/qualification.md','docs/context-architecture/workstreams/continuity-verification.md','docs/architecture/AGENT_TOOL_FABRIC.md','docs/categories/platform-and-operations/ai-dev-agents/agent-operating-model.md']
const git=(cwd,args)=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:128*1024*1024})
export async function capture(cwd,intent,ref='HEAD'){
 validateIntent(intent)
 const commit=commitId(cwd,ref),mode=profile(intent.host).mode
 const entries=parseTree(git(cwd,['ls-tree','-r','-z','--full-tree',commit]))
 let snap
 if(intent.selector.startsWith('product:')){
   const p=await inspectProducts(cwd,intent.selector.slice(8),commit,mode)
   if(p.rootPolicyParity!=='MATCH'||p.contract.binding!=='MANIFEST_OBSERVED')throw Error('Unresolved product or root policy')
   snap={...snapshot(cwd,{...p.plan,commit},intent.register),kind:'product',product:p.contract}
 }else snap=snapshot(cwd,runPlan(cwd,intent.selector,commit,mode),intent.register)
 return makeReceipt(intent,commit,snap,policyMetadata(entries,intent.host,[...new Set([...intent.targets,...snap.sources.map(s=>s.path),intent.register])]),controls.map(p=>trackedBlob(cwd,commit,p)))
}
export async function resume(cwd,receipt,host,ref='HEAD',remote=null){
 verifyReceiptShape(receipt)
 const original=await capture(cwd,receipt.intent,receipt.commit)
 const current=await capture(cwd,{...receipt.intent,host},ref)
 const state={head:commitId(cwd,'HEAD'),dirty:git(cwd,['status','--porcelain=v1','-z','--untracked-files=all']).length>0,remote}
 return evaluateResume(receipt,original,current,state)
}
function readJson(path){const b=readFileSync(path);if(b.length>1024*1024)throw Error('Input exceeds size limit');return JSON.parse(b.toString('utf8'))}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{
 const [mode,file,host,ref,remote]=process.argv.slice(2)
 if(!file)throw Error('Usage: capture <intent.json> [ref] | resume <receipt.json> <host> [ref] [observed-remote-sha]')
 if(mode==='capture'&&process.argv.length<=5)console.log(JSON.stringify(await capture(process.cwd(),readJson(file),host??'HEAD'),null,2))
 else if(mode==='resume'&&host&&process.argv.length<=7){const r=await resume(process.cwd(),readJson(file),host,ref??'HEAD',remote??null);console.log(JSON.stringify(r,null,2));if(r.status!=='METADATA_MATCH')process.exitCode=2}
 else throw Error('Invalid command arguments')
 }catch(e){console.error('Handoff validation failed: '+e.message);process.exitCode=1}
}
