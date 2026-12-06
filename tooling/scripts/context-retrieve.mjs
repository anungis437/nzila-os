#!/usr/bin/env node
// Commit-pinned, read-only context delivery. Never executes registry source or grants authority.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const CATALOG = 'governance/portfolio/product-catalog.json'
const REGISTRY = 'packages/platform-contracts/src/registry.ts'
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const bytes = value => encodeURIComponent(value).replace(/%[0-9A-F]{2}/g,'x').length

// Deliberately restricted literal-data grammar. Unsupported syntax must fall back to full read.
export function registryRecords(text) {
  if (typeof text!=='string' || text.length>2_000_000) throw Error('Unsupported registry size')
  const markers=[...text.matchAll(/^const APP_REGISTRY_RAW: AppManifestInput\[\] = \[\r?$/gm)]
  if (markers.length!==1) throw Error('Unsupported registry declaration')
  const prefix=text.slice(0,markers[0].index).replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*/g,'').trim()
  if (!/^import type \{ AppManifestInput \} from '\.\/app-registry\.js'\s+import \{ validateAppRegistry \} from '\.\/app-registry\.js'$/.test(prefix)) throw Error('Unsupported registry preamble')
  const lexer=/\s+|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:\\[^\r\n]|[^'\\\r\n])*'|"(?:\\[^\r\n]|[^"\\\r\n])*"|[A-Za-z_$][\w$]*|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\]:,]/gy
  lexer.lastIndex=markers[0].index+markers[0][0].lastIndexOf('[')
  const next=()=>{
    while (true) {
      const m=lexer.exec(text)
      if (!m) throw Error('Unsupported registry literal')
      if (/^(?:\s|\/\/|\/\*)/.test(m[0])) continue
      return {raw:m[0],start:m.index,end:lexer.lastIndex}
    }
  }
  let token=next()
  const take=raw=>{if(token.raw!==raw)throw Error('Unexpected registry token');const old=token;token=next();return old}
  const plain=t=>/^['"][A-Za-z0-9_@/.-]+['"]$/.test(t.raw)?t.raw.slice(1,-1):null
  const parse=(depth=0)=>{
    if(depth>64)throw Error('Registry nesting limit')
    const start=token.start
    if(token.raw==='{'||token.raw==='['){
      const object=token.raw==='{',end=object?'}':']',fields=new Map(),items=[]
      take(token.raw)
      while(token.raw!==end){
        if(object){
          const key=/^[A-Za-z_$][\w$]*$/.test(token.raw)?token.raw:plain(token)
          if(!key||fields.has(key))throw Error('Unsupported or duplicate registry key')
          take(token.raw);take(':');fields.set(key,parse(depth+1))
        }else items.push(parse(depth+1))
        if(token.raw!==end)take(',')
      }
      // Do not lex arbitrary code after the top-level array.
      const close=token
      if(depth!==0)take(end)
      return {start,end:close.end,fields:object?fields:null,items:object?null:items}
    }
    if(!/^['"]/.test(token.raw)&&! /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)$/.test(token.raw))throw Error('Nonliteral registry value')
    const leaf=take(token.raw)
    return {start,end:leaf.end,literal:plain(leaf)}
  }
  const root=parse()
  if(!root.items||!/^;?[ \t]*\r?\n(?:[ \t]*\r?\n)*\/\*\* Parsed registry with Zod defaults filled in\. \*\/\r?\nexport \{ APP_REGISTRY_RAW as APP_REGISTRY \}(?:\r?\n|$)/.test(text.slice(root.end)))throw Error('Unsupported registry array suffix')
  const records=new Map()
  for(const item of root.items){
    const id=item.fields?.get('id')?.literal,packageName=item.fields?.get('packageName')?.literal
    if(!idPattern.test(id??'')||!packageName||records.has(id))throw Error('Invalid registry identity')
    records.set(id,{id,packageName,lineStart:text.slice(0,item.start).split('\n').length,lineEnd:text.slice(0,item.end).split('\n').length,source:text.slice(item.start,item.end)})
  }
  if(!records.size)throw Error('Empty registry')
  return records
}

export function catalogRecord(text,id){
  const doc=JSON.parse(text)
  if(!Array.isArray(doc.products)||!Array.isArray(doc.engines)||doc.products.some(p=>!idPattern.test(p?.id??''))||new Set(doc.products.map(p=>p.id)).size!==doc.products.length)throw Error('Invalid catalog identity')
  const product=doc.products.find(p=>p.id===id)
  if(!product)throw Error('Missing product')
  if(doc.engines.some(e=>!idPattern.test(e?.id??'')||!Array.isArray(e.consumers)||e.consumers.some(x=>typeof x!=='string'))||new Set(doc.engines.map(e=>e.id)).size!==doc.engines.length)throw Error('Invalid engine identity')
  return {kind:'catalog-product',selector:id,catalogSchema:doc.schema_version??null,catalogAuthority:doc.authority??null,product,relatedEngines:doc.engines.filter(e=>e.consumers.includes(id)),boundary:'Other products, unrelated engines and global scoring/capital models omitted. Read full source for portfolio-wide decisions. Not a current readiness or authority assertion.'}
}

export function makeProjector(readText){
  const cache=new Map()
  const source=path=>{if(!cache.has(path))cache.set(path,readText(path));return cache.get(path)}
  let registry
  return (path,id,packageName)=>{
    if(!idPattern.test(id??''))throw Error('Invalid product selector')
    if(path===CATALOG)return catalogRecord(source(path),id)
    if(path===REGISTRY){
      registry??=registryRecords(source(path))
      const record=registry.get(id)
      if(!record||(packageName&&packageName!==record.packageName))throw Error('Registry identity mismatch')
      return {kind:'registry-literal',selector:id,...record,boundary:'Complete declared record only; imports, other records, default/schema evaluation and helper behavior excluded. Read full sources for registry edits, cross-product or authorization decisions.'}
    }
    throw Error('Unsupported projection source')
  }
}

export function scopePlan(plan,{profile='orientation',productId=null,packageName=null,project}){
  if(!['orientation','full'].includes(profile))throw Error('Unsupported retrieval profile')
  if(productId!==null&&!idPattern.test(productId))throw Error('Invalid product selector')
  const root=plan.sources.find(s=>s.path==='AGENTS.md')
  const sources=plan.sources.map(s=>{
    if(s.path==='CLAUDE.md'&&root&&root.blob===s.blob)return {...s,delivery:'IDENTICAL_ALIAS',aliasOf:'AGENTS.md',loadedBytes:0,reason:'Byte-identical root policy; both path identities retained'}
    if(profile==='orientation'&&productId&&[CATALOG,REGISTRY].includes(s.path)){
      try{const projection=project(s.path,productId,packageName),loadedBytes=bytes(JSON.stringify(projection));if(loadedBytes>=s.bytes)return {...s,delivery:'FULL',loadedBytes:s.bytes,reason:'Projection would not reduce source bytes'};return {...s,delivery:'SCOPED',loadedBytes,projection}}
      catch{return {...s,delivery:'FULL',loadedBytes:s.bytes,reason:'Projection unavailable or unsupported; full read required'}}
    }
    return {...s,delivery:'FULL',loadedBytes:s.bytes}
  })
  const loadedSourceBytes=sources.reduce((sum,s)=>sum+s.loadedBytes,0),loadedFiles=sources.filter(s=>s.delivery!=='IDENTICAL_ALIAS').length
  const fullSourceBytes=sources.filter(s=>s.delivery==='FULL').reduce((n,s)=>n+s.bytes,0)
  const {maxBytes,maxFiles}=plan.budget
  return {schemaVersion:1,commit:plan.commit,route:plan.route,host:plan.host,profile,productId,authority:'discovery-only',qualification:'NOT_PROVEN',sources,originalBytes:plan.totalBytes,originalFiles:plan.fileCount,loadedSourceBytes,loadedFiles,fullSourceBytes,budget:{maxBytes,maxFiles,status:loadedSourceBytes>maxBytes||loadedFiles>maxFiles?'REVIEW_REQUIRED':'WITHIN_BUDGET'},note:'Projected payloads are complete selected records; full reads remain required. Whole source blobs are retained for drift. Orientation only: use full profile for implementation decisions involving catalog or registry, portfolio-wide comparisons, security, authority or acceptance. Metadata envelope overhead is separate; actual agent consumption is unmeasured.'}
}

export async function retrieve(cwd,selector,ref='HEAD',host='generic',profile='orientation'){
  const product=typeof selector==='string'&&selector.startsWith('product:')
  const id=product?selector.slice(8):selector
  if(!idPattern.test(id??''))throw Error('Invalid selector')
  const {runPlan}=await import('./context-plan.mjs')
  const {inspectProducts}=await import('./context-contracts.mjs')
  const {trackedBlob}=await import('./context-drift.mjs')
  let plan,productId=null,packageName=null
  if(product){const result=await inspectProducts(cwd,id,ref,host);if(result.rootPolicyParity!=='MATCH'||result.contract.binding!=='MANIFEST_OBSERVED')throw Error('Unresolved product or root policy parity');plan={...result.plan,commit:result.commit};productId=id;packageName=result.contract.workspace.packageName}
  else{plan=runPlan(cwd,id,ref,host);if(id==='civic')productId=id}
  const readText=path=>{const s=plan.sources.find(x=>x.path===path);if(!s||trackedBlob(cwd,plan.commit,path).blob!==s.blob)throw Error('Unverified source');return execFileSync('git',['show',plan.commit+':'+path],{cwd,encoding:'utf8',maxBuffer:2_000_000})}
  return scopePlan(plan,{profile,productId,packageName,project:makeProjector(readText)})
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{if(process.argv.length<3||process.argv.length>6)throw Error('Usage: node tooling/scripts/context-retrieve.mjs <route|product:id> [ref] [generic|claude] [orientation|full]');process.stdout.write(JSON.stringify(await retrieve(process.cwd(),...process.argv.slice(2)))+'\n')}
  catch(error){console.error(error.message);process.exitCode=1}
}
