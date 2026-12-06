// Pure static discovery. No execution of source, policy decisions or runtime claims.
const sorted = values => [...values].sort((a,b)=>a<b?-1:a>b?1:0)
const kinds = ['dependencies','devDependencies','peerDependencies','optionalDependencies']
const rootGroups = {
  'repository-config': ['.coveragerc','.dockerignore','.editorconfig','.gitattributes','.gitignore','.linkcheckignore','.markdownlint.json','.markdownlintignore','.npmrc','.prettierignore','.prettierrc.yaml','.python-version','.vale.ini','cliff.toml','lefthook.yml','lighthouserc.js','turbo.json','vitest.config.ts'],
  'workspace-config': ['package.json','pnpm-lock.yaml','pnpm-workspace.yaml','skills-lock.json'],
  'configuration-template': ['.env.example','.env.capital.example','.env.commercial.example'],
  'security-governance': ['.gitleaks.toml','.gitleaksignore','.trivyignore','SECURITY.md','CODEOWNERS'],
  'architecture-or-operations': ['ARCHITECTURE.md','AWS_ZONGA_SETUP.md','CONTRIBUTING.md','catalog-info.yaml'],
  'business-knowledge': ['Nzila Ventures Business Plan 1-Aug-2026.pdf','README.business.md'],
  'evidence-or-output': ['PHASE_2_AUDIT_STRATEGY.md','PHASE_2_FINDINGS_LEDGER.md','nzila-truth-manifest.json','prov15b.out','CHANGELOG.md'],
  'deployment-config': ['Dockerfile','docker-compose.yml','docker-compose.automation.yml','docker-compose.cora-farmer360-acceptance.yml','docker-compose.platform-authz-acceptance.yml','dev.sh','dev.ps1']
}
const rootClass = new Map(Object.entries(rootGroups).flatMap(([c,paths])=>paths.map(p=>[p,c])))
export function classifyAdditional(path) {
  if (rootClass.has(path)) return rootClass.get(path)
  const root=path.split('/')[0]
  const groups={services:'service-code',infrastructure:'deployment-config',migrations:'database-migration',platform:'platform-registry-or-service',security:'security-governance',tests:'verification',fixtures:'verification-fixture',templates:'template', 'tech-repo-scaffold':'scaffold',content:'knowledge-content',patches:'dependency-patch',plan:'planning', 'proof-artifacts':'evidence-or-output','.agents':'agent-resources','.augment':'agent-resources','.github':'repository-automation','.changeset':'release-config','.devcontainer':'development-environment','.vscode':'development-environment','.kilo':'agent-host-config','.vale':'repository-config','.zap':'security-governance'}
  return Object.hasOwn(groups,root)?groups[root]:'unclassified'
}

