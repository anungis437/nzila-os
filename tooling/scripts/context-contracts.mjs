#!/usr/bin/env node
// Product/object discovery and policy parity; never an authorization or readiness check.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const CATALOG = 'governance/portfolio/product-catalog.json'
const PORTFOLIO = 'governance/portfolio/README.md'
const REGISTRY = 'packages/platform-contracts/src/registry.ts'
const regular = entry => ['100644', '100755'].includes(entry?.mode)
const validId = value => typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value)
const unique = values => [...new Set(values)]

export function rootParity(entries) {
  const a = entries.get('AGENTS.md'), b = entries.get('CLAUDE.md')
  if (!regular(a) || !regular(b)) return 'MISSING_OR_NONREGULAR'
  return a.sha === b.sha && a.mode === b.mode ? 'MATCH' : 'DIVERGED'
}

export function deriveContracts(inventory, entries) {
  for (const path of [CATALOG, PORTFOLIO, REGISTRY]) {
    if (!regular(entries.get(path))) throw new Error('Missing canonical source: ' + path)
  }
  const byPath = new Map(inventory.graph.nodes.map(node => [node.path, node.name]))
  const productIds = new Set()
  const contracts = inventory.portfolio.map(product => {
    const id = product.id
    if (!validId(id) || productIds.has(id)) throw new Error('Invalid or duplicate product ID')
    productIds.add(id)
    const path = 'apps/' + id + '/package.json'
    const packageName = byPath.get(path)
    if (Boolean(packageName) !== product.directAppMatch) throw new Error('Inconsistent workspace binding: ' + id)
    const explicit = product.routing === 'EXPLICIT' ? product.sources : []
    const local = ['AGENTS.md', 'CONTEXT.md', 'README.md', 'package.json'].map(file => 'apps/' + id + '/' + file).filter(p => regular(entries.get(p)))
    const sources = unique([...explicit, PORTFOLIO, CATALOG, REGISTRY, ...local])
    for (const source of sources) if (!regular(entries.get(source))) throw new Error('Missing product source: ' + source)
    return { id, purpose: 'Resolve product context and local policy; reconcile canonical registry and current evidence', sources,
      workspace: packageName ? { path, packageName } : null,
      engineReferences: inventory.engines.filter(e => e.consumers.includes(id)).map(e => e.id).sort(),
      declaredImpact: packageName ? inventory.reverseImpact.find(r => r.workspace === packageName)?.affected ?? null : null,
      binding: packageName ? 'MANIFEST_OBSERVED' : 'UNBOUND', routeOrigin: product.routing,
      registryReconciliation: 'REVIEW_REQUIRED', qualification: 'NOT_PROVEN' }
  })
  return { contracts, uncataloguedApps: inventory.uncataloguedApps, rootPolicyParity: rootParity(entries), authority: 'discovery-only', qualification: 'NOT_PROVEN' }
}

export async function inspectProducts(cwd, selector, ref = 'HEAD', host = 'generic') {
  if ((selector !== '--all' && !validId(selector)) || typeof ref !== 'string' || ref.startsWith('-')) throw new Error('Invalid product or ref')
  if (!['generic', 'claude'].includes(host)) throw new Error('Unsupported host')
  const { run, parseTree } = await import('./context-inventory.mjs')
  const { makePlan } = await import('./context-plan.mjs')
  const inventory = run(cwd, ref)
  const commit = inventory.commit
  const git = args => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024 })
  const entries = parseTree(git(['ls-tree', '-r', '-z', '--full-tree', commit]))
  const report = deriveContracts(inventory, entries)
  if (selector === '--all') return { schemaVersion: 1, commit, ...report }
  const contract = report.contracts.find(c => c.id === selector)
  if (!contract) throw new Error('Unknown catalog product: ' + selector)
  const plan = makePlan({ route: contract, entries, host, sizeOf: path => Number(git(['cat-file', '-s', commit + ':' + path]).trim()) })
  return { schemaVersion: 1, commit, rootPolicyParity: report.rootPolicyParity, contract, plan, authority: 'discovery-only', qualification: 'NOT_PROVEN' }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length < 3 || process.argv.length > 5) throw new Error('Usage: node tooling/scripts/context-contracts.mjs <product-id|--all> [ref] [generic|claude]')
    const report = await inspectProducts(process.cwd(), ...process.argv.slice(2))
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    if (report.rootPolicyParity !== 'MATCH') process.exitCode = 2
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
