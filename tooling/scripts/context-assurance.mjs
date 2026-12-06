#!/usr/bin/env node
// Structural assurance only: never a release gate or an authority evaluator.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { run, parseTree } from './context-inventory.mjs'
import { makePlan, validateProcesses } from './context-plan.mjs'
import { deriveContracts } from './context-contracts.mjs'
import { makeProjector, scopePlan } from './context-retrieve.mjs'

export function assess(cwd, ref='HEAD') {
  const inventory=run(cwd,ref), commit=inventory.commit
  const git=args=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:128*1024*1024})
  const entries=parseTree(git(['ls-tree','-r','-z','--full-tree',commit]))
  const regular=path=>['100644','100755'].includes(entries.get(path)?.mode)
  const json=path=>{
    if (!regular(path)) throw new Error('Missing regular catalog: '+path)
    return JSON.parse(git(['show',commit+':'+path]))
  }
  const routes=json('docs/context-architecture/routes.json'), processes=json('docs/context-architecture/processes.json')
  const errors=validateProcesses(processes,routes)
  if (errors.length) throw new Error(errors.join('\n'))
  const productReport=deriveContracts(inventory,entries)
  if (productReport.rootPolicyParity!=='MATCH') throw new Error('Root policy parity: '+productReport.rootPolicyParity)
  const sizes=new Map()
  const sizeOf=path=>{
    if (!sizes.has(path)) sizes.set(path,Number(git(['cat-file','-s',commit+':'+path]).trim()))
    return sizes.get(path)
  }
  const project=makeProjector(path=>{if(!regular(path))throw Error('Missing regular projection source');return git(['show',commit+':'+path])})
  const plans=[]
  for (const [kind,rows] of [['route',routes.routes],['product',productReport.contracts]]) {
    for (const route of rows) for (const host of ['generic','claude']) {
      const p=makePlan({route,entries,host,sizeOf})
      const scoped=scopePlan({...p,commit},{productId:kind==='product'||route.id==='civic'?route.id:null,packageName:route.workspace?.packageName??null,project})
      const envelopeBytes=Buffer.byteLength(JSON.stringify(scoped))+1
      const estimatedInputBytes=scoped.fullSourceBytes+envelopeBytes
      plans.push({kind,id:route.id,host,fileCount:p.fileCount,totalBytes:p.totalBytes,budget:p.budget.status,orientation:{loadedSourceBytes:scoped.loadedSourceBytes,loadedFiles:scoped.loadedFiles,envelopeBytes,estimatedInputBytes,status:scoped.budget.status,estimatedStatus:estimatedInputBytes>p.budget.maxBytes||scoped.loadedFiles>p.budget.maxFiles?'REVIEW_REQUIRED':'WITHIN_BUDGET',scopedSources:scoped.sources.filter(s=>s.delivery==='SCOPED').length,aliases:scoped.sources.filter(s=>s.delivery==='IDENTICAL_ALIAS').length,projectionUnavailable:scoped.sources.filter(s=>s.reason==='Projection unavailable or unsupported; full read required').length}})
    }
  }
  return {schemaVersion:1,commit,authority:'discovery-only',structural:'PASS',qualification:'NOT_PROVEN',
    counts:{tracked:inventory.classification.length,workspaces:inventory.graph.nodes.length,edges:inventory.graph.edges.length,products:productReport.contracts.length,engines:inventory.engines.length,routes:routes.routes.length,processes:processes.processes.length,plans:plans.length},
    debt:{unclassified:inventory.counts.unclassified??0,unresolvedWorkspaceReferences:inventory.graph.unresolved.length,unboundProducts:productReport.contracts.filter(c=>c.binding==='UNBOUND').length,uncataloguedApps:productReport.uncataloguedApps.length,unresolvedEngineConsumers:inventory.engines.reduce((n,e)=>n+e.unresolvedConsumers.length,0),overBudget:plans.filter(p=>p.budget==='REVIEW_REQUIRED').length,orientationOverBudget:plans.filter(p=>p.orientation.status==='REVIEW_REQUIRED').length,orientationEstimatedOverBudget:plans.filter(p=>p.orientation.estimatedStatus==='REVIEW_REQUIRED').length,projectionUnavailable:plans.reduce((n,p)=>n+p.orientation.projectionUnavailable,0)},
    rootPolicyParity:productReport.rootPolicyParity,plans,
    note:'Structural checks only. Orientation bytes model source delivery; envelope estimate includes compact JSON and full reads, not actual agent tokens. Registry schema, semantic walks, actual host behavior, authority and runtime proof are separate.'}
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length>3) throw Error('Usage: node tooling/scripts/context-assurance.mjs [ref]')
    process.stdout.write(JSON.stringify(assess(process.cwd(),process.argv[2]),null,2)+'\n')
  } catch(error) {console.error(error.message);process.exitCode=1}
}
