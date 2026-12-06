#!/usr/bin/env node
// Metadata-only discovery. No record-body aggregation, access grant or adoption claim.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { parseTree, validateRoutes } from './context-inventory.mjs'
function safePath(p){return typeof p==="string"&&p.length>0&&p.length<2048&&!/[\x00-\x1f\\:#?%]/.test(p)&&p.split("/").every(x=>x&&x!=="."&&x!=="..")}
export function resolveIndexLink(target){
 if(typeof target!=="string"||!target.startsWith("../"))return null;
 const raw=target.split("#")[0].replace(/\/$/,"");if(/[\x00-\x1f\\:#?%]/.test(raw))throw Error("Unsafe index link");
 const parts=["governance","docs"];for(const p of raw.split("/")){if(p===".."){if(!parts.length)throw Error("Index link escapes repository");parts.pop()}else if(p&&p!==".")parts.push(p);else throw Error("Invalid index link")}
 const path=parts.join("/");if(!safePath(path))throw Error("Invalid index path");return path;
}
export function inspectKnowledge(doc,routes,entries,index){
 const fail=m=>{throw Error(m)},regular=e=>["100644","100755"].includes(e?.mode)&&/^[a-f0-9]{40,64}$/.test(e?.sha??""),id=x=>typeof x==="string"&&/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(x);
 const exact=(obj,keys)=>obj&&typeof obj==="object"&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
 const unique=(xs,what)=>{if(!Array.isArray(xs)||!xs.length||new Set(xs).size!==xs.length)fail("Invalid "+what);return xs};
 const roles=["CONTROL","MAPPING","INDEX","PROVENANCE","INFORMATIVE","PROCESS","OBSERVATION","SUPERSESSION","DESIGN","SOURCE_PRESENCE"],states=["CONTROLLED","WORKING_DRAFT","OBSERVED","HISTORICAL","PROPOSED","REVIEW_REQUIRED"];
 const kinds=["GOVERNS","REFERENCES","PRESERVES","PROVENANCE","ALIGNMENT_CANDIDATE","SUPERSESSION_CONTEXT","AUDIENCE_FRAMING","METHOD_ARTICULATION","DESIGN_CONTINUATION","SOURCE_CANDIDATE","MANUAL_CONTEXT","INTERPRETATION_BOUNDARY","HISTORICAL_DISCOVERY"];
 if(!exact(doc,["schemaVersion","authority","observedAt","anchors","bundles","relationships","unresolved"])||doc.schemaVersion!==1||doc.authority!=="discovery-only"||!/^[a-f0-9]{40,64}$/.test(doc.observedAt))fail("Invalid catalog");
 for(const k of ["anchors","bundles","relationships","unresolved"])if(!Array.isArray(doc[k])||!doc[k].length)fail("Missing section");
 const seen=new Map(),paths=new Set(),records=[];
 for(const a of doc.anchors){
 if(!exact(a,["id","path","role","lifecycle","access","observedBlob"])||!id(a.id)||seen.has(a.id)||!safePath(a.path)||paths.has(a.path)||!roles.includes(a.role)||!states.includes(a.lifecycle)||!["REVIEW_REQUIRED","INTERNAL_ONLY"].includes(a.access)||!/^[a-f0-9]{40,64}$/.test(a.observedBlob))fail("Invalid anchor");
 if(a.role==="INFORMATIVE"&&a.lifecycle!=="WORKING_DRAFT")fail("Corpus authority escalation");
 const e=entries.get(a.path);if(!regular(e))fail("Missing or nonregular anchor: "+a.id);
 const row={...a,currentBlob:e.sha,observation:e.sha===a.observedBlob?"MATCH":"REVIEW_REQUIRED"};seen.set(a.id,row);records.push(row);paths.add(a.path);
 }
 const routeMap=new Map((routes?.routes??[]).map(r=>[r.id,r])),members=new Set(),bundleIds=new Set(),scopes=[];
 for(const b of doc.bundles){
 if(!exact(b,["id","routeIds","anchorIds","scopes"])||!id(b.id)||bundleIds.has(b.id))fail("Invalid bundle");bundleIds.add(b.id);
 for(const r of unique(b.routeIds,"routes")){const route=routeMap.get(r);if(!route||!Array.isArray(route.sources))fail("Invalid route binding");}
 for(const a of unique(b.anchorIds,"anchors")){if(!seen.has(a))fail("Unbound anchor");members.add(a)}
 for(const p of unique(b.scopes,"scopes")){if(!safePath(p))fail("Unsafe scope");const files=[...entries].filter(([path,e])=>path.startsWith(p+"/")&&regular(e)).length;scopes.push({bundle:b.id,scope:p,files,disposition:files?"PATHS_OBSERVED":"REVIEW_REQUIRED"})}
 }
 if(members.size!==seen.size)fail("Anchor outside bundle");
 const relationKeys=new Set(),relations=[];
 for(const r of doc.relationships){
 if(!exact(r,["from","to","kind","basis","status"])||!seen.has(r.from)||!seen.has(r.to)||!seen.has(r.basis)||r.from===r.to||!kinds.includes(r.kind)||r.status!=="DISCOVERY_ONLY")fail("Invalid or overstated relationship");
 const key=[r.from,r.to,r.kind].join(":");if(relationKeys.has(key))fail("Duplicate relationship");relationKeys.add(key);
 relations.push({...r,observation:[r.from,r.to,r.basis].every(x=>seen.get(x).observation==="MATCH")?"PINNED_SOURCE_METADATA_MATCH":"REVIEW_REQUIRED"});
 }
 const issueIds=new Set();for(const u of doc.unresolved){if(!exact(u,["id","basis","status"])||!id(u.id)||issueIds.has(u.id)||!seen.has(u.basis)||!["SOURCE_PENDING","NOT_PROVEN","REVIEW_REQUIRED","ACCESS_REVIEW_REQUIRED"].includes(u.status))fail("Invalid unresolved disposition");issueIds.add(u.id)}
 if(typeof index!=="string"||!seen.has("corporate-index"))fail("Missing corporate discovery source");
 const corporateRows=[],indexPaths=new Set();
 for(const line of index.split(/\r?\n/)){
 const m=/^\s*-\s+\[[^\]]+\]\(([^)]+)\)/.exec(line);if(!m)continue;
 const path=resolveIndexLink(m[1]);if(!path||indexPaths.has(path))continue;indexPaths.add(path);
 const e=entries.get(path);const disposition=regular(e)?"FILE_OBSERVED":(e?.mode==="040000"||[...entries].some(([p,v])=>p.startsWith(path+"/")&&regular(v)))?"DIRECTORY_OBSERVED":"REVIEW_REQUIRED";
 corporateRows.push({path,disposition});
 }
 if(!corporateRows.length)fail("No corporate index entries");
 const summary={anchors:records.length,changedAnchors:records.filter(a=>a.observation!=="MATCH").length,bundles:bundleIds.size,relationships:relations.length,changedRelationships:relations.filter(r=>r.observation==="REVIEW_REQUIRED").length,scopes:scopes.length,emptyScopes:scopes.filter(s=>!s.files).length,corporateIndexLinks:corporateRows.length,corporateFiles:corporateRows.filter(r=>r.disposition==="FILE_OBSERVED").length,corporateDirectories:corporateRows.filter(r=>r.disposition==="DIRECTORY_OBSERVED").length,corporateReview:corporateRows.filter(r=>r.disposition==="REVIEW_REQUIRED").length,unresolved:doc.unresolved.length};
 return{authority:"discovery-only",qualification:"NOT_PROVEN",summary,records,relations,scopes,corporateRows,unresolved:doc.unresolved};
}
export function runKnowledge(cwd,ref='HEAD'){
 if(typeof ref!=='string'||ref.startsWith('-'))throw Error('Invalid ref')
 const git=args=>execFileSync('git',args,{cwd,encoding:'utf8',maxBuffer:128*1024*1024})
 const commit=git(['rev-parse','--verify',ref+'^{commit}']).trim()
 const entries=parseTree(git(['ls-tree','-r','-z','--full-tree',commit]))
 const read=p=>{if(!['100644','100755'].includes(entries.get(p)?.mode))throw Error('Missing regular input: '+p);return git(['show',commit+':'+p])}
 const doc=JSON.parse(read('docs/context-architecture/institutional-map.json')),routes=JSON.parse(read('docs/context-architecture/routes.json'))
 const errors=validateRoutes(routes,entries);if(errors.length)throw Error(errors.join('\n'))
 return {commit,...inspectKnowledge(doc,routes,entries,read('governance/docs/CORPORATE_INDEX.md'))}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try{const r=runKnowledge(process.cwd(),process.argv[2]??'HEAD');const mode=process.argv[3]??'--summary';if(!['--summary','--private'].includes(mode))throw Error('Invalid output mode');console.log(JSON.stringify(mode==='--private'?r:{commit:r.commit,authority:r.authority,qualification:r.qualification,summary:r.summary},null,2))}
 catch(e){console.error('Institutional discovery failed: '+e.message);process.exitCode=1}
}
