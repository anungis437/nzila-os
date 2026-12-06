#!/usr/bin/env node
// Compare independently regenerated, commit-pinned context plans. Never grants authority.
import { pathToFileURL } from 'node:url'
import { execFileSync } from 'node:child_process'

const oid = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
const id = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
const safePath = value => typeof value === 'string' && !/[\\\x00-\x1f\x7f:]/.test(value) && value.split('/').every(p=>p && !['.','..','.git'].includes(p.toLowerCase()))
const regular = mode => ['100644','100755'].includes(mode)
const catalogs = ['docs/context-architecture/routes.json','docs/context-architecture/processes.json']
const git = (cwd,args) => execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:128*1024*1024})

export function commitId(cwd, ref) {
  if (typeof ref !== 'string' || !ref || ref.startsWith('-')) throw new Error('Invalid ref')
  const sha=git(cwd,['rev-parse','--verify',ref+'^{commit}']).trim()
  if (!oid(sha)) throw new Error('Invalid commit')
  return sha
}

// Read metadata from a literal tracked path, not a mutable checkout or symlink.
export function trackedBlob(cwd, commit, path) {
  if (!oid(commit) || !safePath(path)) throw new Error('Invalid commit or path')
  const raw=git(cwd,['--literal-pathspecs','ls-tree','-z',commit,'--',path])
  const rows=raw.split('\0').filter(Boolean)
  if (rows.length!==1) throw new Error('Missing tracked source: '+path)
  const tab=rows[0].indexOf('\t')
  const [mode,type,blob]=rows[0].slice(0,tab).split(' ')
  if (rows[0].slice(tab+1)!==path || type!=='blob' || !regular(mode) || !oid(blob)) throw new Error('Nonregular tracked source: '+path)
  return {path,mode,blob}
}

export function snapshot(cwd, plan, register) {
  if (!oid(plan?.commit) || !id(plan.route) || !['generic','claude'].includes(plan.host) || plan.authority!=='discovery-only' || !Array.isArray(plan.sources) || !plan.sources.length) throw new Error('Invalid context plan')
  const paths=plan.sources.map(s=>s.path)
  if (new Set(paths).size!==paths.length) throw new Error('Duplicate plan source')
  const sources=plan.sources.map(s=>{
    const tracked=trackedBlob(cwd,plan.commit,s.path)
    if (tracked.blob!==s.blob) throw new Error('Plan blob mismatch: '+s.path)
    return tracked
  })
  const controls=catalogs.map(path=>trackedBlob(cwd,plan.commit,path))
  return {commit:plan.commit,route:plan.route,host:plan.host,sources,controls,register:register?trackedBlob(cwd,plan.commit,register):null}
}

export function compareSnapshots(before, after) {
  if (before.route!==after.route || before.host!==after.host || before.register?.path!==after.register?.path || (before.kind??'route')!==(after.kind??'route')) throw new Error('Incompatible snapshots')
  const changes=[]
  const compare=(kind,a,b)=>{
    const old=new Map(a.map(x=>[x.path,x])), next=new Map(b.map(x=>[x.path,x]))
    for (const [path,entry] of old) {
      const current=next.get(path)
      if (!current) changes.push({kind,path,change:'REMOVED'})
      else if (entry.blob!==current.blob || entry.mode!==current.mode) changes.push({kind,path,change:'MODIFIED'})
    }
    for (const path of next.keys()) if (!old.has(path)) changes.push({kind,path,change:'ADDED'})
    if (a.map(x=>x.path).join('\0')!==b.map(x=>x.path).join('\0') && a.length===b.length && a.every(x=>next.has(x.path))) changes.push({kind,change:'REORDERED'})
  }
  compare('source',before.sources,after.sources)
  compare('catalog',before.controls,after.controls)
  compare('register',before.register?[before.register]:[],after.register?[after.register]:[])
  if (JSON.stringify(before.product??null)!==JSON.stringify(after.product??null)) changes.push({kind:'product',change:'MODIFIED'})
  return {from:before.commit,to:after.commit,route:before.route,host:before.host,kind:before.kind??'route',changes,
    status:changes.length?'CONTEXT_DRIFT_REVIEW_REQUIRED':before.commit!==after.commit?'CANDIDATE_CHANGED_REVALIDATE':'SAME_CANDIDATE',
    authority:'discovery-only',qualification:'NOT_PROVEN',note:'No status or authorization is inherited. Reconcile current branch, dirty worktree, evidence, and applicable permissions before acting.'}
}

export async function inspect(cwd,route,from,to,host='generic',register) {
  const product = typeof route==='string' && route.startsWith('product:')
  const selector = product ? route.slice(8) : route
  if (!id(selector) || !['generic','claude'].includes(host) || (register!==undefined&&!safePath(register))) throw new Error('Invalid route, host or register')
  const {runPlan}=await import('./context-plan.mjs')
  const baseline=commitId(cwd,from), candidate=commitId(cwd,to)
  if (!product) return compareSnapshots(snapshot(cwd,runPlan(cwd,selector,baseline,host),register),snapshot(cwd,runPlan(cwd,selector,candidate,host),register))
  const {inspectProducts}=await import('./context-contracts.mjs')
  const at=async commit=>{
    const result=await inspectProducts(cwd,selector,commit,host)
    if (result.rootPolicyParity!=='MATCH' || result.contract.binding!=='MANIFEST_OBSERVED') throw new Error('Unresolved product binding or root policy parity')
    const value=snapshot(cwd,{...result.plan,commit},register)
    value.controls.push(trackedBlob(cwd,commit,'pnpm-workspace.yaml'))
    return {...value,kind:'product',product:result.contract}
  }
  return compareSnapshots(await at(baseline),await at(candidate))
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length<5 || process.argv.length>7) throw new Error('Usage: node tooling/scripts/context-drift.mjs <route|product:id> <from> <to> [generic|claude] [register-path]')
    const report=await inspect(process.cwd(),...process.argv.slice(2))
    process.stdout.write(JSON.stringify(report,null,2)+'\n')
    if (report.status!=='SAME_CANDIDATE') process.exitCode=2
  } catch(error) {console.error(error.message);process.exitCode=1}
}
