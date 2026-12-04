import{publishedDependencyExports}from'./ue-historical-module-namespace.mjs';
import{HISTORICAL_PREFIX_SURFACES,HISTORICAL_SOURCE_SCHEMA_CONTRACT_VERSION,HISTORICAL_SOURCE_COMPATIBILITY_VERSION,HISTORICAL_WORKTREE,HISTORICAL_PREFIX_ID}from'./ue-historical-qualification.mjs';
/** Source-owned additional protocol profiles. Expected objects are never read from a validation target. */
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import{createHash,randomUUID}from'node:crypto';import{pathToFileURL,fileURLToPath}from'node:url';import{execFileSync,spawnSync}from'node:child_process';import{createRequire}from'node:module';
const sha=b=>createHash('sha256').update(b).digest('hex'),stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
export const additionalDigest=v=>sha(JSON.stringify(stable(v)));
export const ADDITIONAL_PROFILE_VERSION='UE_INDEPENDENT_ADDITIONAL_HISTORICAL_PROFILE/1';
export const ADDITIONAL_BINDING_VERSION='UE_ADDITIONAL_HISTORICAL_CASE_BINDING/1';
const DEFINITION_SHA='c6b3b4166d3cd7f0a0bdba14e376de129fb83930076774e86e1dcba07645e48d';
const definitions=new WeakSet(),sourceFiles=new WeakMap(),programmes=new WeakSet(),profiles=new WeakSet(),contexts=new WeakMap();
const namespaces=Object.freeze(['public','user_management','audit_security','drizzle']);
const freeze=v=>{if(v&&typeof v==='object'&&!Object.isFrozen(v)){for(const x of Object.values(v))freeze(x);Object.freeze(v)}return v};
export const ADDITIONAL_COMMENT_QUERY=`SELECT 'protocol_comment' AS kind,
 o.type || ':' || COALESCE(o.schema,'') || ':' || o.identity AS id,
 jsonb_build_object('type',o.type,'schema',o.schema,'name',o.name,'identity',o.identity,'description',d.description) AS definition
 FROM pg_catalog.pg_description d
 CROSS JOIN LATERAL pg_catalog.pg_identify_object(d.classoid,d.objoid,d.objsubid) o
 WHERE o.schema = ANY(ARRAY['public','user_management','audit_security','drizzle']::text[])
 ORDER BY 2`;
const safeName=p=>typeof p==='string'&&!path.isAbsolute(p)&&!p.split('/').includes('..');
export function compileAdditionalDefinition(repoRoot){
 const bytes=fs.readFileSync(new URL('./ue-additional-historical-definition-v1.json',import.meta.url));assert.equal(sha(bytes),DEFINITION_SHA,'Additional source definition changed');const d=JSON.parse(bytes);assert.equal(d.version,'UE_ADDITIONAL_12_SOURCE_DEFINITION/3');assert.equal(d.original54ScopeUnchanged,true);assert.equal(d.cases.length,12);assert.equal(new Set(d.cases.map(c=>c.caseKeySha256)).size,12);
 for(const c of d.cases){assert.equal(c.caseKeySha256,sha(c.file+'\0'+c.fullName));assert.ok(d.profiles[c.profile]);for(const phase of[c.beforePhase,c.afterPhase])assert.ok(d.profiles[c.profile].phases.some(p=>p.id===phase));assert.equal(c.applicationReady,false)}
 for(const[id,profile]of Object.entries(d.profiles))if(profile.family==='LEGACY_PROTOCOL')assertSourceSchemaContractShape(d,id,profile);
 const files=new Map();for(const rows of Object.values(d.programs))for(const file of rows){assert.ok(safeName(file.path));const bytes=fs.readFileSync(path.join(repoRoot,file.path));assert.equal(sha(bytes),file.sha256,'Released SQL bytes changed: '+file.path);files.set(file.path,bytes.toString())}
 const released=files.get(d.acceptedDescriptorSource.path);const readProfiles=name=>{const matches=[...released.matchAll(new RegExp('\\b'+name+" jsonb:='((?:''|[^'])*)'::jsonb;",'g'))];assert.equal(matches.length,1);return JSON.parse(matches[0][1].replaceAll("''","'"))};/* 0113 declares profiles twice: the declared value is the predecessor iteration list; the final reassignment is the post-0113 state. */const finalMatches=[...released.matchAll(/\n  profiles:='((?:''|[^'])*)'::jsonb;/g)];assert.equal(finalMatches.length,1,'Released post-0113 descriptor set must be declared exactly once');const after=JSON.parse(finalMatches[0][1].replaceAll("''","'")),accepted=readProfiles('accepted_profiles');assert.equal(after.length,3);assert.equal(accepted.length,6);assert.equal(new Set(after.map(r=>r.signature)).size,3);for(const row of after)assert.equal(accepted.filter(x=>x.signature===row.signature).length,2,'Released accepted body set must remain exact');
 const bound=freeze({definition:d,definitionSha256:DEFINITION_SHA,releasedAfter:after,releasedAccepted:accepted});sourceFiles.set(bound,files);definitions.add(bound);return bound;
}
export async function compileAdditionalCommentProgramme(repoRoot){
 const{parseSql}=publishedDependencyExports(await import(pathToFileURL(path.join(repoRoot,'apps/union-eyes/scripts/lib/sql-census/parse.ts'))),['parseSql']);const parsed=await parseSql(ADDITIONAL_COMMENT_QUERY);assert.equal(parsed.ok,true);assert.equal(parsed.statements.length,1);assert.ok(parsed.statements[0].SelectStmt);const forbidden=new Set(['InsertStmt','UpdateStmt','DeleteStmt','MergeStmt','CreateStmt','DropStmt','DoStmt','GrantStmt','CallStmt','TransactionStmt','VariableSetStmt']);const walk=n=>{if(!n||typeof n!=='object')return;for(const[k,v]of Object.entries(n)){assert.ok(!forbidden.has(k),'Additional comment programme must be read-only');walk(v)}};walk(parsed.statements[0]);
 const programme=freeze({version:'UE_PROTOCOL_COMMENT_SOURCE/1',sql:ADDITIONAL_COMMENT_QUERY,querySha256:sha(ADDITIONAL_COMMENT_QUERY),namespaces});programmes.add(programme);return programme;
}
export function normalizeProtocolComments(rows){assert.ok(Array.isArray(rows));const result=rows.map(r=>{assert.equal(r.kind,'protocol_comment');assert.ok(typeof r.id==='string'&&r.id);assert.ok(r.definition&&namespaces.includes(r.definition.schema));assert.ok(typeof r.definition.description==='string');assert.equal(r.id,r.definition.type+':'+r.definition.schema+':'+r.definition.identity);return stable(r)}).sort((a,b)=>a.id.localeCompare(b.id));assert.equal(new Set(result.map(r=>r.id)).size,result.length,'Duplicate comment identities');return result}
export async function observeProtocolComments(client,programme){assert.ok(programmes.has(programme),'Source-compiled comment programme required');return normalizeProtocolComments((await client.query(programme.sql)).rows)}
export function compareProtocolComments(expected,actual){const a=new Map(normalizeProtocolComments(expected).map(r=>[r.id,r])),b=new Map(normalizeProtocolComments(actual).map(r=>[r.id,r]));return[...new Set([...a.keys(),...b.keys()])].sort().filter(k=>additionalDigest(a.get(k)??null)!==additionalDigest(b.get(k)??null)).map(k=>({identity:k,expected:a.get(k)??null,actual:b.get(k)??null}))}
function capacityDescriptor(row){assert.ok(Array.isArray(row.executeAcl));const acl=row.executeAcl.map(a=>{assert.equal(typeof a.role,'string');assert.equal(typeof a.grantable,'boolean');return a}).sort((a,b)=>(a.role+'|'+a.grantable).localeCompare(b.role+'|'+b.grantable));assert.equal(new Set(acl.map(a=>a.role+'|'+a.grantable)).size,acl.length,'Duplicate EXECUTE edge');return{...row,executeAcl:acl}}
export function assertReleasedCapacityDescriptors(source,observed,phase){assert.ok(definitions.has(source));assert.ok(['BEFORE_0113','AFTER_0113'].includes(phase));assert.equal(observed.length,3,'All three genuine predecessor functions are mandatory; absence is not an upgrade');const signatures=source.releasedAfter.map(r=>r.signature).sort();assert.deepEqual(observed.map(r=>r.signature).sort(),signatures);for(const row of observed){const candidates=phase==='BEFORE_0113'?source.releasedAccepted:source.releasedAfter;assert.ok(candidates.some(expected=>additionalDigest(capacityDescriptor(expected))===additionalDigest(capacityDescriptor(row))),'Released0113 exact descriptor mismatch: '+row.signature)}return true}
export function phaseSql(source,profileId,phaseId){assert.ok(definitions.has(source));const p=source.definition.profiles[profileId];assert.ok(p,'Unknown additional profile');const phase=p.phases.find(p=>p.id===phaseId);assert.ok(phase,'Unknown source phase');return phase.programs.flatMap(name=>source.definition.programs[name].map(file=>{const sql=sourceFiles.get(source).get(file.path);assert.equal(sha(sql),file.sha256,'Source phase SQL changed');return{path:file.path,sha256:file.sha256,sql}}))}
/** Hard original protocol prerequisites; SOURCE output cannot enlarge them. */
export function assertAdditionalProfileSourceFacets(source,artifact){
 assert.ok(definitions.has(source));const spec=source.definition.profiles[artifact.profileId];assert.ok(spec);
 if(spec.declarationPublication){assert.ok(artifact.declarationGraph&&typeof artifact.declarationGraph.path==='string');assert.match(artifact.declarationGraph.sha256,/^[a-f0-9]{64}$/)}
 if(spec.sourceSchemaContract)assertSourceSchemaQualification(spec,artifact);
 if(spec.declarationPurpose==='convergence'){
  const qualification=artifact.sourceSchemaQualification,keys=qualification.residual.entries.map(e=>e.key);
  const phase=id=>{const p=artifact.phases.find(p=>p.id===id);assert.ok(p?.convergenceSource,'Complete independently measured source phase required: '+id);const m=p.convergenceSource;assert.equal(m.publication,spec.declarationPublication);assert.deepEqual(m.sourceGraph,artifact.declarationGraph);assert.equal(m.declaredDigest,qualification.residual.declaredDigest,'One published declaration universe across phases');return m};
  const baseline=phase('BASELINE');for(const p of spec.phases)assertConvergenceTransition(spec.sourceSchemaContract.transitions[p.id],phase(p.id),keys,baseline);
 }
 if(artifact.profileId==='LEGACY_0103_0077_P0061_C0052'){
  const m=artifact.phases.find(p=>p.id==='DECLARED_REAPPLIED')?.declaredOracleSource;assert.ok(m,'Independent published declared-manifest assessment required');assert.equal(m.publication,spec.declarationPublication);assert.deepEqual(m.sourceGraph,artifact.declarationGraph);assert.equal(m.financeFeatureQualification,false);assert.deepEqual(m.skipped,[]);assert.ok(m.wanted>60);assert.equal(m.diffs.length,m.wanted);assert.equal(m.gateDiffs.length,m.wantedRls);assert.ok(m.diffs.every(d=>d.kind==='MISSING'&&/^union_eyes_(runtime|system) (SELECT|INSERT|UPDATE|DELETE) on /.test(d.text)));
 }
 return true;
}
/** Authoring only; its caller is the guarded SOURCE controller, never an admission-target client. */
export function createAdditionalSourceProfile(source,programme,{profileId,sourceCompiler,basePreimage,phases,declarationGraph=null,fixtureProofs=[],sourceSchemaQualification=null}){assert.ok(definitions.has(source)&&programmes.has(programme));assert.ok(source.definition.profiles[profileId]);assert.equal(sourceCompiler.role,'INDEPENDENT_SOURCE_COMPILER');assert.match(sourceCompiler.containerId,/^[a-f0-9]{64}$/);assert.equal(sourceCompiler.applicationReady,false);assert.match(basePreimage.sha256,/^[a-f0-9]{64}$/);const expected=source.definition.profiles[profileId].phases.map(r=>r.id);assert.deepEqual(phases.map(p=>p.id),expected);for(const phase of phases){assert.ok(Array.isArray(phase.catalogue)&&phase.catalogue.length);phase.comments=normalizeProtocolComments(phase.comments);phase.catalogueDigest=additionalDigest(phase.catalogue);phase.commentDigest=additionalDigest(phase.comments);if(profileId.startsWith('CANONICAL_'))assertReleasedCapacityDescriptors(source,phase.capacityDescriptors,phase.id)}
 const artifact={version:ADDITIONAL_PROFILE_VERSION,definitionSha256:source.definitionSha256,profileId,sourceCompiler,basePreimage,commentProgramme:programme,declarationGraph,sourceSchemaQualification,fixtureProofs,phases,caseKeys:source.definition.cases.filter(c=>c.profile===profileId).map(c=>c.caseKeySha256),applicationReady:false,admissionTargetObservationsUsed:false,original54ScopeUnchanged:true};assertAdditionalProfileSourceFacets(source,artifact);return freeze(artifact);}