// Audited pnpm v9 importer subset; fail on unsupported syntax, don't silently omit edges.
export function parseImporters(text) {
  if(typeof text!=='string'||!/^lockfileVersion: ['"]?9\.0['"]?\r?$/m.test(text)) throw Error('Unsupported lockfile version')
  const normalized=text.replaceAll('\r\n','\n'),start=normalized.indexOf('\nimporters:\n'),end=normalized.indexOf('\npackages:',start+1)
  if(start<0||end<0||normalized.indexOf('\nimporters:\n',start+1)>=0)throw Error('Missing or ambiguous importer section')
  const entries=new Map();let dir,kind,dep,row
  const scalar=s=>{
    const x=s.trim();if(x.startsWith("'")){if(!x.endsWith("'"))throw Error('Invalid quoted scalar');return x.slice(1,-1).replaceAll("''", "'")}
    if(x.startsWith('"'))return JSON.parse(x)
    if(!x||/^[&*!>|{[]/.test(x))throw Error('Unsupported scalar')
    return x
  }
  const finish=()=>{if(row&&(typeof row.specifier!=='string'||typeof row.version!=='string'))throw Error('Incomplete dependency record')}
  for(const line of normalized.slice(start+12,end).split('\n')){
    if(!line.trim())continue
    let m
    if((m=/^  (\S.*?):(?: \{\})?$/.exec(line))){finish();dir=scalar(m[1]);if(entries.has(dir))throw Error('Duplicate importer');entries.set(dir,new Map());kind=dep=row=null;continue}
    if((m=/^    (dependencies|devDependencies|optionalDependencies|peerDependencies):$/.exec(line))){finish();if(!dir||entries.get(dir).has(m[1]))throw Error('Invalid dependency group');kind=m[1];entries.get(dir).set(kind,new Map());dep=row=null;continue}
    if((m=/^      (\S.*?):$/.exec(line))){finish();if(!kind)throw Error('Dependency outside group');dep=scalar(m[1]);const group=entries.get(dir).get(kind);if(group.has(dep))throw Error('Duplicate lock dependency');row={};group.set(dep,row);continue}
    if((m=/^        (specifier|version): (.+)$/.exec(line))){if(!row||Object.hasOwn(row,m[1]))throw Error('Invalid dependency field');row[m[1]]=scalar(m[2]);continue}
    throw Error('Unsupported importer syntax')
  }
  finish();if(!entries.size)throw Error('Empty importer section');return entries
}

const dirname=path=>path==='package.json'?'.':path.slice(0,-'/package.json'.length)
const resolveLink=(from,target)=>{if(!target||target.startsWith('/')||/[\\:\x00-\x1f]/.test(target))return null;const p=from==='.'?[]:from.split('/');for(const part of target.split('/')){if(!part||part==='.')continue;if(part==='..'){if(!p.length)return null;p.pop()}else p.push(part)}return p.join('/')||'.'}
export function layerResolver(doc){
  if(!doc?.layers||typeof doc.layers!=='object'||Array.isArray(doc.layers))throw Error('Missing layer map')
  const compile=patterns=>{if(!Array.isArray(patterns)||patterns.some(p=>typeof p!=='string'||!/^([a-z0-9-]+\/)+(?:[a-z0-9-]+)?\*$/.test(p)))throw Error('Unsupported layer pattern');return patterns.map(p=>p.slice(0,-1))}
  const groups=Object.entries(doc.layers).map(([id,v])=>({id,paths:compile(v.paths),excludes:compile(v.excludes??[])}))
  return dir=>{const hits=groups.filter(g=>g.paths.some(p=>dir.startsWith(p))&&!g.excludes.some(p=>dir.startsWith(p)));if(hits.length>1)throw Error('Ambiguous architecture layer: '+dir);return hits[0]?.id??null}
}
const edgeKey=e=>JSON.stringify([e.from,e.to,e.kind,e.dependency])
export function compareDependencies(manifests,rootManifest,lockText,layers) {
  const byName=new Map(),byDir=new Map()
  for(const m of manifests){if(typeof m.name!=='string'||!m.name||byName.has(m.name)||byDir.has(dirname(m.path)))throw Error('Duplicate or invalid manifest identity');byName.set(m.name,m);byDir.set(dirname(m.path),m)}
  if(rootManifest)byDir.set('.',rootManifest)
  const imports=parseImporters(lockText),edges=[],unresolved=[],rootEdges=[],lockLinks=[],lockOnly=[],manifestOnly=[],specifierDrift=[],unresolvedLinks=[]
  const expected=new Map(),actual=new Map()
  for(const [dir,m] of byDir)for(const kind of kinds){const deps=m[kind]??{};if(!deps||typeof deps!=='object'||Array.isArray(deps))throw Error('Invalid manifest dependency group');for(const [dep,specifier] of Object.entries(deps)){
    if(typeof specifier!=='string')throw Error('Invalid manifest dependency specifier')
    const key=JSON.stringify([dir,kind,dep]);expected.set(key,specifier)
    const target=byName.get(dep);if(target){const e={from:dir,to:dirname(target.path),kind,dependency:dep,specifier};(dir==='.'?rootEdges:edges).push(e)}else if(specifier.startsWith('workspace:'))unresolved.push({from:dir,kind,dependency:dep})
  }}
  for(const [dir,groups] of imports)for(const [kind,deps] of groups)for(const [dep,row] of deps){
    const key=JSON.stringify([dir,kind,dep]);actual.set(key,row.specifier)
    if(row.version.startsWith('link:')){const to=resolveLink(dir,row.version.slice(5));const item={from:dir,to,kind,dependency:dep,specifier:row.specifier};lockLinks.push(item);if(!to||!byDir.has(to)||!byDir.has(dir))unresolvedLinks.push(item)}
  }
  for(const [key,specifier] of expected){if(!actual.has(key))manifestOnly.push(JSON.parse(key));else if(actual.get(key)!==specifier)specifierDrift.push({key:JSON.parse(key),manifest:specifier,lock:actual.get(key)})}
  for(const key of actual.keys())if(!expected.has(key))lockOnly.push(JSON.parse(key))
  const manifestInternal=[...edges,...rootEdges],manifestKeys=new Set(manifestInternal.map(edgeKey)),lockKeys=new Set(lockLinks.map(edgeKey))
  const layer=layerResolver(layers),rules=new Map(layers.dependency_rules.map(r=>[r.from,r]));const blocked=[],outsideAllowlist=[],unmapped=[],overrideEdges=[]
  for(const e of edges){if(e.kind==='devDependencies')continue;const from=layer(e.from),to=layer(e.to);if(!from||!to||!rules.has(from)){unmapped.push(e);continue}const rule=rules.get(from);if(rule.must_not_depend_on.includes(to)){const override=layers.overrides?.allowed_cross_layer?.some(o=>o.from===from&&o.to===to&&o.packages.includes(e.from.split('/').at(-1)));(override?overrideEdges:blocked).push(e)}else if(from!==to&&!rule.may_depend_on.includes(to))outsideAllowlist.push(e)}
  return {nodes:manifests.map(m=>({name:m.name,path:m.path,blob:m.blob??null})),edges,rootEdges,unresolved,lock:{importers:imports.size,links:lockLinks,missingImporters:sorted([...byDir.keys()].filter(x=>!imports.has(x))),extraImporters:sorted([...imports.keys()].filter(x=>!byDir.has(x))),unresolvedLinks,manifestOnly,lockOnly,specifierDrift,manifestInternalOnly:manifestInternal.filter(e=>!lockKeys.has(edgeKey(e))),lockInternalOnly:lockLinks.filter(e=>!manifestKeys.has(edgeKey(e)))},architecture:{blocked,outsideAllowlist,unmapped,overrideEdges,unmappedWorkspaces:sorted([...byDir.keys()].filter(x=>x!=='.'&&!layer(x)))},isolatedCandidates:sorted([...byDir.keys()].filter(dir=>dir!=='.'&&!manifestInternal.some(e=>e.to===dir))),cycles:cycles([...byDir.keys()].filter(x=>x!=='.'),edges),runtimeCycles:cycles([...byDir.keys()].filter(x=>x!=='.'),edges.filter(e=>e.kind!=='devDependencies'))}
}
export function cycles(nodes,edges){
  const adj=new Map(nodes.map(n=>[n,[]]));for(const e of edges)if(adj.has(e.from)&&adj.has(e.to))adj.get(e.from).push(e.to)
  let index=0;const indices=new Map(),low=new Map(),stack=[],active=new Set(),groups=[]
  function visit(v){indices.set(v,index);low.set(v,index++);stack.push(v);active.add(v);for(const w of adj.get(v)){if(!indices.has(w)){visit(w);low.set(v,Math.min(low.get(v),low.get(w)))}else if(active.has(w))low.set(v,Math.min(low.get(v),indices.get(w)))}if(low.get(v)===indices.get(v)){const group=[];let w;do{w=stack.pop();active.delete(w);group.push(w)}while(w!==v);if(group.length>1||adj.get(v).includes(v))groups.push(sorted(group))}}
  for(const n of nodes)if(!indices.has(n))visit(n);return groups.sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0)
}
export function surfaceMap(paths,manifests){
  const dirs=manifests.map(m=>dirname(m.path)).sort((a,b)=>b.length-a.length||a.localeCompare(b)),families={sql:p=>/\.sql$/i.test(p),api:p=>/^apps\/.*\/api\/.*\/route\.[cm]?[jt]sx?$/.test(p)||/(^|\/)(openapi|swagger)[^/]*\.(json|ya?ml)$/i.test(p),event:p=>/^(apps|packages|services)\/(?:.*\/)?(events?|outbox|webhooks?)(?:\/|[.-])/i.test(p),integration:p=>/^(apps|packages|services)\/(?:.*\/)?(integrations?(?:-[^/]+)?|connectors?|adapters?)(?:\/|[.-])/i.test(p),deployment:p=>/(^|\/)(Dockerfile[^/]*|(?:docker-)?compose[^/]*\.ya?ml|[^/]*\.(bicep|bicepparam|tf))$/i.test(p)||/^infrastructure\/gitops\//.test(p)||/^\.github\/workflows\/.*(deploy|release|promot|staging|prod|pilot)/i.test(p),packageMetadata:p=>/^packages\/[^/]+\/package\.meta\.json$/.test(p)}
  const totals={},byWorkspace={},outsideWorkspace={},surfaces=[]
  for(const path of paths){const tags=Object.entries(families).filter(([,match])=>match(path)).map(([k])=>k);if(!tags.length)continue;const owner=dirs.find(d=>path.startsWith(d+'/'))??null;surfaces.push({path,workspace:owner,tags});for(const tag of tags){totals[tag]=(totals[tag]??0)+1;const target=owner?(byWorkspace[owner]??={}):outsideWorkspace;target[tag]=(target[tag]??0)+1}}
  return {totals,byWorkspace,outsideWorkspace,surfaces,note:'Path-derived candidates only; not executed migrations, live routes, provider bindings, or deployment evidence. Tags may overlap.'}
}
export function registryCrosswalk(catalog,platform,apps,index,paths,manifests){
  const pathSet=new Set(paths),catalogIds=catalog.products.map(p=>p.id),manifestDirs=new Set(manifests.map(m=>dirname(m.path))),knownPath=p=>typeof p==='string'&&(pathSet.has(p)||paths.some(x=>x.startsWith(p+'/')))
  const views=[['platform-registry',platform.apps.map(a=>({id:a.name,path:a.path}))],['apps-registry',apps.apps.map(a=>({id:a.name,path:a.path}))],['generated-product-index',index.products.map(a=>({id:a.slug,path:'apps/'+a.slug}))]]
  return views.map(([view,rows])=>({view,count:rows.length,missingCatalogIds:sorted(catalogIds.filter(id=>!rows.some(r=>r.id===id))),extraIds:sorted(rows.filter(r=>!catalogIds.includes(r.id)).map(r=>r.id)),duplicateIds:sorted(rows.filter((r,i)=>rows.findIndex(x=>x.id===r.id)!==i).map(r=>r.id)),missingPaths:rows.filter(r=>!knownPath(r.path)),unboundPaths:rows.filter(r=>!manifestDirs.has(r.path))}))
}
// Deliberate candidate associations, not an engine implementation registry.
export function engineCandidates(catalog,manifests,edges){
  const candidates={'flow-engine':['packages/flow-engine'],'cognition-engine':['packages/platform-cognition-core','packages/organizational-cognition-core','packages/ue-cognition'],'ledger-engine':['packages/finance-ledger','packages/audit'],'identity-engine':['packages/platform-auth','packages/org']},byDir=new Set(manifests.map(m=>dirname(m.path)))
  const live=edges.filter(e=>e.kind!=='devDependencies'),adj=new Map();for(const e of live){if(!adj.has(e.from))adj.set(e.from,[]);adj.get(e.from).push(e.to)}
  const reachable=from=>{const seen=new Set(),queue=[from];for(let i=0;i<queue.length;i++){const n=queue[i];if(seen.has(n))continue;seen.add(n);queue.push(...(adj.get(n)??[]))}return seen}
  return catalog.engines.map(e=>{const targets=(candidates[e.id]??[]).filter(p=>byDir.has(p));return{id:e.id,candidates:targets,declaredConsumers:e.consumers.map(id=>({id,direct:targets.filter(t=>(adj.get('apps/'+id)??[]).includes(t)),transitive:targets.filter(t=>reachable('apps/'+id).has(t))})),additionalProductConsumers:catalog.products.filter(p=>!e.consumers.includes(p.id)&&targets.some(t=>reachable('apps/'+p.id).has(t))).map(p=>p.id),qualification:'NOT_PROVEN'}})
}

// Explain observed pnpm transformations conservatively; retain raw differences.
export function lockExplanations(graph,manifests,rootManifest,lockText){
  const overrides=rootManifest?.pnpm?.overrides??{},byDir=new Map(manifests.map(m=>[dirname(m.path),m])),imports=parseImporters(lockText)
  if(rootManifest)byDir.set('.',rootManifest)
  const autoPeers=/^  autoInstallPeers: true\r?$/m.test(lockText)
  const specifiers=graph.lock.specifierDrift.map(d=>{
    const dep=d.key[2],major=/^[~^]?(\d+)\.\d+\.\d+$/.exec(d.manifest)?.[1],majorKey=major?dep+'@'+major:null
    const key=overrides[dep]===d.lock?dep:majorKey&&overrides[majorKey]===d.lock?majorKey:null
    return {...d,disposition:key?'DECLARED_OVERRIDE_MATCH':'REVIEW_REQUIRED',overrideKey:key}
  })
  const peers=graph.lock.manifestOnly.map(key=>{
    const [dir,kind,dep]=key,m=byDir.get(dir),g=imports.get(dir),existing=kinds.filter(k=>k!=='peerDependencies'&&Object.hasOwn(m?.[k]??{},dep)&&g?.get(k)?.has(dep))
    const auto=kind==='peerDependencies'&&autoPeers&&g?.get('dependencies')?.has(dep)&&!Object.hasOwn(m?.dependencies??{},dep)
    return {key,disposition:kind==='peerDependencies'&&existing.length?'PEER_WITH_EXISTING_DECLARATION':auto?'AUTO_INSTALL_PEER_CANDIDATE':'REVIEW_REQUIRED',existingGroups:existing}
  })
  const added=graph.lock.lockOnly.map(key=>{const [dir,kind,dep]=key;return {key,disposition:autoPeers&&kind==='dependencies'&&Object.hasOwn(byDir.get(dir)?.peerDependencies??{},dep)?'AUTO_INSTALL_PEER_CANDIDATE':'REVIEW_REQUIRED'}})
  return {autoInstallPeers:autoPeers,specifiers,peers,added,note:'Matching declared overrides and recorded peer transformations explain shape differences; not a full frozen-install, semver, or security-policy verification.'}
}

export function reverseImpacts(manifests,edges){
  const dirs=manifests.map(m=>dirname(m.path)),reverse=edges=>{const map=new Map();for(const e of edges){if(!map.has(e.to))map.set(e.to,[]);map.get(e.to).push(e.from)}return map},all=reverse(edges),runtime=reverse(edges.filter(e=>e.kind!=='devDependencies'))
  const walk=(start,map)=>{const seen=new Set(),queue=[start];for(let i=0;i<queue.length;i++){const n=queue[i];if(seen.has(n))continue;seen.add(n);queue.push(...(map.get(n)??[]))}return sorted(seen)}
  return dirs.map(workspace=>({workspace,all:walk(workspace,all),nonDev:walk(workspace,runtime)}))
}

// Read declared relationships without inferring deployed topology or executable calls.
export function declaredRelations({platform,apps,migrations,deployments,paths,manifests,edges}){
  const pathSet=new Set(paths),dirs=new Set(manifests.map(m=>dirname(m.path))),impact=new Map(reverseImpacts(manifests,edges).map(r=>[r.workspace,new Set(r.nonDev)]))
  const services=platform.platform_services.map(s=>({name:s.name,path:s.path,binding:dirs.has(s.path)?'WORKSPACE_OBSERVED':'REVIEW_REQUIRED',consumers:(s.used_by??[]).map(id=>{
    const candidates=['apps/'+id,'packages/'+id,'services/'+id].filter(p=>dirs.has(p)),workspace=candidates.length===1?candidates[0]:null
    const declaredDependency=workspace?impact.get(s.path)?.has(workspace)??false:null
    return {id,workspace,declaredDependency,disposition:!workspace?'SCOPE_OR_IDENTITY_REVIEW':declaredDependency?'DECLARED_DEPENDENCY_OBSERVED':'REVIEW_OTHER_RELATIONSHIP_OR_DRIFT'}
  }),apiDeclarations:(s.apis??[]).length}))
  const appRelations=apps.apps.map(a=>({id:a.name,integrations:a.integrations??[],endpoints:Object.entries(a.endpoints??{}).map(([name,value])=>{
    const candidates=typeof value==='string'&&value.startsWith('/api/')?paths.filter(p=>p.startsWith(a.path+'/')&&/\/route\.[cm]?[jt]sx?$/.test(p)&&p.includes('/api/')).filter(p=>{const route=p.slice(p.indexOf('/api/')).replace(/\/route\.[cm]?[jt]sx?$/,'').split('/').filter(s=>!/^\(.*\)$/.test(s)).join('/');return route===value}):[]
    return {name,declaredPath:value,candidates,disposition:candidates.length?'PATH_CANDIDATE_FOUND':'REVIEW_OTHER_ROUTE_MECHANISM_OR_DRIFT'}
  })}))
  const migrationRows=migrations.migrations.map(m=>({file:m.file,tracked:pathSet.has('migrations/'+m.file),sha256Declared:/^[a-f0-9]{64}$/.test(m.sha256??'')}))
  const environmentRows=deployments.map(d=>{
    const lines=d.text.replaceAll('\r\n','\n').split('\n'),starts=lines.map((l,i)=>l==='apps:'?i:-1).filter(i=>i>=0),env=lines.find(l=>/^environment: [a-z0-9-]+$/.test(l))?.slice(13)
    if(starts.length!==1||!env)throw Error('Unsupported deployment declaration')
    const start=starts[0],end=lines.findIndex((l,i)=>i>start&&/^[a-zA-Z][\w-]*:/.test(l)),block=lines.slice(start+1,end<0?undefined:end).filter(l=>l.trim()&&!l.trimStart().startsWith('#'))
    if(block.some(l=>!/^  [a-z0-9-]+:$/.test(l)&&!/^    +\S/.test(l)))throw Error('Unsupported app declaration syntax')
    const ids=block.filter(l=>/^  [a-z0-9-]+:$/.test(l)).map(l=>l.trim().slice(0,-1));if(new Set(ids).size!==ids.length)throw Error('Duplicate deployment app')
    return {path:d.path,blob:d.blob??null,environment:env,apps:ids.map(id=>({id,workspaceObserved:dirs.has('apps/'+id)})),specialRoutingNote:lines.some(l=>l.includes('union-eyes is deployed via .github/workflows/auto-promote-union-eyes.yml'))?'Union Eyes dedicated promotion workflow referenced in source':null}
  })
  return {services,appRelations,migrations:{lockedThrough:migrations.lockedThrough,rows:migrationRows},deployments:environmentRows,note:'Declared source relationships and path candidates only. Migration content hashes, execution, external provider availability, live endpoints and deployed resources not validated.'}
}
