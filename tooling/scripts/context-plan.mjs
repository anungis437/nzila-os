#!/usr/bin/env node
// Metadata-only discovery. Not a permission evaluator or instruction loader.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseTree, validateRoutes, safePath } from './context-inventory.mjs'

const ROUTES = 'docs/context-architecture/routes.json'
const PROCESSES = 'docs/context-architecture/processes.json'
const ROOT = 'AGENTS.md'
const ROUTER = 'docs/context-architecture/AGENTS.md'
const regular = entry => ['100644', '100755'].includes(entry?.mode)
const validId = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const unique = values => [...new Set(values)]

export function validateProcesses(doc, routes) {
  const errors = []
  if (doc?.schemaVersion !== 1 || doc?.authority !== 'discovery-only' || !Array.isArray(doc.processes) || !doc.processes.length) return ['Invalid process catalog']
  const byId = new Map(routes.routes.map(route => [route.id, route]))
  const seen = new Set()
  for (const p of doc.processes) {
    if (!validId(p?.id) || seen.has(p.id)) errors.push('Invalid or duplicate process ID')
    else seen.add(p.id)
    if (!byId.get(p?.route)?.sources.includes(p?.source)) errors.push('Process source is not in its route')
    if (!nonempty(p?.boundary)) errors.push('Missing process boundary')
    if (!Array.isArray(p?.stages) || !p.stages.length || p.stages.length > 99) { errors.push('Invalid stage count'); continue }
    for (const [i, stage] of p.stages.entries()) {
      const prefix = String(i + 1).padStart(2, '0') + '-'
      if (!validId(stage?.id) || !stage.id.startsWith(prefix) || !['input','output','check'].every(k => nonempty(stage[k]))) errors.push('Invalid ordered stage: ' + (i + 1))
    }
  }
  return errors
}

// Include every tracked ancestor AGENTS.md before its first applicable source.
// A non-regular policy is a blocker, not a reason to silently skip it.
export function scopedSources(sources, entries, host = 'generic') {
  if (!['generic','claude'].includes(host)) throw new Error('Unsupported host')
  const result = [ROOT]
  if (host === 'claude') result.push('CLAUDE.md')
  for (const source of [ROUTER, ...sources]) {
    if (!safePath(source) || !regular(entries.get(source))) throw new Error('Invalid source')
    const parts = source.split('/')
    for (let i=1;i<parts.length;i++) {
      const dir = parts.slice(0,i).join('/')
      for (const name of host === 'claude' ? ['AGENTS.md','CLAUDE.md'] : ['AGENTS.md']) {
        const candidate = dir + '/' + name
        if (entries.has(candidate)) result.push(candidate)
      }
    }
    result.push(source)
  }
  const ordered = unique(result)
  for (const path of ordered) if (!regular(entries.get(path))) throw new Error('Missing or non-regular policy: ' + path)
  return ordered
}

export function makePlan({route, entries, sizeOf, host='generic', maxBytes=65536, maxFiles=12}) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || !Number.isSafeInteger(maxFiles) || maxFiles < 1) throw new Error('Invalid context budget')
  const sources = scopedSources(route.sources, entries, host).map(path => {
    const bytes = sizeOf(path)
    if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('Invalid blob size')
    return {path, bytes, blob: entries.get(path).sha}
  })
  const totalBytes = sources.reduce((sum, s) => sum + s.bytes, 0)
  return {route: route.id, host, authority:'discovery-only', sources, totalBytes, fileCount:sources.length,
    budget:{maxBytes,maxFiles,status:totalBytes>maxBytes || sources.length>maxFiles?'REVIEW_REQUIRED':'WITHIN_BUDGET'},
    note:'Do not skip mandatory policy or evidence to meet a budget. Additional context may be necessary.', qualification:'NOT_PROVEN'}
}

export function runPlan(cwd, routeId, ref='HEAD', host='generic') {
  if (!validId(routeId) || typeof ref !== 'string' || ref.startsWith('-')) throw new Error('Invalid route or ref')
  const git = args => execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:128*1024*1024})
  const commit = git(['rev-parse','--verify',ref+'^{commit}']).trim()
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw new Error('Invalid commit')
  const entries = parseTree(git(['ls-tree','-r','-z','--full-tree',commit]))
  const json = path => {
    if (!regular(entries.get(path))) throw new Error('Missing regular catalog: '+path)
    return JSON.parse(git(['show',commit+':'+path]))
  }
  const routes = json(ROUTES), processes = json(PROCESSES)
  const errors = [...validateRoutes(routes,entries)]
  if (!errors.length) errors.push(...validateProcesses(processes,routes))
  if (errors.length) throw new Error(errors.join('\n'))
  const route = routes.routes.find(r=>r.id===routeId)
  if (!route) throw new Error('No explicit route; use portfolio discovery inventory and review binding')
  const plan = makePlan({route, entries, host, sizeOf:path=>Number(git(['cat-file','-s',commit+':'+path]).trim())})
  return {schemaVersion:1,commit,...plan,processes:processes.processes.filter(p=>p.route===routeId).map(p=>p.id)}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length<3 || process.argv.length>5) throw new Error('Usage: node tooling/scripts/context-plan.mjs <route-id> [ref] [generic|claude]')
    process.stdout.write(JSON.stringify(runPlan(process.cwd(),process.argv[2],process.argv[3],process.argv[4]),null,2)+'\n')
  } catch (error) { console.error(error.message); process.exitCode=1 }
}