export function readAdditionalSourceProfile(source,programme,bytes,expectedSha){assert.ok(definitions.has(source)&&programmes.has(programme));assert.equal(sha(bytes),expectedSha);const p=JSON.parse(bytes);assert.equal(p.version,ADDITIONAL_PROFILE_VERSION);assert.equal(p.definitionSha256,source.definitionSha256);assert.equal(p.applicationReady,false);assert.equal(p.admissionTargetObservationsUsed,false);assert.equal(p.original54ScopeUnchanged,true);assert.deepEqual(p.commentProgramme,programme);assert.ok(source.definition.profiles[p.profileId]);assert.deepEqual(p.caseKeys,source.definition.cases.filter(c=>c.profile===p.profileId).map(c=>c.caseKeySha256));assert.deepEqual(p.phases.map(r=>r.id),source.definition.profiles[p.profileId].phases.map(r=>r.id));for(const phase of p.phases){assert.equal(additionalDigest(phase.catalogue),phase.catalogueDigest);assert.equal(additionalDigest(normalizeProtocolComments(phase.comments)),phase.commentDigest);if(p.profileId.startsWith('CANONICAL_'))assertReleasedCapacityDescriptors(source,phase.capacityDescriptors,phase.id)}assertAdditionalProfileSourceFacets(source,p);const requiredFixtures=source.definition.cases.filter(c=>c.profile===p.profileId&&c.requiresReminderDuplicateFixture);assert.equal((p.fixtureProofs??[]).length,requiredFixtures.length,'Exact independently exercised data prerequisites required');for(const c of requiredFixtures){const proof=p.fixtureProofs.find(x=>x.caseKeySha256===c.caseKeySha256);assert.equal(proof?.version,REMINDER_CONFLICT_RECIPE_VERSION);assert.deepEqual(proof.statusCounts,[{status:'cancelled',n:2},{status:'pending',n:1}]);assert.match(proof.immutableRollbackRefusal?.message??'',/share a key/);assert.equal(proof.sourceTransactionRolledBack,true)}const bound=freeze({artifact:p,sha256:expectedSha});profiles.add(bound);return bound}
export const REMINDER_CONFLICT_RECIPE_VERSION='UE_LEGACY_PENDING_KEY_CONFLICT/1';
const uuid=value=>assert.match(value,/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i);
async function seedReminderConflict(client,{organizationId,sourceId}){
 uuid(organizationId);uuid(sourceId);
 await client.query(`INSERT INTO public.organizations(id,name,slug,organization_type,hierarchy_path,hierarchy_level,sectors,clc_affiliated,member_count,active_member_count,settings,features_enabled,status,created_at,updated_at,remittance_day)
 VALUES($1,'Owned historical pending-key input',$2,'local','{}',0,'{}',false,0,0,'{}','{}','active',now(),now(),1)`,[organizationId,'historical-pending-'+organizationId]);
 for(const status of['pending','cancelled','cancelled'])await client.query(`INSERT INTO public.deadline_reminders(source_table,source_deadline_id,organization_id,offset_days,scheduled_for,recipient_role,recipient_email,recipient_email_hash,status)
 VALUES('grievance_deadlines',$1,$2,7,now()+interval '5 days','grievor','g@example.test','hash-a',$3)`,[sourceId,organizationId,status]);
 return(await client.query(`SELECT status,count(*)::int AS n FROM public.deadline_reminders WHERE source_deadline_id=$1 AND organization_id=$2 AND recipient_email_hash='hash-a' AND offset_days=7 GROUP BY status ORDER BY status`,[sourceId,organizationId])).rows;
}
/** A real SOURCE transaction proves both the duplicate-key prestate and immutable rollback refusal. */
export async function exerciseSourceReminderConflict(source,client,parameters){
 assert.ok(definitions.has(source));assert.match((await client.query('SELECT current_database() AS database')).rows[0].database,/^ue_hist12_src_[a-f0-9]{16}$/);
 const row=source.definition.cases.find(c=>c.requiresReminderDuplicateFixture);assert.ok(row);let rejection;
 await client.query('BEGIN');try{const counts=await seedReminderConflict(client,parameters);assert.deepEqual(counts,[{status:'cancelled',n:2},{status:'pending',n:1}]);await client.query('SAVEPOINT original_rollback_refusal');try{for(const atom of phaseSql(source,row.profile,'P0079_ROLLBACK'))await client.query(atom.sql)}catch(error){rejection={code:error.code,message:error.message}}await client.query('ROLLBACK TO SAVEPOINT original_rollback_refusal');assert.match(rejection?.message??'',/share a key/);return freeze({version:REMINDER_CONFLICT_RECIPE_VERSION,caseKeySha256:row.caseKeySha256,statusCounts:counts,immutableRollbackRefusal:rejection,sourceTransactionRolledBack:true,applicationReady:false})}finally{await client.query('ROLLBACK')}
}
export async function prepareAdditionalReminderConflict(context,file,fullName,client,parameters){const value=assertAdditionalCaseContext(context,file,fullName,client);assert.equal(value.spec.requiresReminderDuplicateFixture,true);const proof=value.profile.artifact.fixtureProofs?.find(p=>p.caseKeySha256===value.spec.caseKeySha256);assert.equal(proof?.version,REMINDER_CONFLICT_RECIPE_VERSION);assert.equal(proof.sourceTransactionRolledBack,true);assert.match(proof.immutableRollbackRefusal?.message??'',/share a key/);await client.query('BEGIN');try{const actual=await seedReminderConflict(client,parameters);assert.deepEqual(actual,proof.statusCounts,'Historical reminder prestate differs from independently executed SOURCE recipe');await client.query('COMMIT');return{recipe:proof.version,caseKeySha256:value.spec.caseKeySha256,applicationReady:false}}catch(error){await client.query('ROLLBACK');throw error}}
export function assertAdditionalBinding(source,profile,binding,connection){assert.ok(definitions.has(source)&&profiles.has(profile));assert.equal(binding.version,ADDITIONAL_BINDING_VERSION);assert.equal(binding.profileSha256,profile.sha256);assert.equal(binding.profileId,profile.artifact.profileId);assert.equal(binding.applicationReady,false);assert.ok(Array.isArray(binding.caseKeys)&&binding.caseKeys.length);assert.equal(new Set(binding.caseKeys).size,binding.caseKeys.length);assert.deepEqual([...binding.caseKeys].sort(),[...profile.artifact.caseKeys].sort(),'The exact ordered protocol cohort must be bound; no partial-case laundering');assert.ok(Number.isInteger(binding.port)&&binding.port>1024&&binding.port<65536);for(const key of binding.caseKeys)assert.ok(profile.artifact.caseKeys.includes(key),'Case is outside source-qualified profile');assert.match(binding.validationContainerId,/^[a-f0-9]{64}$/);assert.notEqual(binding.validationContainerId,profile.artifact.sourceCompiler.containerId,'Source compiler cannot be its validation target');const canonical=source.definition.profiles[profile.artifact.profileId].family==='CANONICAL_ACCEPTED_PREDECESSOR';assert.match(binding.database,canonical?/^ue_native_capacity_val_[a-f0-9]{16}$/:/^ue_hist12_[a-f0-9]{16}$/);assert.equal(connection.host,'127.0.0.1');assert.equal(String(connection.port),String(binding.port));assert.equal(connection.database,binding.database);assert.equal(connection.user,'uev2admin');return binding}
/** Source-qualified issuance performs its own actual ownership and catalogue reads.
 * No caller boolean, supplied target observation or copied plain object confers authority. */
