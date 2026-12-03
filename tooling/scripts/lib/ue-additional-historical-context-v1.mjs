import{publishedDependencyExports}from'./ue-historical-module-namespace.mjs';
/** Source-owned additional protocol profiles. Expected objects are never read from a validation target. */
import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';import{createHash,randomUUID}from'node:crypto';import{pathToFileURL,fileURLToPath}from'node:url';import{execFileSync,spawnSync}from'node:child_process';import{createRequire}from'node:module';
const sha=b=>createHash('sha256').update(b).digest('hex'),stable=v=>Array.isArray(v)?v.map(stable):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])])):v;
export const additionalDigest=v=>sha(JSON.stringify(stable(v)));
export const ADDITIONAL_PROFILE_VERSION='UE_INDEPENDENT_ADDITIONAL_HISTORICAL_PROFILE/1';
export const ADDITIONAL_BINDING_VERSION='UE_ADDITIONAL_HISTORICAL_CASE_BINDING/1';
const DEFINITION_SHA='bb0eec8eb64180c266439605ba062b492bf2e2741f70b1e97a21a313c8e1267d';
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
 const files=new Map();for(const rows of Object.values(d.programs))for(const file of rows){assert.ok(safeName(file.path));const bytes=fs.readFileSync(path.join(repoRoot,file.path));assert.equal(sha(bytes),file.sha256,'Released SQL bytes changed: '+file.path);files.set(file.path,bytes.toString())}
 const released=files.get(d.acceptedDescriptorSource.path);const readProfiles=name=>{const matches=[...released.matchAll(new RegExp('\\b'+name+" jsonb:='((?:''|[^'])*)'::jsonb;",'g'))];assert.equal(matches.length,1);return JSON.parse(matches[0][1].replaceAll("''","'"))};const after=readProfiles('profiles'),accepted=readProfiles('accepted_profiles');assert.equal(after.length,3);assert.equal(accepted.length,6);assert.equal(new Set(after.map(r=>r.signature)).size,3);for(const row of after)assert.equal(accepted.filter(x=>x.signature===row.signature).length,2,'Released accepted body set must remain exact');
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
 if(artifact.profileId==='LEGACY_0103_0077_CONVERGENCE_CA194_DECLARATIONS'){
  const phase=id=>{const p=artifact.phases.find(p=>p.id===id);assert.ok(p?.convergenceSource,'Complete independently measured source phase required: '+id);const m=p.convergenceSource;assert.equal(m.publication,spec.declarationPublication);assert.deepEqual(m.sourceGraph,artifact.declarationGraph);return m};
  const before=phase('BASELINE'),integrity=phase('INTEGRITY_OPEN'),shape=phase('SHAPE_OPEN'),after=phase('REAPPLIED');assert.equal(before.strictCount,0);assert.equal(after.strictCount,0);assert.deepEqual(after.counts,before.counts);for(const[k,n]of Object.entries({FK_ABSENT:293,INDEX_ABSENT:792,CHECK_ABSENT:36,NOT_NULL_ABSENT:294}))assert.equal(integrity.counts[k],n);const open=shape.strictCounts;assert.ok((open.MISSING_COLUMN??0)>2000);assert.equal(open.TABLE_ABSENT,14);assert.ok((open.UNIQUE_ABSENT??0)>80);assert.ok((open.NO_DB_DEFAULT??0)>700);assert.equal(open.NARROWER_PHYSICAL,undefined);assert.equal(open.ENUM_MEMBER_ABSENT,undefined);
 }
 if(artifact.profileId==='LEGACY_0103_0077_P0061_C0052'){
  const m=artifact.phases.find(p=>p.id==='DECLARED_REAPPLIED')?.declaredOracleSource;assert.ok(m,'Independent published declared-manifest assessment required');assert.equal(m.publication,spec.declarationPublication);assert.deepEqual(m.sourceGraph,artifact.declarationGraph);assert.equal(m.financeFeatureQualification,false);assert.deepEqual(m.skipped,[]);assert.ok(m.wanted>60);assert.equal(m.diffs.length,m.wanted);assert.equal(m.gateDiffs.length,m.wantedRls);assert.ok(m.diffs.every(d=>d.kind==='MISSING'&&/^union_eyes_(runtime|system) (SELECT|INSERT|UPDATE|DELETE) on /.test(d.text)));
 }
 return true;
}
/** Authoring only; its caller is the guarded SOURCE controller, never an admission-target client. */
export function createAdditionalSourceProfile(source,programme,{profileId,sourceCompiler,basePreimage,phases,declarationGraph=null,fixtureProofs=[]}){assert.ok(definitions.has(source)&&programmes.has(programme));assert.ok(source.definition.profiles[profileId]);assert.equal(sourceCompiler.role,'INDEPENDENT_SOURCE_COMPILER');assert.match(sourceCompiler.containerId,/^[a-f0-9]{64}$/);assert.equal(sourceCompiler.applicationReady,false);assert.match(basePreimage.sha256,/^[a-f0-9]{64}$/);const expected=source.definition.profiles[profileId].phases.map(r=>r.id);assert.deepEqual(phases.map(p=>p.id),expected);for(const phase of phases){assert.ok(Array.isArray(phase.catalogue)&&phase.catalogue.length);phase.comments=normalizeProtocolComments(phase.comments);phase.catalogueDigest=additionalDigest(phase.catalogue);phase.commentDigest=additionalDigest(phase.comments);if(profileId.startsWith('CANONICAL_'))assertReleasedCapacityDescriptors(source,phase.capacityDescriptors,phase.id)}
 const artifact={version:ADDITIONAL_PROFILE_VERSION,definitionSha256:source.definitionSha256,profileId,sourceCompiler,basePreimage,commentProgramme:programme,declarationGraph,fixtureProofs,phases,caseKeys:source.definition.cases.filter(c=>c.profile===profileId).map(c=>c.caseKeySha256),applicationReady:false,admissionTargetObservationsUsed:false,original54ScopeUnchanged:true};assertAdditionalProfileSourceFacets(source,artifact);return freeze(artifact);}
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
  const receipt=(await client.query('SELECT contract_version,source_digest,catalog_digest FROM public.ue_v2_bootstrap_receipt WHERE singleton=true')).rows;
  assert.deepEqual(receipt,baseline.receipt,'Genuine qualified baseline receipt must be retained');
  const observed=await preimage.observeHistoricalProtocolCatalogue(client,catalogueProgramme);
  assert.equal(additionalDigest(observed),baseline.catalogueDigest,'Complete independent managed canonical predecessor differs');
  const minimum=baseline.minimumInstaller;assert.equal(minimum.source.version,'UE_EXACT_PUBLISHED_MINIMUM_ASSERTION_SELECTION/1');assert.equal(minimum.source.publication,source.definition.canonicalPublication);assert.equal(minimum.queriesFromSourceNotTarget,true);assert.ok(Array.isArray(minimum.statements)&&minimum.statements.length===4);assert.ok(minimum.statements.every(sql=>typeof sql==='string'&&sql.startsWith('DO ')));
  const credentials=privateReference(binding.installerCredential);const url=new URL(credentials.connectionString);assert.equal(url.hostname,'127.0.0.1');assert.equal(Number(url.port),binding.port);assert.equal(decodeURIComponent(url.pathname.slice(1)),binding.database);assert.equal(decodeURIComponent(url.username),'ue_v2_fixture_installer');assert.ok(url.password&&!url.search&&!url.hash);
  const {Client}=createRequire(path.join(repoRoot,'package.json'))('pg');installerClient=new Client({connectionString:url.toString()});await installerClient.connect();
  try{await installerClient.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;SET LOCAL ROLE ue_v2_owner');try{for(const sql of minimum.statements)await installerClient.query(sql)}finally{await installerClient.query('ROLLBACK')}}catch(error){await installerClient.end();throw error}
 }
 try{
 const first=profile.artifact.phases[0];
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try {
  await client.query('SET LOCAL search_path=pg_catalog,public');
  assert.equal(additionalDigest(await preimage.observeHistoricalProtocolCatalogue(client,catalogueProgramme)),first.catalogueDigest,'Initial profile catalogue differs');
  assert.equal(compareProtocolComments(first.comments,await observeProtocolComments(client,commentProgramme)).length,0,'Initial independent source comments differ');
 } finally {await client.query('ROLLBACK')}
 const context=freeze({mode:'SOURCE_QUALIFIED_ADDITIONAL_HISTORICAL_PROTOCOL',profileId:binding.profileId,caseKeys:[...binding.caseKeys],applicationReady:false});
 contexts.set(context,{source,profile,binding,client,installerClient,repoRoot,catalogueProgramme,commentProgramme,preimage});return context;
 }catch(error){if(installerClient)await installerClient.end().catch(()=>{});throw error}
}
export function assertAdditionalCaseContext(context,file,fullName,client){const value=contexts.get(context);assert.ok(value,'Opaque issued historical context required');assert.equal(value.client,client,'Historical context belongs to another client');const key=sha(file+'\0'+fullName);assert.ok(context.caseKeys.includes(key),'Exact historical case identity not authorized');const spec=value.source.definition.cases.find(c=>c.caseKeySha256===key);assert.ok(spec&&spec.profile===context.profileId);return{...value,spec}}
export async function verifyAdditionalCasePhase(context,file,fullName,client,stage){
 const value=assertAdditionalCaseContext(context,file,fullName,client);assert.ok(['before','after'].includes(stage));const name=stage==='before'?value.spec.beforePhase:value.spec.afterPhase;const phase=value.profile.artifact.phases.find(p=>p.id===name);assert.ok(phase);
 await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 try{await client.query('SET LOCAL search_path=pg_catalog,public');const catalogue=await value.preimage.observeHistoricalProtocolCatalogue(client,value.catalogueProgramme),comments=await observeProtocolComments(client,value.commentProgramme);assert.equal(additionalDigest(catalogue),phase.catalogueDigest,'Independent historical source phase catalogue differs');const differences=compareProtocolComments(phase.comments,comments);assert.equal(differences.length,0,'Independent historical source comments differ: '+differences.map(r=>r.identity).join(';'));return{caseKeySha256:value.spec.caseKeySha256,stage,phase:name,qualified:true,applicationReady:false}}
 finally{await client.query('ROLLBACK')}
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
 if(purpose==='convergence')assert.equal(value.spec.profile,'LEGACY_0103_0077_CONVERGENCE_CA194_DECLARATIONS');else assert.equal(value.spec.profile,'LEGACY_0103_0077_P0061_C0052');
 const graphReference=value.profile.artifact.declarationGraph;assert.ok(graphReference&&path.isAbsolute(graphReference.path));const graphBytes=fs.readFileSync(graphReference.path);assert.equal(sha(graphBytes),graphReference.sha256);const graph=JSON.parse(graphBytes);assert.equal(graph.publication,definition.declarationPublication);assert.equal(graph.sourceGraphClosed,true);
 const input=name=>{const rows=value.profile.artifact.sourceCompiler.codeInputs.filter(r=>path.basename(r.path)===name);assert.equal(rows.length,1,'Exact SOURCE-used measurement programme required');assert.ok(path.isAbsolute(rows[0].path));assert.equal(sha(fs.readFileSync(rows[0].path)),rows[0].sha256);return rows[0]};
 const worker=input(purpose==='convergence'?'measure-published-declarations.mjs':'assess-published-declared-relations.mjs'),register=input('register-published-source-graph.mjs');
 const directory=value.binding.measurementDirectory;assert.ok(path.isAbsolute(directory));const stat=fs.lstatSync(directory);assert.ok(stat.isDirectory()&&!stat.isSymbolicLink()&&(stat.mode&0o077)===0);const out=path.join(directory,purpose+'-'+randomUUID());fs.mkdirSync(out,{mode:0o700});
 const p=client.connectionParameters;assert.equal(typeof p.password,'string');const url=new URL('postgresql://127.0.0.1');url.port=String(p.port);url.username=p.user;url.password=p.password;url.pathname='/'+p.database;
 const config={role:'QUALIFIED_VALIDATION_MEASUREMENT',applicationReady:false,trustedMeasurementInputs:value.profile.artifact.sourceCompiler.codeInputs.filter(row=>row.path.includes('/tooling/scripts/lib/ue-historical-profile-programmes/')||row.path.endsWith('/tooling/scripts/lib/ue-historical-module-namespace.mjs')),graph:graphReference,connectionString:url.toString(),outputPath:path.join(out,'OBSERVATION.json')};const configPath=path.join(out,'CONFIG.private.json');fs.writeFileSync(configPath,JSON.stringify(config),{flag:'wx',mode:0o600});const trace=path.join(out,'source-loads.jsonl');fs.writeFileSync(trace,'',{flag:'wx',mode:0o600});const repoRoot=value.repoRoot;assert.ok(path.isAbsolute(repoRoot));
 const result=spawnSync(process.execPath,['--import',register.path,'--import',path.join(repoRoot,'node_modules/tsx/dist/loader.mjs'),worker.path,configPath,sha(fs.readFileSync(configPath))],{cwd:graph.sourceRoot,env:{PATH:process.env.PATH,HOME:process.env.HOME,USER:process.env.USER,TMPDIR:process.env.TMPDIR,LANG:process.env.LANG,NODE_ENV:'test',PGOPTIONS:'-c default_transaction_read_only=on',DATABASE_URL:url.toString(),SYSTEM_DATABASE_URL:url.toString(),AUTH_DATABASE_URL:url.toString(),AUTH_SYSTEM_DATABASE_URL:url.toString(),UE_PUBLISHED_SOURCE_GRAPH:graphReference.path,UE_PUBLISHED_SOURCE_GRAPH_SHA256:graphReference.sha256,UE_PUBLISHED_SOURCE_TRACE:trace,TSX_TSCONFIG_PATH:path.join(graph.sourceRoot,'apps/union-eyes/tsconfig.json')},encoding:'utf8',timeout:120000,maxBuffer:8*1024*1024});
 fs.writeFileSync(path.join(out,'stdout.private.log'),result.stdout??'',{flag:'wx',mode:0o600});fs.writeFileSync(path.join(out,'stderr.private.log'),result.stderr??'',{flag:'wx',mode:0o600});assert.equal(result.status,0,'Published read-only measurement failed; private output retained at '+out);assert.equal(sha(fs.readFileSync(worker.path)),worker.sha256);assert.equal(sha(fs.readFileSync(register.path)),register.sha256);assert.equal(sha(fs.readFileSync(graphReference.path)),graphReference.sha256);const observed=JSON.parse(fs.readFileSync(config.outputPath));assert.equal(observed.role,'QUALIFIED_VALIDATION_MEASUREMENT');assert.equal(observed.publication,definition.declarationPublication);assert.equal(observed.applicationReady,false);assert.deepEqual(observed.sourceGraph,graphReference);return observed;
}
