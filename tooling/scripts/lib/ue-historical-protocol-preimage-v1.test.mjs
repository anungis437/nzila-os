import assert from 'node:assert/strict'
import test from 'node:test'
import {createHash} from 'node:crypto'
import {compileHistoricalProtocolSource} from './ue-historical-protocol-source-v1.mjs'
import {historicalProtocolCatalogProgramme,compileHistoricalNamespaceProgramme,HISTORICAL_NAMESPACES,readHistoricalProtocolPreimage,compareHistoricalProtocolPreimage,historicalPreimageDigest,HISTORICAL_PREIMAGE_VERSION} from './ue-historical-protocol-preimage-v1.mjs'
const W=process.env.UE_HISTORICAL_SOURCE_REPO;assert.ok(W)
const profile=await compileHistoricalProtocolSource(W),programme=await historicalProtocolCatalogProgramme(W)
const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
const kinds=['relation','column','constraint','index','policy','function','trigger','enum','type','historical_role','historical_role_seed']
const syntheticObjects=()=>kinds.map(kind=>({kind,id:'synthetic_component_'+kind,definition:{marker:'source_literal',body:'organization_id = source_context()',roles:['union_eyes_runtime'],enabled:true}}))
function syntheticArtifact(objects=syntheticObjects()) {
 const artifact={version:HISTORICAL_PREIMAGE_VERSION,postgresMajor:16,sourceDefinitionSha256:profile.definitionSha256,authorityOverlayDigest:profile.contract.digest,queryDigest:programme.queryDigest,queries:programme.queries,inspector:programme.inspector,namespaceCoverage:programme.namespaceCoverage,namespaceCoverageDigest:programme.namespaceCoverageDigest,constructionInputs:programme.constructionInputs,sourcePrefix:{id:'platform0103-scoped0077',platformRows:profile.sourcePrefix[0].entries.length,scopedRows:profile.sourcePrefix[1].entries.length,ledgerRows:profile.sourcePrefix.reduce((count,row)=>count+row.entries.length,0),ledgerDigest:'d'.repeat(64),roleProfileVerified:true,currentCanonicalReceiptAbsent:true},sourceCompiler:{role:'INDEPENDENT_SOURCE_COMPILER',fresh:true,containerId:'a'.repeat(64),runtimeId:'hist-src-synthetic-component',image:'fixture@sha256:'+'c'.repeat(64)},admissionTargetObservationsUsed:false,applicationReady:false,originalCases:54,outOfContext:profile.outOfContext,objects,catalogueDigest:historicalPreimageDigest(programme.normalize(objects))}
 const bytes=Buffer.from(JSON.stringify(artifact));return {artifact,bytes,sha256:sha(bytes)}
}
function bind(input=syntheticArtifact()){return readHistoricalProtocolPreimage(input.bytes,input.sha256,profile,programme)}
function differ(change){const original=syntheticObjects(),bound=bind(syntheticArtifact(original)),actual=structuredClone(original);change(actual);const result=compareHistoricalProtocolPreimage(bound,programme,actual,'b'.repeat(64));assert.equal(result.ok,false);assert.ok(result.differences.length)}
test('shipped complete inspector emits parser-validated SELECT-only historical programme without a DB',()=>{assert.ok(programme.queries.length>=20);assert.match(programme.queryDigest,/^[a-f0-9]{64}$/);assert.ok(programme.queries.some(sql=>sql.includes("FROM pg_default_acl WHERE TRUE")));assert.equal(programme.queries.some(sql=>sql.includes("defaclrole='ue_v2_owner'::regrole")),false)})
test('synthetic matching complete preimage comparison never reports54 executed or application ready',()=>{const result=compareHistoricalProtocolPreimage(bind(),programme,syntheticObjects(),'b'.repeat(64));assert.equal(result.ok,true);assert.equal(result.applicationReady,false);assert.equal(result.originalCohortQualification,'NOT_EXECUTED');assert.equal(result.originalCases,54)})
test('source compiler cannot qualify itself as an independent admission target',()=>assert.throws(()=>compareHistoricalProtocolPreimage(bind(),programme,syntheticObjects(),'a'.repeat(64)),/cannot qualify itself/))
test('root-pinned artifact digest rejects substituted expected body',()=>{const input=syntheticArtifact();assert.throws(()=>readHistoricalProtocolPreimage(Buffer.from(input.bytes.toString().replace('source_literal','replacement')),input.sha256,profile,programme),/bytes differ/)})
test('caller JSON cannot bypass preimage validation',()=>assert.throws(()=>compareHistoricalProtocolPreimage({artifact:{}},programme,syntheticObjects(),'b'.repeat(64))))
test('source profile overlay binding cannot be replaced with target-derived authority',()=>{const input=syntheticArtifact();input.artifact.authorityOverlayDigest='d'.repeat(64);const bytes=Buffer.from(JSON.stringify(input.artifact));assert.throws(()=>readHistoricalProtocolPreimage(bytes,sha(bytes),profile,programme))})
test('source origin explicitly refuses admission-target observations',()=>{const input=syntheticArtifact();input.artifact.admissionTargetObservationsUsed=true;const bytes=Buffer.from(JSON.stringify(input.artifact));assert.throws(()=>readHistoricalProtocolPreimage(bytes,sha(bytes),profile,programme))})
test('source-published query programme cannot be narrowed to omit policies',()=>{const input=syntheticArtifact();input.artifact.queries=input.artifact.queries.filter(sql=>!sql.includes("'policy'"));const bytes=Buffer.from(JSON.stringify(input.artifact));assert.throws(()=>readHistoricalProtocolPreimage(bytes,sha(bytes),profile,programme))})
test('complete source schema rejects removed table',()=>differ(rows=>rows.splice(rows.findIndex(row=>row.kind==='relation'),1)))
test('complete source schema rejects changed column',()=>differ(rows=>rows.find(row=>row.kind==='column').definition.notnull=false))
test('complete source policy rejects widened roles',()=>differ(rows=>rows.find(row=>row.kind==='policy').definition.roles=['PUBLIC']))
test('complete source policy rejects changed predicate',()=>differ(rows=>rows.find(row=>row.kind==='policy').definition.body='true'))
test('complete released function body cannot change',()=>differ(rows=>rows.find(row=>row.kind==='function').definition.body='RETURN true'))
test('complete released trigger cannot be disabled',()=>differ(rows=>rows.find(row=>row.kind==='trigger').definition.enabled=false))
test('complete source constraint cannot disappear',()=>differ(rows=>rows.splice(rows.findIndex(row=>row.kind==='constraint'),1)))
test('complete source enum labels cannot grow',()=>differ(rows=>rows.find(row=>row.kind==='enum').definition.labels=['unreleased']))
test('unknown extra objects are compared even closed',()=>differ(rows=>rows.push({kind:'relation',id:'unreleased_extra',definition:{runtime:[],system:[]}})))
test('duplicate object identities are refused',()=>{const rows=syntheticObjects();rows.push(structuredClone(rows[0]));assert.throws(()=>compareHistoricalProtocolPreimage(bind(),programme,rows,'b'.repeat(64)),/duplicate/)})
test('released role seed permissions cannot grow',()=>differ(rows=>rows.find(row=>row.kind==='historical_role_seed').definition.permissions=['unreleased_permission']))