/** Managed canonical predecessors deny the managed operator USAGE on the application schema by design; their read-only
 * observations run through the qualified installer session as the database owner. Legacy contexts read through their own client. */
async function readOnlyObservation(client,installerClient,work){const reader=installerClient??client;await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');try{if(installerClient)await reader.query('SET LOCAL ROLE ue_v2_owner');await reader.query('SET LOCAL search_path=pg_catalog,public');return await work(reader)}finally{await reader.query('ROLLBACK')}}
export async function issueAdditionalCaseContext(source,profile,binding,client,{repoRoot,basePreimageBytes,basePreimageSha256}) {
 assertAdditionalBinding(source,profile,binding,client.connectionParameters);
 const privateReference=reference=>{assert.ok(reference&&path.isAbsolute(reference.path));assert.match(reference.sha256??'',/^[a-f0-9]{64}$/);assert.ok(fs.lstatSync(reference.path).isFile());assert.equal(fs.statSync(reference.path).mode&0o077,0);const bytes=fs.readFileSync(reference.path);assert.equal(sha(bytes),reference.sha256);return JSON.parse(bytes)};
 const publication=privateReference(binding.sourcePublicationReceipt);
 assert.equal(publication.allPublished,true,'Successful independent SOURCE publication receipt required');
 assert.equal(publication.fullSourceAndSemanticIndexHeld,true);
 assert.equal(publication.applicationReady,false);
 assert.equal(publication.additional12Executed,false);
 assert.equal(publication.sourceControl.containerId,profile.artifact.sourceCompiler.containerId);
 assert.ok(publication.profiles.some(row=>row.sha256===profile.sha256&&path.basename(row.path)===profile.artifact.profileId+'.json'),'SOURCE receipt does not publish this exact profile');
 const publicationPlan=privateReference(publication.plan);
 assert.equal(publicationPlan.role,'INDEPENDENT_SOURCE_COMPILER');
 assert.equal(publicationPlan.additionalModule.sha256,sha(fs.readFileSync(fileURLToPath(import.meta.url))),'SOURCE compiler implementation changed');
 assert.equal(basePreimageSha256,profile.artifact.basePreimage.sha256);
 assert.equal(sha(basePreimageBytes),basePreimageSha256);
 const actual=JSON.parse(execFileSync('docker',['inspect',binding.validationContainerId],{encoding:'utf8'}))[0];
 assert.equal(actual.Id,binding.validationContainerId);
 const family=source.definition.profiles[profile.artifact.profileId].family;
 const {nativePostgres16Image}=publishedDependencyExports(await import(pathToFileURL(path.join(repoRoot,'apps/union-eyes/scripts/bootstrap-v2/native-postgres-image.ts'))),['nativePostgres16Image']);
 if(family==='LEGACY_PROTOCOL'){
  assert.match(binding.containerName,/^ue-runtime-pg-hist-val-[a-z0-9-]+$/);
  const owner=fs.readFileSync(path.join(repoRoot,'.ue-runtime/runtime-owner.txt'),'utf8').trim();
  const helper=await import(pathToFileURL(path.join(repoRoot,'tooling/scripts/lib/ue-historical-qualification.mjs')));
  helper.validateHistoricalOwnedContainer(actual,{container:binding.containerName,port:String(binding.port)},owner,nativePostgres16Image());
 }else{
  assert.equal(family,'CANONICAL_ACCEPTED_PREDECESSOR');assert.match(binding.containerName,/^ue-capacity-validation-[a-f0-9]{16}$/);assert.match(binding.owner,/^[a-f0-9-]{36}$/);
  assert.equal(actual.Name,'/'+binding.containerName);assert.equal(actual.Config.Image,nativePostgres16Image());assert.equal(actual.Config.Labels['nzila.mission'],'UE_CANONICAL_CAPACITY_VALIDATION');assert.equal(actual.Config.Labels['nzila.qualification-owner'],binding.owner);assert.equal(actual.State.Running,true);
  assert.deepEqual(actual.NetworkSettings.Ports['5432/tcp'],[{HostIp:'127.0.0.1',HostPort:String(binding.port)}]);
 }
 assert.equal(profile.artifact.sourceCompiler.image,nativePostgres16Image());
 const version=Number((await client.query('SHOW server_version_num')).rows[0].server_version_num);assert.ok(version>=160000&&version<170000,'Actual nativePG16 is mandatory');
 const preimage=await import(pathToFileURL(path.join(repoRoot,'tooling/scripts/lib/ue-historical-protocol-preimage-v1.mjs')));
 const catalogueProgramme=await preimage.historicalProtocolCatalogProgramme(repoRoot),commentProgramme=await compileAdditionalCommentProgramme(repoRoot);
 let installerClient;
 if(family==='LEGACY_PROTOCOL') {
  const qualified=await preimage.verifyHistoricalProtocolContext(client,{repoRoot,preimageBytes:basePreimageBytes,preimageSha256:basePreimageSha256,validationContainerId:actual.Id});
  assert.equal(qualified.historicalProtocolContextQualified,true);
 } else {
  const baseline=JSON.parse(basePreimageBytes);
  assert.equal(baseline.version,'UE_INDEPENDENT_MANAGED_CANONICAL_PREDECESSOR/1');
  assert.equal(baseline.publication,source.definition.canonicalPublication);assert.equal(baseline.baselineManifest.sha256,source.definition.canonicalBaselineManifestSha256);
  assert.equal(baseline.baselineRestoreProof.status,'PASS_CANONICAL_CATALOG_AND_DECLARED_MANAGED_ROLE_GRAPH');
  assert.equal(baseline.admissionTargetObservationsUsed,false);assert.equal(baseline.applicationReady,false);assert.equal(baseline.rawHistoricalPrefixClaim,false);
  assert.notEqual(baseline.sourceCompiler.containerId,actual.Id);
  const minimum=baseline.minimumInstaller;assert.equal(minimum.source.version,'UE_EXACT_PUBLISHED_MINIMUM_ASSERTION_SELECTION/1');assert.equal(minimum.source.publication,source.definition.canonicalPublication);assert.equal(minimum.queriesFromSourceNotTarget,true);assert.ok(Array.isArray(minimum.statements)&&minimum.statements.length===4);assert.ok(minimum.statements.every(sql=>typeof sql==='string'&&sql.startsWith('DO ')));
  const credentials=privateReference(binding.installerCredential);const url=new URL(credentials.connectionString);assert.equal(url.hostname,'127.0.0.1');assert.equal(Number(url.port),binding.port);assert.equal(decodeURIComponent(url.pathname.slice(1)),binding.database);assert.equal(decodeURIComponent(url.username),'ue_v2_fixture_installer');assert.ok(url.password&&!url.search&&!url.hash);
  const {Client}=createRequire(path.join(repoRoot,'package.json'))('pg');installerClient=new Client({connectionString:url.toString()});await installerClient.connect();
  try{await installerClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;SET LOCAL ROLE ue_v2_owner');try{for(const sql of minimum.statements)await installerClient.query(sql)}finally{await installerClient.query('ROLLBACK')}
   await readOnlyObservation(client,installerClient,async reader=>{
    const receipt=(await reader.query('SELECT contract_version,source_digest,catalog_digest FROM public.ue_v2_bootstrap_receipt WHERE singleton=true')).rows;
    assert.deepEqual(receipt,baseline.receipt,'Genuine qualified baseline receipt must be retained');
    const observed=await preimage.observeHistoricalProtocolCatalogue(reader,catalogueProgramme);
    assert.equal(additionalDigest(observed),baseline.catalogueDigest,'Complete independent managed canonical predecessor differs');
   })}catch(error){await installerClient.end();throw error}
 }
 try{
 const first=profile.artifact.phases[0];
  await readOnlyObservation(client,installerClient,async reader=>{
  assert.equal(additionalDigest(await preimage.observeHistoricalProtocolCatalogue(reader,catalogueProgramme)),first.catalogueDigest,'Initial profile catalogue differs');
  assert.equal(compareProtocolComments(first.comments,await observeProtocolComments(reader,commentProgramme)).length,0,'Initial independent source comments differ');
 })
 const context=freeze({mode:'SOURCE_QUALIFIED_ADDITIONAL_HISTORICAL_PROTOCOL',profileId:binding.profileId,caseKeys:[...binding.caseKeys],applicationReady:false});
 contexts.set(context,{source,profile,binding,client,installerClient,repoRoot,catalogueProgramme,commentProgramme,preimage});return context;
 }catch(error){if(installerClient)await installerClient.end().catch(()=>{});throw error}
}
export function assertAdditionalCaseContext(context,file,fullName,client){const value=contexts.get(context);assert.ok(value,'Opaque issued historical context required');assert.equal(value.client,client,'Historical context belongs to another client');const key=sha(file+'\0'+fullName);assert.ok(context.caseKeys.includes(key),'Exact historical case identity not authorized');const spec=value.source.definition.cases.find(c=>c.caseKeySha256===key);assert.ok(spec&&spec.profile===context.profileId);return{...value,spec}}
export async function verifyAdditionalCasePhase(context,file,fullName,client,stage){
 const value=assertAdditionalCaseContext(context,file,fullName,client);assert.ok(['before','after'].includes(stage));const name=stage==='before'?value.spec.beforePhase:value.spec.afterPhase;const phase=value.profile.artifact.phases.find(p=>p.id===name);assert.ok(phase);
 return readOnlyObservation(client,value.installerClient,async reader=>{const catalogue=await value.preimage.observeHistoricalProtocolCatalogue(reader,value.catalogueProgramme),comments=await observeProtocolComments(reader,value.commentProgramme);assert.equal(additionalDigest(catalogue),phase.catalogueDigest,'Independent historical source phase catalogue differs');const differences=compareProtocolComments(phase.comments,comments);assert.equal(differences.length,0,'Independent historical source comments differ: '+differences.map(r=>r.identity).join(';'));return{caseKeySha256:value.spec.caseKeySha256,stage,phase:name,qualified:true,applicationReady:false}})
}

/** The two historical constructor/replay cases alone receive the independently
 * qualified, genuinely restricted installer. Current tests keep their own guard. */
export async function withAdditionalProtectedInstaller(context,file,fullName,client,work){
 const value=assertAdditionalCaseContext(context,file,fullName,client);assert.equal(value.source.definition.profiles[value.spec.profile].family,'CANONICAL_ACCEPTED_PREDECESSOR');assert.ok(value.installerClient);
 const installer=value.installerClient;await installer.query('BEGIN;SET LOCAL ROLE ue_v2_owner;SET LOCAL search_path=public,pg_catalog,pg_temp');try{const result=await work(installer);await installer.query('COMMIT');return result}catch(error){await installer.query('ROLLBACK');throw error}
}
export async function closeAdditionalHistoricalContext(context){const value=contexts.get(context);assert.ok(value,'Issued additional historical context required');contexts.delete(context);if(value.installerClient)await value.installerClient.end()}

/** Read-only target measurement by the same pinned published code exercised by
 * SOURCE. It cannot supply its own oracle, source code, phase or connection. */
export async function measureAdditionalPublishedSource(context,file,fullName,client,purpose){
 const value=assertAdditionalCaseContext(context,file,fullName,client);assert.ok(['convergence','declared'].includes(purpose));const definition=value.source.definition.profiles[value.spec.profile];assert.equal(definition.family,'LEGACY_PROTOCOL');
 assert.equal(definition.declarationPurpose,purpose,'The case profile is not bound to this published declaration purpose');
 const graphReference=value.profile.artifact.declarationGraph;assert.ok(graphReference&&path.isAbsolute(graphReference.path));const graphBytes=fs.readFileSync(graphReference.path);assert.equal(sha(graphBytes),graphReference.sha256);const graph=JSON.parse(graphBytes);assert.equal(graph.publication,definition.declarationPublication);assert.equal(graph.sourceGraphClosed,true);
 const input=name=>{const rows=value.profile.artifact.sourceCompiler.codeInputs.filter(r=>path.basename(r.path)===name);assert.equal(rows.length,1,'Exact SOURCE-used measurement programme required');assert.ok(path.isAbsolute(rows[0].path));assert.equal(sha(fs.readFileSync(rows[0].path)),rows[0].sha256);return rows[0]};
 const worker=input(purpose==='convergence'?'measure-published-declarations.mjs':'assess-published-declared-relations.mjs'),register=input('register-published-source-graph.mjs');
 const directory=value.binding.measurementDirectory;assert.ok(path.isAbsolute(directory));const stat=fs.lstatSync(directory);assert.ok(stat.isDirectory()&&!stat.isSymbolicLink()&&(stat.mode&0o077)===0);const out=path.join(directory,purpose+'-'+randomUUID());fs.mkdirSync(out,{mode:0o700});
 const p=client.connectionParameters;assert.equal(typeof p.password,'string');const url=new URL('postgresql://127.0.0.1');url.port=String(p.port);url.username=p.user;url.password=p.password;url.pathname='/'+p.database;
 const config={role:'QUALIFIED_VALIDATION_MEASUREMENT',applicationReady:false,trustedMeasurementInputs:value.profile.artifact.sourceCompiler.codeInputs.filter(row=>row.path.includes('/tooling/scripts/lib/ue-historical-profile-programmes/')||row.path.endsWith('/tooling/scripts/lib/ue-historical-module-namespace.mjs')),graph:graphReference,connectionString:url.toString(),outputPath:path.join(out,'OBSERVATION.json')};const configPath=path.join(out,'CONFIG.private.json');fs.writeFileSync(configPath,JSON.stringify(config),{flag:'wx',mode:0o600});const trace=path.join(out,'source-loads.jsonl');fs.writeFileSync(trace,'',{flag:'wx',mode:0o600});const repoRoot=value.repoRoot;assert.ok(path.isAbsolute(repoRoot));
 const result=spawnSync(process.execPath,['--import',register.path,'--import',path.join(repoRoot,'node_modules/tsx/dist/loader.mjs'),worker.path,configPath,sha(fs.readFileSync(configPath))],{cwd:graph.sourceRoot,env:{PATH:process.env.PATH,HOME:process.env.HOME,USER:process.env.USER,TMPDIR:process.env.TMPDIR,LANG:process.env.LANG,NODE_ENV:'test',PGOPTIONS:'-c default_transaction_read_only=on',DATABASE_URL:url.toString(),SYSTEM_DATABASE_URL:url.toString(),AUTH_DATABASE_URL:url.toString(),AUTH_SYSTEM_DATABASE_URL:url.toString(),UE_PUBLISHED_SOURCE_GRAPH:graphReference.path,UE_PUBLISHED_SOURCE_GRAPH_SHA256:graphReference.sha256,UE_PUBLISHED_SOURCE_TRACE:trace,TSX_TSCONFIG_PATH:path.join(graph.sourceRoot,'apps/union-eyes/tsconfig.json')},encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});
 fs.writeFileSync(path.join(out,'stdout.private.log'),result.stdout??'',{flag:'wx',mode:0o600});fs.writeFileSync(path.join(out,'stderr.private.log'),result.stderr??'',{flag:'wx',mode:0o600});assert.equal(result.status,0,'Published read-only measurement failed; private output retained at '+out);assert.equal(sha(fs.readFileSync(worker.path)),worker.sha256);assert.equal(sha(fs.readFileSync(register.path)),register.sha256);assert.equal(sha(fs.readFileSync(graphReference.path)),graphReference.sha256);const observed=JSON.parse(fs.readFileSync(config.outputPath));assert.equal(observed.role,'QUALIFIED_VALIDATION_MEASUREMENT');assert.equal(observed.publication,definition.declarationPublication);assert.equal(observed.applicationReady,false);assert.deepEqual(observed.sourceGraph,graphReference);return observed;
}

/* ---------------------------------------------------------------------------------------------
 * Source-to-schema qualification. Each LEGACY profile binds one explicit contract (definition JSON):
 * source publication, prefix, declaration publication, authority topology, expected objects,
 * invariants, transitions and the four separate proof obligations. The compatibility receipt
 * (ue-historical-qualification.mjs) is produced before any clone or measurement.
 * ------------------------------------------------------------------------------------------- */
export const PROOF_OBLIGATIONS = Object.freeze([
  'A_HISTORICAL_DATABASE_REPRESENTS_DECLARED_SOURCE',
  'B_TRANSITIONS_PRESERVE_DATA_AND_AUTHORITY',
  'C_UPGRADE_CONVERGES_TO_CANONICAL_TARGET',
  'D_CURRENT_TARGET_RETAINS_HISTORICAL_RECORDS',
])
function assertSourceSchemaContractShape(d, id, profile) {
  const c = profile.sourceSchemaContract
  assert.equal(c?.version, HISTORICAL_SOURCE_SCHEMA_CONTRACT_VERSION, 'Explicit source-to-schema contract required: ' + id)
  assert.equal(c.sourcePublication, d.legacyPublication, 'Legacy profiles represent the one legacy source publication')
  assert.equal(c.prefix.id, HISTORICAL_PREFIX_ID)
  assert.equal(c.declarationPublication, profile.declarationPublication ?? null)
  assert.equal(c.declarationPurpose, profile.declarationPurpose ?? null)
  if (profile.declarationPublication) assert.ok(['convergence', 'declared'].includes(profile.declarationPurpose), 'Declaration purpose required: ' + id)
  assert.deepEqual(Object.keys(c.transitions), profile.phases.map((p) => p.id), 'Every phase transition is declared: ' + id)
  assert.deepEqual(Object.keys(c.proofObligations), PROOF_OBLIGATIONS)
  assert.ok(Array.isArray(c.invariants) && c.invariants.length >= 3)
  assert.ok(c.authorityTopology?.reference && /^[a-f0-9]{64}$/.test(c.authorityTopology.sha256))
  if (profile.declarationPurpose === 'convergence') {
    assert.equal(c.expectedObjects.residual?.version, CONVERGENCE_RESIDUAL_VERSION)
    assert.deepEqual(c.expectedObjects.residual.classes, RESIDUAL_CLASSES)
  }
}
function assertSourceSchemaQualification(spec, artifact) {
  const q = artifact.sourceSchemaQualification,
    c = spec.sourceSchemaContract
  assert.ok(q, 'Source-to-schema qualification receipt required: ' + artifact.profileId)
  assert.deepEqual(q.contract, c, 'Profile was qualified against a different contract')
  const r = q.compatibility
  assert.equal(r.version, HISTORICAL_SOURCE_COMPATIBILITY_VERSION)
  assert.equal(r.compatible, true)
  assert.equal(r.publicationIsAncestor, true)
  assert.equal(r.sourcePublication, c.sourcePublication)
  assert.equal(r.declarationPublication, c.declarationPublication)
  assert.equal(r.prefixId, c.prefix.id)
  assert.deepEqual(r.surfaces.map((x) => [x.name, x.entries]), [['platform', c.prefix.platformEntries], ['scoped', c.prefix.scopedEntries]])
  assert.match(q.prefixLedgerDigest ?? '', /^[a-f0-9]{64}$/)
  assert.deepEqual(Object.keys(q.proofObligations), PROOF_OBLIGATIONS)
  assert.equal(q.proofObligations.A_HISTORICAL_DATABASE_REPRESENTS_DECLARED_SOURCE.status, 'PROVEN_AT_SOURCE')
  assert.equal(q.proofObligations.C_UPGRADE_CONVERGES_TO_CANONICAL_TARGET.status, 'REFERENCE_ONLY')
  assert.equal(q.proofObligations.D_CURRENT_TARGET_RETAINS_HISTORICAL_RECORDS.status, 'NOT_PROVEN_BY_SOURCE_PROFILE')
  if (spec.declarationPurpose === 'convergence') {
    const residual = q.residual
    assert.equal(residual?.version, CONVERGENCE_RESIDUAL_VERSION)
    assert.ok(Array.isArray(residual.entries) && residual.entries.length > 0)
    const keys = residual.entries.map((e) => e.key)
    assert.deepEqual(keys, [...new Set(keys)].sort(), 'Residual identities are unique and ordered')
    for (const e of residual.entries) {
      assert.ok(c.expectedObjects.residual.kinds.includes(e.kind))
      assert.ok(RESIDUAL_CLASSES.includes(e.provenance?.class))
      assert.match(e.provenance.sha256 ?? '', /^[a-f0-9]{64}$/)
      assert.equal(e.key, [e.kind, e.table, e.column ?? '', e.name ?? ''].join('|'))
    }
    assert.equal(residual.digest, additionalDigest(residual.entries))
  } else assert.equal(q.residual ?? null, null)
}
const countOf = (counts, kind) => counts[kind] ?? 0
/** One phase of the convergence transition contract, applied to the findings outside the source-derived residual. */
export function assertConvergenceTransition(transition, m, residualKeys, baseline) {
  assert.ok(transition, 'Undeclared convergence transition')
  const expected = [...residualKeys].sort()
  if (transition.residual === 'EXACT') assert.deepEqual(m.residualKeys, expected, 'Source-derived residual differs at a transition')
  else {
    assert.equal(transition.residual, 'SUBSET')
    assert.ok(m.residualKeys.every((k) => expected.includes(k)))
  }
  if ('protocolStrictFindings' in transition) assert.equal(m.protocolStrictCount, transition.protocolStrictFindings, 'Original strict source prerequisite differs')
  for (const [kind, n] of Object.entries(transition.protocolCounts ?? {})) assert.equal(countOf(m.protocolCounts, kind), n, 'Original integrity phase source prerequisite differs: ' + kind)
  for (const [kind, n] of Object.entries(transition.protocolStrictCounts ?? {})) assert.equal(countOf(m.protocolStrictCounts, kind), n, 'Original shape phase prerequisite differs: ' + kind)
  for (const [kind, n] of Object.entries(transition.protocolStrictGreaterThan ?? {})) assert.ok(countOf(m.protocolStrictCounts, kind) > n, 'Original shape phase prerequisite differs: ' + kind)
  for (const kind of transition.protocolStrictAbsent ?? []) assert.equal(m.protocolStrictCounts[kind], undefined, 'Original shape phase prerequisite differs: ' + kind)
  if (transition.countsEqual) assert.deepEqual(m.counts, baseline.counts, 'Original complete before/reapplied source finding summary differs')
  return true
}
const summarizeKinds = (findings) => {
  const counts = {}
  for (const f of findings) counts[f.kind] = (counts[f.kind] ?? 0) + 1
  return counts
}
/** Partitions one measured phase into the source-derived residual and the original protocol findings. */
export function summarizeConvergencePhase(transition, residualKeys, observation) {
  const strict = new Set(observation.strictKinds)
  const part = partitionConvergenceFindings(residualKeys, observation.findings, { requireAll: transition.residual === 'EXACT' })
  const protocolStrict = part.protocol.filter((f) => strict.has(f.kind))
  return {
    counts: summarizeKinds(observation.findings),
    strictCounts: summarizeKinds(observation.findings.filter((f) => strict.has(f.kind))),
    residualKeys: part.residual.map(convergenceFindingKey).sort(),
    protocolCounts: summarizeKinds(part.protocol),
    protocolStrictCounts: summarizeKinds(protocolStrict),
    protocolStrictCount: protocolStrict.length,
    unexpectedStrict: protocolStrict.slice(0, 25).map(convergenceFindingKey),
  }
}
/** Validation-side partition for the issued convergence case: the residual comes only from the SOURCE profile. */
export function partitionAdditionalConvergence(context, file, fullName, client, phaseId, findings) {
  const value = assertAdditionalCaseContext(context, file, fullName, client)
  const spec = value.source.definition.profiles[value.spec.profile]
  assert.equal(spec.declarationPurpose, 'convergence')
  const transition = spec.sourceSchemaContract.transitions[phaseId]
  assert.ok(transition, 'Undeclared convergence phase: ' + phaseId)
  const keys = value.profile.artifact.sourceSchemaQualification.residual.entries.map((e) => e.key)
  const part = partitionConvergenceFindings(keys, findings, { requireAll: transition.residual === 'EXACT' })
  return { residual: part.residual, protocol: part.protocol, residualKeys: part.residual.map(convergenceFindingKey).sort() }
}

/* ---------------------------------------------------------------------------------------------
 * Source-derived convergence residual. Each expected finding names an object the publication's ORM
 * declares whose creating DDL the publication holds only outside the prefix, and which no prefix
 * source of the candidate creates. Existence is judged with the measurement's own semantics
 * (relation/column names, unique column sets, foreign-key tuples, leading index columns, check names).
 * ------------------------------------------------------------------------------------------- */
export const CONVERGENCE_RESIDUAL_VERSION = 'UE_HISTORICAL_CONVERGENCE_RESIDUAL/1'
export const RESIDUAL_CLASSES = Object.freeze(['LATER_PUBLICATION_MIGRATION', 'PUBLICATION_CANONICAL_INSTALLER'])
const lower = (v) => String(v ?? '').toLowerCase()
const relationKey = (schema, name) => lower(schema || 'public') + '.' + lower(name)
const bare = (t) => t.slice(t.indexOf('.') + 1)
const escapeRegExp = (v) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const mentions = (text, word) => new RegExp('(^|[^a-z0-9_$])' + escapeRegExp(lower(word)) + '($|[^a-z0-9_$])').test(text)
const setKey = (columns) => [...columns].map(lower).sort().join(',')
const sval = (n) => lower(n?.String?.sval)
const truncateName = (name) => Buffer.from(lower(name)).subarray(0, 63).toString()
const uniqueName = (origin) => /^unique(?: index)? (\S+)$/.exec(origin ?? '')?.[1] ?? ''
/** PostgreSQL makeObjectName: shorten the longer part until name1_name2_label fits NAMEDATALEN-1. */
function objectName(name1, name2, label) {
  let a = name1.length,
    b = name2 ? name2.length : 0
  const avail = 63 - (label.length + 1) - (name2 ? 1 : 0)
  while (a + b > avail) if (a > b) a--
  else b--
  return name1.slice(0, a) + (name2 ? '_' + name2.slice(0, b) : '') + '_' + label
}
export function convergenceFindingKey(f) {
  const name = f.kind === 'UNIQUE_ABSENT' ? uniqueName(f.data?.origin) : (f.data?.name ?? '')
  return [f.kind, f.table, f.column ?? '', name].join('|')
}
function firstColumnRef(node) {
  let found = null
  const visit = (n) => {
    if (found || !n || typeof n !== 'object') return
    if (n.ColumnRef) {
      const last = (n.ColumnRef.fields ?? []).at(-1)
      if (last?.String) found = lower(last.String.sval)
      return
    }
    for (const v of Object.values(n)) visit(v)
  }
  visit(node)
  return found
}
function constraintEffects(table, c, column, out, at) {
  if (!c) return
  const name = c.conname ? lower(c.conname) : null
  const keys = column ? [column] : (c.keys ?? []).map(sval)
  if (c.contype === 'CONSTR_PRIMARY' || c.contype === 'CONSTR_UNIQUE') {
    out.push({ op: 'UNIQUE', table, columns: keys, primary: c.contype === 'CONSTR_PRIMARY', name, ...at })
    out.push({ op: 'INDEX', table, columns: keys, method: 'btree', partial: false, name, ...at })
  } else if (c.contype === 'CONSTR_FOREIGN') {
    const foreign = (c.pk_attrs ?? []).map(sval)
    out.push({ op: 'FK', table, columns: column ? [column] : (c.fk_attrs ?? []).map(sval), foreignTable: relationKey(c.pktable?.schemaname, c.pktable?.relname), foreignColumns: foreign.length ? foreign : null, name, ...at })
  } else if (c.contype === 'CONSTR_CHECK') {
    out.push({ op: 'CHECK', table, name: name ?? objectName(bare(table), column ?? firstColumnRef(c.raw_expr), 'check'), ...at })
  }
  if (name) out.push({ op: 'NAMED', table, name, contype: c.contype, ...at })
}
/** DDL effects of parsed top-level statements; procedural bodies remain opaque text for conservative checks. */
export function sqlDefinitionEffects(statements, at) {
  const effects = [],
    opaque = []
  const relation = (r) => relationKey(r?.schemaname, r?.relname)
  statements.forEach((node, statement) => {
    const where = { ...at, statement }
    if (node.CreateStmt) {
      const s = node.CreateStmt,
        table = relation(s.relation),
        columns = []
      for (const element of s.tableElts ?? []) {
        if (element.ColumnDef) {
          const d = element.ColumnDef,
            name = lower(d.colname)
          columns.push({ name, notNull: (d.constraints ?? []).some((x) => ['CONSTR_NOTNULL', 'CONSTR_PRIMARY'].includes(x.Constraint?.contype)) })
          for (const x of d.constraints ?? []) constraintEffects(table, x.Constraint, name, effects, where)
        } else if (element.Constraint) {
          constraintEffects(table, element.Constraint, null, effects, where)
          if (element.Constraint.contype === 'CONSTR_PRIMARY')
            for (const key of element.Constraint.keys ?? []) {
              const column = columns.find((c) => c.name === sval(key))
              if (column) column.notNull = true
            }
        }
      }
      effects.push({ op: 'CREATE_TABLE', table, columns: s.partbound || s.inhRelations?.length ? null : columns, ...where })
    } else if (node.CreateTableAsStmt) effects.push({ op: 'CREATE_TABLE', table: relation(node.CreateTableAsStmt.into?.rel), columns: null, ...where })
    else if (node.ViewStmt) effects.push({ op: 'CREATE_TABLE', table: relation(node.ViewStmt.view), columns: null, ...where })
    else if (node.AlterTableStmt) {
      const table = relation(node.AlterTableStmt.relation)
      for (const cmd of node.AlterTableStmt.cmds ?? []) {
        const c = cmd.AlterTableCmd
        if (!c) continue
        if (c.subtype === 'AT_AddColumn') {
          const d = c.def?.ColumnDef,
            name = lower(d?.colname)
          effects.push({ op: 'ADD_COLUMN', table, column: name, ...where })
          for (const x of d?.constraints ?? []) constraintEffects(table, x.Constraint, name, effects, where)
        } else if (c.subtype === 'AT_AddConstraint') constraintEffects(table, c.def?.Constraint, null, effects, where)
        else if (c.subtype === 'AT_DropNotNull') effects.push({ op: 'DROP_NOT_NULL', table, column: lower(c.name), ...where })
        else if (c.subtype === 'AT_SetNotNull') effects.push({ op: 'SET_NOT_NULL', table, column: lower(c.name), ...where })
      }
    } else if (node.IndexStmt) {
      const s = node.IndexStmt,
        table = relation(s.relation),
        parts = (s.indexParams ?? []).map((p) => p.IndexElem),
        plain = parts.every((p) => p?.name && !p.expr),
        columns = plain ? parts.map((p) => lower(p.name)) : null,
        name = s.idxname ? lower(s.idxname) : null
      effects.push({ op: 'INDEX', table, columns, method: lower(s.accessMethod || 'btree'), partial: !!s.whereClause, name, ...where })
      if (s.unique && plain && !s.whereClause) effects.push({ op: 'UNIQUE', table, columns, name, ...where })
      if (name) effects.push({ op: 'NAMED', table, name, unique: !!s.unique, ...where })
    } else if (node.RenameStmt) {
      const s = node.RenameStmt
      if (s.renameType === 'OBJECT_TABLE' || s.renameType === 'OBJECT_VIEW')
        effects.push({ op: 'CREATE_TABLE', table: relationKey(s.relation?.schemaname, s.newname), columns: null, renamed: true, ...where })
      else if (s.renameType === 'OBJECT_COLUMN') effects.push({ op: 'ADD_COLUMN', table: relation(s.relation), column: lower(s.newname), renamed: true, ...where })
      else if (s.newname) effects.push({ op: 'NAMED', table: relation(s.relation), name: lower(s.newname), renamed: true, ...where })
    } else if (node.DoStmt || node.CreateFunctionStmt) opaque.push({ text: lower(JSON.stringify(node)), ...where })
  })
  return { effects, opaque }
}
const DDL_LITERAL = /^\s*(create|alter)\s/i
function embeddedDefinitions(node) {
  const out = []
  const visit = (n) => {
    if (!n || typeof n !== 'object') return
    if (typeof n.sval === 'string') {
      if (DDL_LITERAL.test(n.sval)) out.push(n.sval)
      for (const m of n.sval.matchAll(/'((?:''|[^'])*)'/g)) {
        const literal = m[1].replaceAll("''", "'")
        if (DDL_LITERAL.test(literal)) out.push(literal)
      }
      for (const m of n.sval.matchAll(/\$([a-z_0-9]*)\$([\s\S]*?)\$\1\$/gi)) if (DDL_LITERAL.test(m[2])) out.push(m[2])
      // Static DDL statements of a procedural body, each from its keyword to the terminating semicolon.
      for (const m of n.sval.matchAll(/\b(?:create|alter)\s+(?:unique\s+index|index|table)\b[^;]*;/gi)) out.push(m[0])
    }
    for (const v of Object.values(n)) visit(v)
  }
  visit(node)
  return out
}
/** Parses a SQL source plus every DDL statement it embeds (generator rows, EXECUTE inputs, procedural bodies). */
export async function collectDefinitionEffects(parse, text, at, depth = 0) {
  const parsed = await parse(text)
  if (!parsed.ok) {
    if (depth === 0) throw new Error('Unparseable definition source ' + at.path + ': ' + parsed.message)
    return { effects: [], opaque: [] }
  }
  const own = sqlDefinitionEffects(parsed.statements, at)
  if (depth >= 2) return own
  for (const [index, statement] of parsed.statements.entries())
    for (const literal of embeddedDefinitions(statement)) {
      const inner = await collectDefinitionEffects(parse, literal, at, depth + 1)
      own.effects.push(...inner.effects.map((e) => ({ ...e, statement: index, embedded: true })))
      own.opaque.push(...inner.opaque)
    }
  return own
}
const foreignTuple = (columns, foreign) => columns.map((c, i) => lower(c) + '>' + lower(foreign[i])).sort().join(',')
function schemaOf(effects) {
  const of = (op, table) => effects.filter((e) => e.op === op && e.table === table)
  const primaryOf = (table) => effects.find((e) => e.op === 'UNIQUE' && e.primary && e.table === table)?.columns ?? null
  return {
    table: (t) => effects.find((e) => e.op === 'CREATE_TABLE' && e.table === t) ?? null,
    column: (t, c) => effects.find((e) => (e.op === 'CREATE_TABLE' && e.table === t && (e.columns === null || e.columns.some((x) => x.name === c))) || (e.op === 'ADD_COLUMN' && e.table === t && e.column === c)) ?? null,
    required: (t, c) => effects.find((e) => (e.op === 'CREATE_TABLE' && e.table === t && e.columns?.some((x) => x.name === c && x.notNull)) || (e.op === 'SET_NOT_NULL' && e.table === t && e.column === c)) ?? null,
    relaxed: (t, c) => effects.find((e) => (e.op === 'DROP_NOT_NULL' && e.table === t && e.column === c) || (e.op === 'CREATE_TABLE' && e.table === t && e.columns?.some((x) => x.name === c && !x.notNull))) ?? null,
    dropsNotNull: (t, c) => effects.find((e) => e.op === 'DROP_NOT_NULL' && e.table === t && e.column === c) ?? null,
    unique: (t, columns, name) => of('UNIQUE', t).find((e) => setKey(e.columns) === setKey(columns) || (name && e.name === lower(name))) ?? null,
    fk: (t, fk) =>
      of('FK', t).find((e) => {
        if (fk.name && e.name === truncateName(fk.name)) return true
        if (e.foreignTable !== relationKey(fk.foreignSchema, fk.foreignTable) || e.columns.length !== fk.columns.length) return false
        const foreign = e.foreignColumns ?? primaryOf(e.foreignTable)
        return foreign === null || foreignTuple(e.columns, foreign) === foreignTuple(fk.columns, fk.foreignColumns)
      }) ?? null,
    index: (t, index) =>
      of('INDEX', t).find((e) =>
        index.plain ? e.columns && !e.partial && e.method === lower(index.method) && index.columns.every((c, i) => e.columns[i] === lower(c)) : e.name === truncateName(index.name),
      ) ?? null,
    named: (t, name) => of('NAMED', t).find((e) => e.name === truncateName(name)) ?? null,
    check: (t, name) => of('CHECK', t).find((e) => e.name === truncateName(name)) ?? null,
  }
}
/** Deterministic expected residual from the publication ORM declarations and the classified DDL sources. */
export function deriveConvergenceResidual({ declared, prefix, outside, django }) {
  const P = schemaOf(prefix.effects),
    O = outside.map((source) => ({ class: source.class, schema: schemaOf(source.effects) }))
  const opaque = [...prefix.opaque.map((o) => o.text), ...django.texts.map(lower)]
  const prefixText = lower(prefix.texts.join('\n'))
  const djangoTables = new Set(django.tables.map(lower)),
    djangoColumns = new Set(django.columns.map(([t, c]) => lower(t) + '.' + lower(c)))
  const opaqueAll = (...words) => opaque.some((x) => words.every((w) => mentions(x, w)))
  const D = {
    unique: (b, cols) => django.uniques.some(([t, c]) => lower(t) === b && setKey(c) === setKey(cols)),
    fk: (b, cols) => django.foreignKeys.some(([t, c]) => lower(t) === b && setKey(c) === setKey(cols)),
    index: (b, index) =>
      [...django.indexes, ...django.uniques.map(([t, c]) => [t, c, null])].some(
        ([t, c, n]) => lower(t) === b && ((n && truncateName(n) === truncateName(index.name)) || (index.plain && c && index.columns.every((x, i) => lower(c[i]) === lower(x)))),
      ),
    check: (b, name) => django.checks.some(([t, n]) => lower(t) === b && n && truncateName(n) === truncateName(name)),
  }
  // EXECUTE format(...) generators: a template whose key list has the declared arity, each entry either the
  // declared column or a placeholder that a literal row naming this relation supplies.
  const dynamic = (b, columns, phrase, leading = false) =>
    opaque.some((x) => {
      if (!x.includes("'" + b + "'")) return false
      const groups = [...x.matchAll(/\[[^[\]]*\]|\([^()]*\)/g)].map((m) => m[0]).filter((g) => g.includes("'" + b + "'"))
      const templates = [...x.matchAll(/'((?:''|[^'])*)'/g)].map((m) => m[1]).filter((t) => t.includes('%'))
      const wanted = columns.map(lower)
      return templates.some((t) =>
        [...t.matchAll(new RegExp(phrase.source + '[^(]*\\(([^)]*)\\)', 'g'))].some((m) => {
          let entries = m[m.length - 1].split(',').map((e) => e.trim().replace(/"/g, ''))
          if (leading && entries.length > wanted.length) entries = entries.slice(0, wanted.length)
          if (entries.length !== wanted.length) return false
          if (leading && !entries.every((e, i) => /^%[is]$/.test(e) || e === wanted[i])) return false
          const rest = wanted.filter((c) => !entries.includes(c)),
            holes = entries.filter((e) => /^%[is]$/.test(e))
          return rest.length === holes.length && entries.every((e) => holes.includes(e) || wanted.includes(e)) && rest.every((c) => groups.some((g) => g.includes("'" + c + "'")))
        }),
      )
    })
  const provenance = (query) => {
    for (const source of O) {
      const e = query(source.schema)
      if (e) return { class: source.class, path: e.path, sha256: e.sha256, statement: e.statement, journaled: e.journaled ?? null }
    }
    return null
  }
  const entries = []
  const add = (kind, table, column, name, p) => {
    if (p) entries.push({ key: [kind, table.label, column ?? '', name ?? ''].join('|'), kind, table: table.label, column: column ?? null, name: name || null, provenance: p })
  }
  for (const table of declared) {
    const t = relationKey(table.schema, table.name),
      b = bare(t)
    const origin = P.table(t) ? 'SQL' : djangoTables.has(b) ? 'DJANGO' : opaque.some((x) => mentions(x, b) && /create\s+table/.test(x)) ? 'OPAQUE' : null
    if (!origin) {
      add('TABLE_ABSENT', table, null, null, provenance((s) => s.table(t)))
      continue
    }
    // A relation built only by procedural or dynamic SQL has no statically known shape: nothing on it is expected absent.
    if (origin === 'OPAQUE') continue
    const present = new Set()
    for (const column of table.columns) {
      const c = lower(column.name)
      if (P.column(t, c) || djangoColumns.has(b + '.' + c) || opaqueAll(b, c)) present.add(c)
      else if (!column.extension) add('MISSING_COLUMN', table, column.name, null, provenance((s) => s.column(t, c)))
    }
    for (const column of table.columns) {
      const c = lower(column.name)
      if (!present.has(c) || column.notNull || column.hasDefault || column.clientFilled || column.generated) continue
      if (column.defaultSql === null && column.notNullIn > 0 && column.notNullIn < table.variantCount) continue
      if (!P.required(t, c) || P.dropsNotNull(t, c) || opaque.some((x) => mentions(x, b) && mentions(x, c) && /drop\s+not\s+null/.test(x))) continue
      add('NULLABLE_DECLARED_BUT_REQUIRED', table, column.name, null, provenance((s) => s.relaxed(t, c)))
    }
    const keys = new Set()
    for (const key of table.uniqueKeys) {
      const id = setKey(key.columns),
        n = uniqueName(key.origin)
      if (keys.has(id)) continue
      keys.add(id)
      if (P.unique(t, key.columns) || D.unique(b, key.columns) || (n && (mentions(prefixText, n) || opaqueAll(n))) || dynamic(b, key.columns, /(?:create\s+unique\s+index|\bunique)/)) continue
      add('UNIQUE_ABSENT', table, key.columns.join(','), n, provenance((s) => s.unique(t, key.columns, n)))
    }
    for (const fk of table.foreignKeys) {
      if (P.fk(t, { ...fk, name: null }) || D.fk(b, fk.columns) || mentions(prefixText, fk.name) || opaqueAll(fk.name) || dynamic(b, fk.columns, /foreign\s+key/)) continue
      add('FK_ABSENT', table, fk.columns.join(','), fk.name, provenance((s) => s.fk(t, fk)))
    }
    for (const index of table.indexes) {
      if (index.unique && index.plain) continue
      if (P.index(t, index) || D.index(b, index) || (!index.plain && (mentions(prefixText, index.name) || opaqueAll(index.name))) || (index.plain && dynamic(b, index.columns, /create\s+(?:unique\s+)?index/, true))) continue
      add('INDEX_ABSENT', table, index.columns.join(',') || index.name, index.name, provenance((s) => s.index(t, index) ?? s.named(t, index.name)))
    }
    for (const check of table.checks) {
      if (P.check(t, check.name) || D.check(b, check.name) || mentions(prefixText, check.name) || opaqueAll(check.name)) continue
      add('CHECK_ABSENT', table, null, check.name, provenance((s) => s.check(t, check.name)))
    }
  }
  entries.sort((a, b) => a.key.localeCompare(b.key))
  return entries
}
export function partitionConvergenceFindings(residualKeys, findings, { requireAll }) {
  const expected = new Set(residualKeys)
  const residual = [],
    protocol = []
  for (const f of findings) (expected.has(convergenceFindingKey(f)) ? residual : protocol).push(f)
  const observed = new Set(residual.map(convergenceFindingKey))
  const missing = [...expected].filter((k) => !observed.has(k)).sort()
  if (requireAll && missing.length) throw new Error('Expected source-derived residual finding absent: ' + missing.slice(0, 10).join('; '))
  return { residual, protocol, missing }
}
/** Database-effective Django migration census (Python AST; no Django import, no database). */
export const DJANGO_DDL_CENSUS_PY = String.raw`
import ast, json, os, sys
root = sys.argv[1]
state_only = set()
core = os.path.join(root, 'core')
for module in sorted(os.listdir(core)) if os.path.isdir(core) else []:
    if module.startswith('migration_') and module.endswith('.py'):
        with open(os.path.join(core, module), 'rb') as handle:
            for node in ast.parse(handle.read()).body:
                if isinstance(node, ast.ClassDef):
                    for item in node.body:
                        if isinstance(item, ast.FunctionDef) and item.name == 'database_forwards':
                            body = [b for b in item.body if not (isinstance(b, ast.Expr) and isinstance(b.value, ast.Constant))]
                            if len(body) == 1 and isinstance(body[0], ast.Return) and body[0].value is None:
                                state_only.add(node.name)
models, fields = {}, {}
tables, columns, uniques, fks, indexes, checks, texts, files = set(), set(), set(), set(), set(), set(), [], []
def strings(node):
    return [n.value for n in ast.walk(node) if isinstance(n, ast.Constant) and isinstance(n.value, str)]
def kw(call, name):
    return next((k.value for k in getattr(call, 'keywords', []) if k.arg == name), None)
def lit(node):
    try:
        return ast.literal_eval(node) if node is not None else None
    except Exception:
        return None
def callee(call):
    f = call.func
    return f.attr if isinstance(f, ast.Attribute) else f.id if isinstance(f, ast.Name) else ''
def table_of(app, model):
    return models.get((app, model.lower()), app + '_' + model.lower())
def column_of(app, model, field):
    return fields.get((app, model.lower(), field), field)
def field_facts(app, model, name, call, effective):
    kind = callee(call) if isinstance(call, ast.Call) else ''
    relation = kind in ('ForeignKey', 'OneToOneField')
    column = lit(kw(call, 'db_column')) or (name + '_id' if relation else name)
    fields[(app, model.lower(), name)] = column
    if not effective:
        return
    table = table_of(app, model)
    columns.add((table, column))
    if lit(kw(call, 'primary_key')) is True or lit(kw(call, 'unique')) is True or kind == 'OneToOneField':
        uniques.add((table, (column,)))
    if relation and lit(kw(call, 'db_constraint')) is not False:
        fks.add((table, (column,)))
    if (relation and lit(kw(call, 'db_index')) is not False) or lit(kw(call, 'db_index')) is True:
        indexes.add((table, (column,), None))
def meta_facts(app, model, node):
    if not isinstance(node, ast.Call):
        return
    table = table_of(app, model)
    name = lit(kw(node, 'name'))
    cols = tuple(column_of(app, model, f.lstrip('-')) for f in (lit(kw(node, 'fields')) or []) if isinstance(f, str))
    kind = callee(node)
    if kind == 'CheckConstraint':
        checks.add((table, name))
    elif kind == 'UniqueConstraint':
        if kw(node, 'condition') is None and cols:
            uniques.add((table, cols))
        indexes.add((table, cols or None, name))
    else:
        indexes.add((table, cols or None, name))
        if 'Unique' in kind and cols:
            uniques.add((table, cols))
def create_model(app, call, effective):
    name = lit(kw(call, 'name')) or (lit(call.args[0]) if call.args else None)
    if not isinstance(name, str):
        return
    options, opts = kw(call, 'options'), {}
    if isinstance(options, ast.Dict):
        for key, value in zip(options.keys, options.values):
            if isinstance(key, ast.Constant):
                opts[key.value] = value
    table = lit(opts.get('db_table')) or app + '_' + name.lower()
    models[(app, name.lower())] = table
    effective = effective and lit(opts.get('managed')) is not False
    if effective:
        tables.add(table)
    declared, has_primary = kw(call, 'fields'), False
    for item in declared.elts if isinstance(declared, (ast.List, ast.Tuple)) else []:
        if isinstance(item, ast.Tuple) and len(item.elts) == 2 and isinstance(item.elts[0], ast.Constant):
            field_facts(app, name, item.elts[0].value, item.elts[1], effective)
            has_primary = has_primary or lit(kw(item.elts[1], 'primary_key')) is True
    if not effective:
        return
    if not has_primary:
        columns.add((table, 'id'))
        uniques.add((table, ('id',)))
    for together in ('unique_together', 'index_together'):
        value = lit(opts.get(together))
        if value:
            for group in ([value] if all(isinstance(v, str) for v in value) else value):
                cols = tuple(column_of(app, name, f) for f in group)
                (uniques.add((table, cols)) if together == 'unique_together' else indexes.add((table, cols, None)))
    for key in ('indexes', 'constraints'):
        value = opts.get(key)
        for node in value.elts if isinstance(value, (ast.List, ast.Tuple)) else []:
            meta_facts(app, name, node)
def walk(app, operations, effective):
    for call in operations:
        if not isinstance(call, ast.Call):
            if effective:
                texts.extend(strings(call))
            continue
        name = callee(call)
        model = lit(kw(call, 'model_name'))
        if name == 'SeparateDatabaseAndState':
            for key, flag in (('state_operations', False), ('database_operations', True)):
                value = kw(call, key)
                if isinstance(value, (ast.List, ast.Tuple)):
                    walk(app, value.elts, effective and flag)
                elif value is not None and effective and flag:
                    texts.extend(strings(value))
        elif name == 'CreateModel':
            create_model(app, call, effective)
        elif name in state_only:
            listed = kw(call, 'fields')
            for item in listed.elts if isinstance(listed, (ast.List, ast.Tuple)) else []:
                if isinstance(item, ast.Tuple) and len(item.elts) == 2 and isinstance(item.elts[0], ast.Constant) and isinstance(model, str):
                    field_facts(app, model, item.elts[0].value, item.elts[1], False)
        elif name in ('AddField', 'AddFieldIfNotExists', 'AlterField') and isinstance(model, str):
            field = lit(kw(call, 'name'))
            if isinstance(field, str):
                field_facts(app, model, field, kw(call, 'field'), effective)
        elif name in ('AddIndex', 'AddConstraint') and isinstance(model, str):
            if effective:
                meta_facts(app, model, kw(call, 'index') or kw(call, 'constraint'))
        elif name == 'AlterUniqueTogether':
            target = lit(kw(call, 'name'))
            if effective and isinstance(target, str):
                for group in lit(kw(call, 'unique_together')) or []:
                    uniques.add((table_of(app, target), tuple(column_of(app, target, f) for f in group)))
        elif name == 'RenameField' and isinstance(model, str):
            new = lit(kw(call, 'new_name'))
            if effective and isinstance(new, str):
                columns.add((table_of(app, model), column_of(app, model, new)))
        elif name == 'AlterModelTable':
            target, table = lit(kw(call, 'name')), lit(kw(call, 'table'))
            if isinstance(target, str) and isinstance(table, str):
                models[(app, target.lower())] = table
                if effective:
                    tables.add(table)
        elif effective:
            if isinstance(model, str):
                for s in strings(call):
                    columns.add((table_of(app, model), s))
            texts.extend(strings(call))
for app in sorted(os.listdir(root)):
    directory = os.path.join(root, app, 'migrations')
    if not os.path.isdir(directory):
        continue
    for file in sorted(f for f in os.listdir(directory) if f.endswith('.py') and f != '__init__.py'):
        path = os.path.join(directory, file)
        with open(path, 'rb') as handle:
            tree = ast.parse(handle.read())
        files.append(os.path.relpath(path, root))
        for node in tree.body:
            if isinstance(node, (ast.Assign, ast.AnnAssign, ast.FunctionDef)):
                texts.extend(strings(node))
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef) and node.name == 'Migration':
                for statement in node.body:
                    if isinstance(statement, ast.Assign) and any(getattr(t, 'id', '') == 'operations' for t in statement.targets):
                        if isinstance(statement.value, (ast.List, ast.Tuple)):
                            walk(app, statement.value.elts, True)
                        else:
                            texts.extend(strings(statement.value))
json.dump({'version': 'UE_DJANGO_EFFECTIVE_DDL_CENSUS/1', 'stateOnlyOperations': sorted(state_only), 'files': files,
    'tables': sorted(tables), 'columns': sorted([list(c) for c in columns]),
    'uniques': sorted([[t, list(c)] for t, c in uniques]), 'foreignKeys': sorted([[t, list(c)] for t, c in fks]),
    'indexes': sorted([[t, list(c) if c else None, n] for t, c, n in indexes], key=json.dumps),
    'checks': sorted([[t, n] for t, n in checks], key=json.dumps), 'texts': texts}, sys.stdout, sort_keys=True)
`
/** Reads the classified DDL sources (prefix from the checkout that built the database; outside from the
 * declaration publication) and derives the expected residual for the published ORM declarations. */
export async function deriveAdditionalConvergenceResidual(repoRoot, contract, declared, reader) {
  const publication = contract.declarationPublication
  assert.match(publication ?? '', /^[a-f0-9]{40}$/)
  const { parseSql } = publishedDependencyExports(await import(pathToFileURL(path.join(repoRoot, 'apps/union-eyes/scripts/lib/sql-census/parse.ts'))), ['parseSql'])
  const prefix = { effects: [], opaque: [], texts: [] },
    later = { class: 'LATER_PUBLICATION_MIGRATION', effects: [] },
    canonical = { class: 'PUBLICATION_CANONICAL_INSTALLER', effects: [] },
    inputs = { prefix: [], later: [] }
  const load = async (target, file, bytes, extra = {}) => {
    const at = { path: file, sha256: sha(bytes), ...extra },
      text = bytes.toString('utf8'),
      r = await collectDefinitionEffects(parseSql, text, at)
    target.effects.push(...r.effects)
    if (target.opaque) target.opaque.push(...r.opaque)
    if (target.texts) target.texts.push(text)
    return { path: file, sha256: at.sha256 }
  }
  for (const surface of HISTORICAL_PREFIX_SURFACES) {
    const journal = (ref) => (JSON.parse(reader.read(ref, surface.directory + '/meta/_journal.json')).entries ?? []).map((e) => e.tag)
    const current = journal(HISTORICAL_WORKTREE)
    for (const tag of current.slice(0, current.indexOf(surface.through) + 1)) {
      const file = surface.directory + '/' + tag + '.sql'
      inputs.prefix.push(await load(prefix, file, reader.read(HISTORICAL_WORKTREE, file)))
    }
    const journaled = new Set(journal(publication))
    for (const name of reader.list(publication, surface.directory).filter((n) => /^\d{4}_[a-z0-9_]+\.sql$/.test(n) && !n.endsWith('.rollback.sql') && n.slice(0, -4) > surface.through).sort()) {
      const file = surface.directory + '/' + name
      inputs.later.push(await load(later, file, reader.read(publication, file), { journaled: journaled.has(name.slice(0, -4)) }))
    }
  }
  for (const file of contract.prefix.bootstrapInputs) inputs.prefix.push(await load(prefix, file, reader.read(HISTORICAL_WORKTREE, file)))
  const planPath = 'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json',
    planBytes = reader.read(publication, planPath)
  assert.ok(planBytes, 'Publication canonical installer plan absent')
  for (const [index, statement] of JSON.parse(planBytes).statements.entries()) {
    const r = await collectDefinitionEffects(parseSql, statement.sql, { path: planPath + '#statements/' + index, sha256: sha(statement.sql) })
    canonical.effects.push(...r.effects)
  }
  const census = spawnSync('python3', ['-c', DJANGO_DDL_CENSUS_PY, path.join(repoRoot, 'apps/union-eyes/backend')], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
  assert.equal(census.status, 0, 'Django migration census failed: ' + census.stderr)
  const django = JSON.parse(census.stdout)
  assert.equal(django.version, 'UE_DJANGO_EFFECTIVE_DDL_CENSUS/1')
  for (const [index, text] of django.texts.entries())
    if (/\b(create|alter)\s/i.test(text)) {
      const r = await collectDefinitionEffects(parseSql, text, { path: 'django-effective-sql#' + index, sha256: sha(text) }, 1)
      prefix.effects.push(...r.effects)
      prefix.opaque.push(...r.opaque)
    }
  const entries = deriveConvergenceResidual({ declared, prefix, outside: [later, canonical], django })
  return freeze({
    version: CONVERGENCE_RESIDUAL_VERSION,
    declarationPublication: publication,
    declaredDigest: additionalDigest(declared),
    entries,
    digest: additionalDigest(entries),
    sources: {
      prefix: { files: inputs.prefix.length, digest: additionalDigest(inputs.prefix) },
      later: inputs.later,
      canonicalInstaller: { path: planPath, sha256: sha(planBytes) },
      django: { files: django.files.length, digest: additionalDigest(django.files), stateOnlyOperations: django.stateOnlyOperations, census: sha(census.stdout) },
    },
  })
}
