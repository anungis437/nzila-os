#!/usr/bin/env node
// Read-only context inventory; no checkout, network, package execution or secret reads.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const git = (args, cwd) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
const cmp = (a, b) => a < b ? -1 : a > b ? 1 : 0
const routeFile = 'docs/context-architecture/routes.json'
const catalogFile = 'governance/portfolio/product-catalog.json'

export function parseTree(raw) {
  const entries = new Map()
  for (const row of raw.split('\0').filter(Boolean)) {
    const tab = row.indexOf('\t')
    const [mode, type, sha] = row.slice(0, tab).split(' ')
    const path = row.slice(tab + 1)
    if (tab < 0 || !path || entries.has(path)) throw new Error('Invalid tree record')
    entries.set(path, { mode, type, sha })
  }
  return entries
}

export function safePath(path) {
  return typeof path === 'string' && path.length > 0 && !/[\\\\\x00-\x1f\x7f:]/.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..' && part !== '.git')
}

export function validateRoutes(doc, entries) {
  const errors = []
  if (doc?.schemaVersion !== 1 || doc?.authority !== 'discovery-only' || !Array.isArray(doc.routes) || !doc.routes.length) return ['Invalid route catalog']
  const ids = new Set()
  for (const route of doc.routes) {
    if (!route || typeof route.id !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(route.id) || ids.has(route.id)) errors.push('Invalid or duplicate route ID')
    else ids.add(route.id)
    if (typeof route?.purpose !== 'string' || !route.purpose.trim()) errors.push('Missing purpose')
    if (!Array.isArray(route?.sources) || !route.sources.length) { errors.push('Missing sources'); continue }
    const seen = new Set()
    for (const source of route.sources) {
      if (!safePath(source) || seen.has(source) || !['100644', '100755'].includes(entries.get(source)?.mode)) errors.push('Invalid, duplicate, missing or non-regular source: ' + JSON.stringify(source))
      seen.add(source)
    }
  }
  return errors
}

export function classify(path, entry) {
  if (entry.mode === '120000' || entry.mode === '160000') return 'external-reference'
  if (/(^|\/)(archive|superseded)(\/|$)/i.test(path)) return 'historical-candidate'
  if (/^(reports|artifacts|evidence)\//.test(path)) return 'evidence-or-output'
  if (/(^|\/)(AGENTS|CLAUDE|CONTEXT|SKILL)\.md$/.test(path)) return 'instruction-contract'
  if (/(^|\/)(README|INDEX)\.md$/.test(path)) return 'catalog-candidate'
  if (/^(apps|packages)\//.test(path)) return 'application-or-package'
  if (/^(scripts|tooling|\.github\/workflows)\//.test(path)) return 'automation-or-check'
  if (/^(governance|docs|ops)\//.test(path)) return 'knowledge-or-governance'
  return 'unclassified'
}

export function buildGraph(manifests) {
  const byName = new Map()
  for (const manifest of manifests) {
    if (typeof manifest.name !== 'string' || !manifest.name || byName.has(manifest.name)) throw new Error('Invalid or duplicate workspace name: ' + manifest.path)
    byName.set(manifest.name, manifest)
  }
  const edges = []
  const unresolved = []
  for (const manifest of manifests) {
    for (const kind of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, version] of Object.entries(manifest[kind] ?? {})) {
        if (byName.has(name)) edges.push({ from: manifest.name, to: name, kind })
        else if (typeof version === 'string' && version.startsWith('workspace:')) unresolved.push({ from: manifest.name, to: name, kind })
      }
    }
  }
  return { nodes: [...byName.values()].map(({name,path}) => ({name,path})).sort((a,b)=>cmp(a.name,b.name)), edges, unresolved }
}

export function run(cwd, ref = 'HEAD') {
  if (typeof ref !== 'string' || ref.startsWith('-')) throw new Error('Invalid ref')
  const sha = git(['rev-parse', '--verify', ref + '^{commit}'], cwd).trim()
  if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error('Invalid commit')
  const entries = parseTree(git(['ls-tree', '-r', '-z', '--full-tree', sha], cwd))
  const readJson = path => {
    if (!safePath(path) || !['100644','100755'].includes(entries.get(path)?.mode)) throw new Error('Missing regular JSON source: ' + path)
    return JSON.parse(git(['show', sha + ':' + path], cwd))
  }
  const routes = readJson(routeFile)
  const errors = validateRoutes(routes, entries)
  if (errors.length) throw new Error(errors.join('\n'))
  const products = readJson(catalogFile).products
  if (!Array.isArray(products) || new Set(products.map(p=>p.id)).size !== products.length || products.some(p=>typeof p.id !== 'string' || !p.id)) throw new Error('Invalid portfolio products')
  const paths = [...entries.keys()].sort(cmp)
  const classification = paths.map(path => ({ path, category: classify(path, entries.get(path)) }))
  const counts = {}
  for (const item of classification) counts[item.category] = (counts[item.category] ?? 0) + 1
  const manifests = paths.filter(path => /^(apps|packages)\/[^/]+\/package\.json$/.test(path) && ['100644','100755'].includes(entries.get(path).mode)).map(path => ({...readJson(path), path}))
  const graph = buildGraph(manifests)
  const appIds = manifests.filter(m=>m.path.startsWith('apps/')).map(m=>m.path.split('/')[1])
  return { schemaVersion: 1, commit: sha, authority: 'discovery-only', scope: 'tracked paths and direct apps/packages manifests; declared dependencies only',
    counts, classification, graph,
    portfolio: products.map(p=>({ id:p.id, directAppMatch:appIds.includes(p.id), route:routes.routes.some(r=>r.id===p.id)?p.id:null })),
    uncataloguedApps: appIds.filter(id=>!products.some(p=>p.id===id)),
    qualification: 'NOT_PROVEN' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length > 3) throw new Error('Usage: node tooling/scripts/context-inventory.mjs [ref]')
    process.stdout.write(JSON.stringify(run(process.cwd(), process.argv[2]), null, 2) + '\n')
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