test('independent Django/construction source binding cannot be substituted',()=>{const input=syntheticArtifact();input.artifact.constructionInputs={};const bytes=Buffer.from(JSON.stringify(input.artifact));assert.throws(()=>readHistoricalProtocolPreimage(bytes,sha(bytes),profile,programme),/construction source inputs changed/)})

test('independent exact prefix cannot silently grow beyond0077',()=>{const input=syntheticArtifact();input.artifact.sourcePrefix.scopedRows++;const bytes=Buffer.from(JSON.stringify(input.artifact));assert.throws(()=>readHistoricalProtocolPreimage(bytes,sha(bytes),profile,programme))})

const {parseSql}=await import(new URL('file://'+W+'/apps/union-eyes/scripts/lib/sql-census/parse.ts'))
test('every scoped shipped query covers allfour namespaces byparsed predicate, including both cast sides',()=>{
  const scoped=programme.namespaceCoverage.filter(row=>row.scope==='FOUR_NAMESPACES')
  assert.equal(scoped.length,18);assert.equal(scoped.reduce((count,row)=>count+row.namespacePredicates.length,0),19)
  for(const row of scoped)for(const predicate of row.namespacePredicates)assert.deepEqual([...predicate.values].sort(),[...HISTORICAL_NAMESPACES].sort())
  const cast=scoped.find(row=>row.kind==='cast');assert.equal(cast.replacements,2);assert.equal(cast.namespacePredicates.length,2)
  for(const kind of ['enum','type','function','index','constraint','trigger'])assert.ok(scoped.some(row=>row.kind===kind))
})
test('schema ACLs and all-owner defaults include allfour namespaces with explicit broad scope',()=>{
  for(const kind of ['schema','default_acl'])assert.deepEqual(programme.namespaceCoverage.find(row=>row.kind===kind).coveredNamespaces,HISTORICAL_NAMESPACES)
  assert.equal(programme.namespaceCoverage.find(row=>row.kind==='default_acl').scope,'ALL_OWNERS_ALL_NAMESPACES_AND_DATABASE')
})
test('changed public-only namespace filter form refuses instead of retaining a narrower query',async()=>{
  const queries=[...programme.sourceQueries];const index=queries.findIndex(sql=>sql.includes("n.nspname IN ('public','user_management')"));queries[index]=queries[index].replace("n.nspname IN ('public','user_management')","n.nspname='public'")
  await assert.rejects(compileHistoricalNamespaceProgramme(queries,parseSql),/filter form\/count/)
})
test('an additional hidden narrowed namespace predicate refuses even when replacement count matches',async()=>{
  const queries=[...programme.sourceQueries];const index=queries.findIndex(sql=>sql.includes("n.nspname IN ('public','user_management')"));queries[index]+=" AND n.nspname IN ('public')"
  await assert.rejects(compileHistoricalNamespaceProgramme(queries,parseSql),/Unexpected historical namespace predicate/)
})
test('missing shipped query kind refuses complete-source publication',async()=>{await assert.rejects(compileHistoricalNamespaceProgramme(programme.sourceQueries.slice(1),parseSql),/query kinds differ/)})
test('unexpected shipped query kind refuses complete-source publication',async()=>{await assert.rejects(compileHistoricalNamespaceProgramme([...programme.sourceQueries,"SELECT 'unreviewed_kind' AS kind,1 AS id,NULL AS definition"],parseSql),/Unreviewed shipped catalog query kind/)})
test('both cast namespace predicates must have their exact source form',async()=>{
 const queries=[...programme.sourceQueries];const index=queries.findIndex(sql=>sql.startsWith("SELECT 'cast'"));queries[index]=queries[index].replace("typnamespace IN ('public'::regnamespace,to_regnamespace('user_management'))","typnamespace IN ('public'::regnamespace)")
 await assert.rejects(compileHistoricalNamespaceProgramme(queries,parseSql),/filter form\/count/)
})

test('namespace predicates in JOIN qualifiers retain exhaustive four-namespace checks',async()=>{
 const queries=[...programme.sourceQueries];const index=queries.findIndex(sql=>sql.startsWith("SELECT 'relation'"))
 queries[index]=queries[index].replace("ON n.oid=c.relnamespace WHERE n.nspname IN ('public','user_management') AND", "ON n.oid=c.relnamespace AND n.nspname IN ('public','user_management') WHERE")
 assert.notEqual(queries[index],programme.sourceQueries[index]);const projected=await compileHistoricalNamespaceProgramme(queries,parseSql)
 assert.deepEqual(projected.coverage.find(row=>row.kind==='relation').coveredNamespaces,HISTORICAL_NAMESPACES)
})
test('a namespace expression in WHERE cannot hide as a harmless SELECT projection',async()=>{
 const queries=[...programme.sourceQueries];const index=queries.findIndex(sql=>sql.startsWith("SELECT 'relation'"));queries[index]+=" AND (n.nspname||'')='public'"
 await assert.rejects(compileHistoricalNamespaceProgramme(queries,parseSql),/Unexpected historical namespace predicate/)
})
