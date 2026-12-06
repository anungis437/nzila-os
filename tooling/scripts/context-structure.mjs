#!/usr/bin/env node
// Candidate-pinned discovery; no runtime connection, installs, or publication.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseTree, classify, workspacePatterns, selectWorkspaces, safePath } from './context-inventory.mjs'
import { compareDependencies, surfaceMap, registryCrosswalk, engineCandidates, lockExplanations, reverseImpacts, declaredRelations } from './context-structure-core.mjs'

export function inspectStructure(cwd,ref='HEAD') {
  if(typeof ref!=='string'||ref.startsWith('-'))throw Error('Invalid ref')
  const git=args=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:128*1024*1024})
  const commit=git(['rev-parse','--verify',ref+'^{commit}']).trim()
  if(!/^[a-f0-9]{40,64}$/.test(commit))throw Error('Invalid commit')
  const entries=parseTree(git(['ls-tree','-r','-z','--full-tree',commit])),paths=[...entries.keys()].sort()
  const read=path=>{if(!safePath(path)||!['100644','100755'].includes(entries.get(path)?.mode))throw Error('Missing regular source: '+path);return git(['show',commit+':'+path])}
  const json=path=>JSON.parse(read(path))
  const selected=selectWorkspaces(paths,workspacePatterns(read('pnpm-workspace.yaml')))
  const manifests=selected.map(path=>({...json(path),path,blob:entries.get(path).sha}))
  const root={...json('package.json'),path:'package.json',blob:entries.get('package.json').sha}
  const catalog=json('governance/portfolio/product-catalog.json'),layers=json('platform/registry/layers.json'),platform=json('platform/registry/platform-registry.json'),apps=json('platform/registry/apps.json'),index=json('platform/products/_index.json')
  const lock=read('pnpm-lock.yaml'),graph=compareDependencies(manifests,root,lock,layers),surfaces=surfaceMap(paths,manifests)
  const deployments=paths.filter(p=>/^infrastructure\/gitops\/environments\/[^/]+\.yml$/.test(p)).map(path=>({path,blob:entries.get(path).sha,text:read(path)}))
  const relationships=declaredRelations({platform,apps,migrations:json('migrations/migration-manifest.json'),deployments,paths,manifests,edges:graph.edges})
  const classification={},unclassified=[]
  for(const path of paths){const c=classify(path,entries.get(path));classification[c]=(classification[c]??0)+1;if(c==='unclassified')unclassified.push(path)}
  return {schemaVersion:1,commit,authority:'discovery-only',qualification:'NOT_PROVEN',classification,unclassified,graph,lockExplanations:lockExplanations(graph,manifests,root,lock),reverseImpact:reverseImpacts(manifests,graph.edges),surfaces,relationships,registries:registryCrosswalk(catalog,platform,apps,index,paths,manifests),engines:engineCandidates(catalog,manifests,graph.edges),note:'Static discovery and candidate review only. Existing architecture, dependency, migration, deployment and registry gates remain controlling.'}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{if(process.argv.length>3)throw Error('Usage: node tooling/scripts/context-structure.mjs [ref]');process.stdout.write(JSON.stringify(inspectStructure(process.cwd(),process.argv[2]))+'\n')}
  catch(error){console.error(error.message);process.exitCode=1}
}
