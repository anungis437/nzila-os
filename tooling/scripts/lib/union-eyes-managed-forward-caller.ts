/** Existing owned CLI orchestration after its immutable baseline restore. No database/bootstrap or live endpoint is created here. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createHash,randomUUID} from 'node:crypto'
import type pg from 'pg'
import {execFileSync} from 'node:child_process'
import {nativePostgres16Image} from '../../../apps/union-eyes/scripts/bootstrap-v2/native-postgres-image'
import {inspectCatalog} from '../../../apps/union-eyes/scripts/bootstrap-v2/installer'
import {assertCurrentSourceCommitments,root as candidateSourceRoot,type V2Plan} from '../../../apps/union-eyes/scripts/bootstrap-v2/source'
import {evaluateCatalogAdmissionSnapshot} from '../../../apps/union-eyes/lib/operations/catalog-admission'
import {projectManagedPg16SourceCatalog} from './ue-managed-pg16-catalog.mjs'
import {observedLedgerNamespaceCatalog,assertObservedMetadataPreserved,type ObservedForwardBaseline} from './ue-observed-forward-baseline'
import {retainedForwardProfile,planCanonicalForwardUpgrade,type UpgradeObject} from './ue-v2-forward-upgrade'
import {executeForwardUpgrade,verifyForwardTarget,assertForwardPreimage,forwardDigest,FORWARD_EVENT_CATALOG_QUERY,FORWARD_OPERATOR_QUERY,assertForwardOperator,type ForwardUpgradeBundle} from './ue-v2-forward-upgrade-runtime'
import {runManagedDefaultPoolProof} from './ue-v2-managed-default-pool-proof.mjs'
import {CURRENT_ADMISSION_TARGET_QUERY,type CurrentAdmissionTargetIdentity} from './union-eyes-current-metadata-observation'
import {RETAINED_AUDIT_CATALOG_QUERY} from './ue-v2-retained-audit-acl'
import {prepareCanonicalManagedForwardSource,prepareCanonicalManagedForwardInitialMetadataLease,withCanonicalManagedForwardFinalMetadataRead,bindCanonicalManagedForwardSource,issueCanonicalManagedCurrentWitness,projectCanonicalCurrentAdmission,assertSourceAdmissionEnvelope,type ManagedCurrentInputs,type ManagedForwardSourceContext} from './union-eyes-current-admission-source'

interface ReviewedFile {path:string;sha256:string}
const sha=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex')
export function readManagedForwardCallerPlan(file:ReviewedFile,exportPlanDigest:string):V2Plan{
 assert(path.isAbsolute(file.path)&&fs.lstatSync(file.path).isFile(),'UE_MANAGED_CALLER_REGULAR_PLAN_REQUIRED')
 assert.match(file.sha256,/^[a-f0-9]{64}$/)
 const bytes=fs.readFileSync(file.path);assert.equal(sha(bytes),file.sha256,'UE_MANAGED_CALLER_PLAN_BYTES_CHANGED')
 const plan=JSON.parse(bytes.toString()) as V2Plan
 assert(plan.contractVersion==='2.0'&&plan.lineage==='PROSPECTIVE_UE_BOOTSTRAP_V2'&&plan.scope==='UE_OPERATIONAL'&&Array.isArray(plan.tables)&&Array.isArray(plan.statements)&&Array.isArray(plan.securityBlockers)&&plan.securityBlockers.length===0&&plan.sourceCommitments&&Object.keys(plan.sourceCommitments).length>0,'UE_MANAGED_CALLER_CURRENT_SOURCE_PLAN_REQUIRED')
 assert.equal(sha(JSON.stringify(plan)),exportPlanDigest,'UE_MANAGED_CALLER_EXPORT_PLAN_MISMATCH')
 assertCurrentSourceCommitments(plan)
 return plan
}
/** Only source inputs enter the expected preimage/target and plan; no target client is accepted. */
export async function createManagedForwardCallerBundle(baseline:Pick<ObservedForwardBaseline,'catalog'>,current:{catalogue:UpgradeObject[];dump:string;applicationSourceSha:string;sourcePlanDigest:string}):Promise<ForwardUpgradeBundle>{
 const before=[...projectManagedPg16SourceCatalog(baseline.catalog,'FINAL'),...observedLedgerNamespaceCatalog()]
 const queries:string[]=[]
 await inspectCatalog({query:async(sql:string)=>sql.includes('server_version_num')?{rows:[{version:'160012'}]}:(queries.push(sql),{rows:[]})} as unknown as pg.Client)
 queries.push(FORWARD_EVENT_CATALOG_QUERY,RETAINED_AUDIT_CATALOG_QUERY)
 const profile=await retainedForwardProfile(before,current.catalogue,current.dump,{sourceCatalogue:baseline.catalog})
 const statements=[...profile.prefix,...await planCanonicalForwardUpgrade({before,after:profile.target,dump:profile.dump}),...profile.suffix]
 return {version:1,applicationSourceSha:current.applicationSourceSha,catalogSourceSha:current.applicationSourceSha,sourcePlanDigest:current.sourcePlanDigest,catalogQueries:queries,before,target:profile.target,statements}
}
export interface OwnedManagedForwardFixture {id:string;name:string;owner:string;port:number;image:string}
type ProofClients={operator:pg.Client;provider:pg.Client;runtime:pg.Client}
/** Configuration is checked before any database or Docker request. It is no installed-source authorization. */
export function assertOwnedManagedForwardClientConfiguration(clients:ProofClients,fixture:OwnedManagedForwardFixture){
 assert.match(fixture.id,/^[a-f0-9]{64}$/);assert.match(fixture.name,/^ue-forward-proof-[a-f0-9-]{36}$/);assert.match(fixture.owner,/^[a-f0-9-]{36}$/)
 assert(Number.isInteger(fixture.port)&&fixture.port>=1024&&fixture.port<=65535,'UE_MANAGED_CALLER_OWNED_PORT_REQUIRED')
 assert.equal(fixture.image,nativePostgres16Image(),'UE_MANAGED_CALLER_NATIVE_SOURCE_IMAGE_REQUIRED')
 assert.equal(new Set(Object.values(clients)).size,3,'UE_MANAGED_CALLER_DISTINCT_CLIENTS_REQUIRED')
 for(const [purpose,user]of [['operator','uev2admin'],['provider','azuresu'],['runtime','ue_staging_runtime']] as const){
  const client=clients[purpose],parameters:unknown=Reflect.get(client,'connectionParameters')
  assert(parameters&&typeof parameters==='object','UE_MANAGED_CALLER_CONNECTION_PARAMETERS_REQUIRED')
  for(const [key,expected]of [['host','127.0.0.1'],['port',fixture.port],['database','ue_v2_staging'],['user',user]] as const){
   assert.equal(Reflect.get(parameters,key),expected,'UE_MANAGED_CALLER_CONNECTION_'+key.toUpperCase())
   assert.equal(Reflect.get(client,key),expected,'UE_MANAGED_CALLER_CLIENT_'+key.toUpperCase())
  }
 }
}
async function assertOwnedManagedForwardFixture(clients:ProofClients,fixture:OwnedManagedForwardFixture){
 assertOwnedManagedForwardClientConfiguration(clients,fixture)
 const records=JSON.parse(execFileSync('docker',['inspect',fixture.id],{encoding:'utf8'}));assert.equal(records.length,1)
 const record=records[0]
 assert.equal(record.Id,fixture.id);assert.equal(record.Name,'/'+fixture.name);assert.equal(record.Config.Image,fixture.image)
 assert.equal(record.Config.Labels['nzila.owner'],'codex-ue-forward-upgrade');assert.equal(record.Config.Labels['nzila.qualification-owner'],fixture.owner)
 assert.equal(record.State.Running,true)
 assert.deepEqual(record.NetworkSettings.Ports['5432/tcp'],[{HostIp:'127.0.0.1',HostPort:String(fixture.port)}],'UE_MANAGED_CALLER_OWNED_LISTENER_MISMATCH')
 const identitySql=`SELECT current_database() AS database,current_user::text AS actor,session_user::text AS login,
  (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid,
  pg_postmaster_start_time()::text AS server_started,current_setting('server_version_num')::int AS version,
  (SELECT rolsuper FROM pg_roles WHERE rolname=current_user) AS superuser,
  nullif(current_setting('app.current_user_id',true),'') AS app_actor`
 const identities=[]
 for(const [purpose,actor,login,superuser]of [['operator','uev2admin','uev2admin',false],['provider','azuresu','azuresu',true],['runtime','union_eyes_runtime','ue_staging_runtime',false]] as const){
  const rows=(await clients[purpose].query(identitySql)).rows;assert.equal(rows.length,1)
  const actual=rows[0];assert.equal(actual.database,'ue_v2_staging');assert.equal(actual.actor,actor);assert.equal(actual.login,login);assert.equal(actual.superuser,superuser)
  assert(actual.version>=160000&&actual.version<170000,'UE_MANAGED_CALLER_NATIVE_PG16_REQUIRED')
  assert.equal(actual.app_actor,null,'UE_MANAGED_CALLER_CLEAN_PROVIDER_FIXTURE_CONTEXT_REQUIRED');identities.push(actual)
 }
 for(const identity of identities)assert.deepEqual([identity.database_oid,identity.server_started,identity.version],[identities[0].database_oid,identities[0].server_started,identities[0].version],'UE_MANAGED_CALLER_CLIENT_SERVER_MISMATCH')
 const systemSql='SELECT system_identifier::text FROM pg_catalog.pg_control_system()'
 const actual=(await clients.provider.query(systemSql)).rows;assert.equal(actual.length,1)
 const owned=execFileSync('docker',['exec',fixture.id,'psql','-U','azuresu','-d','ue_v2_staging','-A','-t','-c',systemSql],{encoding:'utf8'}).trim()
 assert.equal(actual[0].system_identifier,owned,'UE_MANAGED_CALLER_CONTAINER_SERVER_MISMATCH')
 return {containerId:fixture.id,image:fixture.image,loopbackPort:fixture.port,serverDigest:sha(JSON.stringify([owned,identities[0].database_oid,identities[0].server_started]))}
}
const quote=(value:string)=>'"'+value.replaceAll('"','""')+'"'
function preservationSourceDeclarations(baseline:ObservedForwardBaseline){
 const supplied:Record<string,readonly string[]>={
  'public.organizations':['id','name','slug','organization_type','hierarchy_path'],
  'user_management.users':['user_id','email','email_verified'],
  'public.claims':['id','claim_id','organization_id','member_id','claim_number','description'],
 }
 for(const [table,columns]of Object.entries(supplied)){
  const declared=baseline.catalog.filter(row=>row.kind==='column'&&row.id.startsWith(table+'.'))
  assert(declared.length>0,'UE_MANAGED_CALLER_ORIGINAL_SOURCE_TABLE_REQUIRED:'+table)
  for(const name of columns)assert(declared.some(row=>row.id===table+'.'+name),'UE_MANAGED_CALLER_ORIGINAL_SOURCE_COLUMN_REQUIRED:'+table+'.'+name)
  for(const column of declared){const definition=column.definition as Record<string,unknown>,name=column.id.slice(table.length+1)
   assert(definition.notnull!==true||definition.default!==null||columns.includes(name),'UE_MANAGED_CALLER_SOURCE_REQUIRED_COLUMN_UNSUPPLIED:'+column.id)
  }
 }
 const claimsTriggers=baseline.catalog.filter(row=>row.kind==='trigger'&&row.id.startsWith('claims.'))
 assert.deepEqual(claimsTriggers.map(row=>row.id).sort(),['claims.claims_canonical_subject_guard','claims.ue_case_primary_closure','claims.ue_claims_record_status_transition','claims.ue_claims_stamp_status_changed','claims.ue_lock_queued_mail_authority'].sort(),'UE_MANAGED_CALLER_ORIGINAL_SOURCE_CLAIM_GUARDS_REQUIRED')
 const signatures=['ue_case_scope_parent_subject_guard()','ue_guard_case_closure_write()','ue_claims_record_status_transition()','ue_claims_stamp_status_changed()','ue_lock_queued_mail_authority()']
 const functions=signatures.map(signature=>{const source=baseline.catalog.find(row=>row.kind==='function'&&row.id===signature);assert(source&&typeof source.definition.definition==='string','UE_MANAGED_CALLER_ORIGINAL_SOURCE_GUARD_BODY_REQUIRED');return{signature,sha256:sha(source.definition.definition)}})
 return {classification:'SYNTHETIC_PROVIDER_BASELINE_ROWS_NOT_USER_AUTHORITY_OR_HEALTHY_CASE_JOURNEYS',sourceCatalogueDigest:forwardDigest(baseline.catalog),sourceGuardBodies:functions,triggerBypassOrDisablePerformed:false,appActorInvented:false}
}
async function seedPreservationRows(provider:pg.Client){
 const organizations=[randomUUID(),randomUUID()],users=Array.from({length:8},()=>randomUUID()),claims=Array.from({length:8},()=>randomUUID())
 await provider.query('BEGIN')
 try{
  for(const id of organizations)await provider.query("INSERT INTO public.organizations(id,name,slug,organization_type,hierarchy_path) VALUES($1,'Owned preserving synthetic tenant',$2,'local',ARRAY[]::text[])",[id,'forward-'+id])
  for(let i=0;i<users.length;i++){
   await provider.query('INSERT INTO user_management.users(user_id,email,email_verified) VALUES($1,$2,true)',[users[i],users[i]+'@example.invalid'])
   await provider.query('INSERT INTO public.claims(id,claim_id,organization_id,member_id,claim_number,description) VALUES($1,$1,$2,$3,$4,$5)',[claims[i],organizations[i%2],users[i],'PRESERVE-'+i,'Original — données conservées '+i])
  }
  await provider.query('COMMIT')
 }catch(error){await provider.query('ROLLBACK');throw error}
 const records=async()=>[
  ...(await provider.query('SELECT id::text,name,slug,organization_type,hierarchy_path FROM public.organizations WHERE id::text=ANY($1::text[]) ORDER BY id',[organizations])).rows,
  ...(await provider.query('SELECT user_id::text,email,email_verified FROM user_management.users WHERE user_id::text=ANY($1::text[]) ORDER BY user_id',[users])).rows,
  ...(await provider.query('SELECT id::text,claim_id::text,organization_id::text,member_id::text,claim_number,description FROM public.claims WHERE id::text=ANY($1::text[]) ORDER BY id',[claims])).rows,
 ]
 const before=await records();assert.equal(before.length,18)
 const sequences=(await provider.query<{schema:string;name:string}>("SELECT n.nspname AS schema,c.relname AS name FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind='S' AND n.nspname !~ '^pg_' AND n.nspname<>'information_schema' ORDER BY 1,2")).rows
 const sequenceValues=async()=>{const rows=[];for(const sequence of sequences)rows.push({schema:sequence.schema,name:sequence.name,...(await provider.query(`SELECT last_value::text,is_called FROM ${quote(sequence.schema)}.${quote(sequence.name)}`)).rows[0]});return rows}
 const originalSequences=await sequenceValues()
 return {rows:18,tenants:2,digest:forwardDigest(before),sequenceDigest:forwardDigest(originalSequences),assertPreserved:async()=>{assert.deepEqual(await records(),before,'UE_MANAGED_CALLER_SYNTHETIC_ROWS_CHANGED');assert.deepEqual(await sequenceValues(),originalSequences,'UE_MANAGED_CALLER_ORIGINAL_SEQUENCE_CHANGED')}}
}
/** The attested runtime already has its source-authorized role and namespace
 * visibility. Bind original metadata and inspect the SOURCE preimage in that
 * one read-only transaction; the operator's write bridge remains separate. */
async function assertInitialManagedCallerPreimage(source:ManagedForwardSourceContext,runtime:pg.Client,provider:pg.Client,bundle:ForwardUpgradeBundle){
 await runtime.query('BEGIN READ ONLY')
 let failed=false,failure:unknown
 try{
  await runtime.query('SET LOCAL search_path=pg_catalog,public')
  await bindCanonicalManagedForwardSource(source,{catalog:runtime,receipt:provider,ledger:provider},bundle)
  await assertForwardPreimage(runtime,bundle)
 }catch(error){failed=true;failure=error;throw error}
 finally{
  try{await runtime.query('ROLLBACK')}
  catch(rollbackError){
   if(failed)throw new AggregateError([failure,rollbackError],'UE_MANAGED_CALLER_INITIAL_PREFLIGHT_ROLLBACK_FAILED',{cause:failure})
   throw rollbackError
  }
 }
}
export async function proveManagedForwardOnRestoredSource(args:{operator:pg.Client;provider:pg.Client;runtime:pg.Client;baseline:ObservedForwardBaseline;baselineManifest:ReviewedFile;baselineLayout?:ReviewedFile;currentPlan:ReviewedFile;currentDump:ReviewedFile;currentExport:{catalogue:UpgradeObject[];applicationSourceSha:string;sourcePlanDigest:string};qualificationSourceSha:string;out:string;fixture:OwnedManagedForwardFixture}){
 const {operator,provider,runtime,baseline}=args
 const fixtureAttestation=await assertOwnedManagedForwardFixture({operator,provider,runtime},args.fixture)
 assert.equal(args.currentExport.applicationSourceSha,args.qualificationSourceSha,'UE_MANAGED_CALLER_CURRENT_EXPORT_SOURCE_MISMATCH')
 const plan=readManagedForwardCallerPlan(args.currentPlan,args.currentExport.sourcePlanDigest)
 assert(path.isAbsolute(args.currentDump.path)&&fs.lstatSync(args.currentDump.path).isFile(),'UE_MANAGED_CALLER_REGULAR_DUMP_REQUIRED')
 const dump=fs.readFileSync(args.currentDump.path,'utf8');assert.equal(sha(dump),args.currentDump.sha256,'UE_MANAGED_CALLER_DUMP_BYTES_CHANGED')
 const bundle=await createManagedForwardCallerBundle(baseline,{...args.currentExport,dump})
 const bundleFile=path.join(args.out,'source-forward-bundle.json');fs.writeFileSync(bundleFile,JSON.stringify(bundle,null,2)+'\n',{mode:0o600,flag:'wx'})
 const inputs:ManagedCurrentInputs={baselineManifest:args.baselineManifest,...(args.baselineLayout?{baselineLayout:args.baselineLayout}:{}),currentDump:args.currentDump,forwardBundle:{path:bundleFile,sha256:sha(fs.readFileSync(bundleFile))}}
 const source=await prepareCanonicalManagedForwardSource(plan,inputs)
 const clients={catalog:operator,receipt:provider,ledger:provider}
 const restrictedOperatorProfile=assertForwardOperator((await operator.query(FORWARD_OPERATOR_QUERY)).rows[0]);assert.equal(restrictedOperatorProfile.rolbypassrls,false)
 const metadataClient=async(database=operator.database)=>{
  assert(typeof operator.password==='string'&&operator.password.length>0,'UE_MANAGED_LEASE_ORIGINAL_ADMIN_CREDENTIAL_REQUIRED')
  const connection=new (operator.constructor as typeof pg.Client)({host:operator.host,port:operator.port,database,user:operator.user,password:operator.password,ssl:false,application_name:'ue-managed-original-metadata-native-proof'})
  try{await connection.connect();return connection}catch(error){await connection.end().catch(()=>{});throw error}
 }
 const readLease=async(metadata:pg.Client)=>{let transaction=false,metadataHandedOff=false;try{await runtime.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');transaction=true;metadataHandedOff=true;return await prepareCanonicalManagedForwardInitialMetadataLease(source,runtime,metadata,bundle)}finally{try{if(transaction)await runtime.query('ROLLBACK')}finally{if(!metadataHandedOff)await metadata.end()}}}
 const initialLease=async()=>readLease(await metadataClient())
 const progressStarted=Date.now()
 const progress=(stage:'initial-preflight'|'preservation-seed'|'injected-no-bypass'|'full-no-bypass'|'injected-existing-bypass'|'final-commit'|'runtime-current-admission'|'packaged-snapshot'|'default-pool'|'complete')=>{
  process.stderr.write(JSON.stringify({event:'UE_MANAGED_FORWARD_PHASE',stage,elapsedMs:Date.now()-progressStarted})+'\n')
 }
 const preservationSource=preservationSourceDeclarations(baseline)
 // Bind the actual approved original metadata and source preimage before fixture DML as well as every upgrade execution.
 progress('initial-preflight')
 await assertInitialManagedCallerPreimage(source,runtime,provider,bundle)
 progress('preservation-seed')
 const preservation=await seedPreservationRows(provider)
 const preimage=async()=>{await runtime.query('BEGIN READ ONLY');try{await runtime.query('SET LOCAL search_path=pg_catalog,public');await assertForwardPreimage(runtime,bundle)}finally{await runtime.query('ROLLBACK')}await assertObservedMetadataPreserved(provider,baseline);await preservation.assertPreserved()}
 await preimage()
 assert(bundle.statements.some(statement=>['table','function','constraint','index','canonical-function-owner'].includes(statement.phase)),'UE_MANAGED_CALLER_REAL_SOURCE_DDL_REQUIRED')
 const failureIndex=bundle.statements.length-1
 const injected=async(marker:string,useInitialLease=false)=>{
  const lease=useInitialLease?await initialLease():undefined
  await operator.query('BEGIN')
  try{await assert.rejects(executeForwardUpgrade(operator,bundle,{managedSource:source,...(lease?{initialMetadataLease:lease}:{managedClients:clients}),afterStatement:index=>{if(index===failureIndex)throw Error(marker)}}),new RegExp(marker))}
  finally{await operator.query('ROLLBACK')}
  await preimage()
 }
 progress('injected-no-bypass')
 // Actual owned original-admin refusals and a deliberately unavailable read.
 // Only the failure is injected: the fixed GRANT/SET, rollback, disconnect and
 // subsequent full role/data preimage observations use the real PostgreSQL16.
 await assert.rejects(readLease(await metadataClient('postgres')),/INITIAL_METADATA_WRONG_TARGET/)
 await preimage()
 await provider.query('ALTER ROLE ue_staging_runtime BYPASSRLS')
 try{await assert.rejects(initialLease(),/INITIAL_METADATA_REAL_RUNTIME_REQUIRED/)}finally{await provider.query('ALTER ROLE ue_staging_runtime NOBYPASSRLS')}
 await preimage()
 const failingMetadata=await metadataClient(),failedPid=Reflect.get(failingMetadata,'processID')
 const faultingMetadata=new Proxy(failingMetadata,{get(target,property){
  if(property==='query')return(...queryArgs:Parameters<pg.Client['query']>)=>{
   if(typeof queryArgs[0]==='string'&&queryArgs[0].startsWith('SELECT contract_version,source_digest,catalog_digest FROM public.ue_v2_bootstrap_receipt'))return Promise.reject(Error('PROOF_INJECTED_ORIGINAL_METADATA_READ_UNAVAILABLE'))
   return Reflect.apply(target.query,target,queryArgs)
  }
  if(property==='end')return target.end.bind(target)
  return Reflect.get(target,property,target)
 }})
 await assert.rejects(readLease(faultingMetadata),/PROOF_INJECTED_ORIGINAL_METADATA_READ_UNAVAILABLE/)
 assert(Number.isInteger(failedPid),'UE_MANAGED_REAL_METADATA_BACKEND_REQUIRED')
 assert.equal((await operator.query('SELECT count(*)::int AS n FROM pg_catalog.pg_stat_activity WHERE pid=$1',[failedPid])).rows[0].n,0,'UE_MANAGED_FAILED_METADATA_SESSION_LEFT_OPEN')
 await preimage()
 await operator.query('BEGIN')
 try{await assert.rejects(executeForwardUpgrade(operator,bundle,{managedSource:source,initialMetadataLease:{version:'UE_ROLLED_BACK_ORIGINAL_METADATA_LEASE/1',sourcePlanDigest:source.sourcePlanDigest}}),/OPAQUE_ROLLED_BACK_METADATA_LEASE_REQUIRED/)}finally{await operator.query('ROLLBACK')}
 await preimage()
 const autocommitLease=await initialLease()
 await assert.rejects(executeForwardUpgrade(operator,bundle,{managedSource:source,initialMetadataLease:autocommitLease}),/INITIAL_METADATA_EXPLICIT_TRANSACTION_REQUIRED/)
 await preimage()
 await injected('PROOF_INJECTED_MANAGED_FINAL_SOURCE_NOBYPASS',true)
 progress('full-no-bypass')
 const rehearsalLease=await initialLease()
 await operator.query('BEGIN')
 let rehearsal
 try{rehearsal=await executeForwardUpgrade(operator,bundle,{managedSource:source,initialMetadataLease:rehearsalLease});assert.equal(rehearsal.operatorProfile.rolbypassrls,false)}finally{await operator.query('ROLLBACK')}
 await preimage()
 await operator.query('BEGIN')
 try{await assert.rejects(executeForwardUpgrade(operator,bundle,{managedSource:source,initialMetadataLease:rehearsalLease}),/OPAQUE_ROLLED_BACK_METADATA_LEASE_REQUIRED/)}finally{await operator.query('ROLLBACK')}
 await preimage()
 await provider.query('ALTER ROLE uev2admin BYPASSRLS INHERIT')
 progress('injected-existing-bypass')
 try{await injected('PROOF_INJECTED_MANAGED_FINAL_SOURCE_EXISTING_BYPASS')}
 finally{await provider.query('ALTER ROLE uev2admin NOBYPASSRLS '+(restrictedOperatorProfile.rolinherit?'INHERIT':'NOINHERIT'))}
 assert.deepEqual(assertForwardOperator((await operator.query(FORWARD_OPERATOR_QUERY)).rows[0]),restrictedOperatorProfile,'UE_MANAGED_RESTRICTED_OPERATOR_PROFILE_NOT_RESTORED')
 await preimage()
 progress('final-commit')
 const commitLease=await initialLease()
 await operator.query('BEGIN')
 let execution
 try{execution=await executeForwardUpgrade(operator,bundle,{managedSource:source,initialMetadataLease:commitLease});assert.equal(execution.operatorProfile.rolbypassrls,false);await operator.query('COMMIT')}catch(error){await operator.query('ROLLBACK');throw error}
 assert.equal(execution.originalDataDigest,rehearsal.originalDataDigest,'UE_MANAGED_CALLER_DATA_DIGEST_CHANGED')
 assert.equal(execution.sequenceDigest,rehearsal.sequenceDigest,'UE_MANAGED_CALLER_SEQUENCE_DIGEST_CHANGED')
 await assertObservedMetadataPreserved(provider,baseline);await preservation.assertPreserved()
 progress('runtime-current-admission')
 const {finalQualification,witness}=await(async()=>{
  await runtime.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try{
   return await withCanonicalManagedForwardFinalMetadataRead(source,runtime,await metadataClient(),bundle,async runtimeClients=>{
    // The managed metadata bridge gives the owner column SELECT on the ledger only
    // (managedCatalogMetadataReadStatement). No application role reads it, and the bridge never writes.
    const deniedWith42501=(error:unknown)=>Boolean(error&&typeof error==='object'&&Reflect.get(error,'code')==='42501')
    await runtimeClients.catalog.query('SAVEPOINT ue_managed_final_runtime_ledger_denial')
    try{await assert.rejects(runtimeClients.catalog.query('SELECT count(*) FROM drizzle.__drizzle_migrations'),deniedWith42501)}
    finally{await runtimeClients.catalog.query('ROLLBACK TO SAVEPOINT ue_managed_final_runtime_ledger_denial');await runtimeClients.catalog.query('RELEASE SAVEPOINT ue_managed_final_runtime_ledger_denial')}
    // Every write verb is refused at privilege check time; WHERE false keeps each probe row-free even if a grant ever appeared.
    for(const write of ['DELETE FROM drizzle.__drizzle_migrations WHERE false','UPDATE drizzle.__drizzle_migrations SET hash=hash WHERE false',
      'INSERT INTO drizzle.__drizzle_migrations(hash,created_at) SELECT hash,created_at FROM drizzle.__drizzle_migrations WHERE false']){
      await runtimeClients.receipt.query('SAVEPOINT ue_managed_final_owner_ledger_denial')
      try{await assert.rejects(runtimeClients.receipt.query(write),deniedWith42501)}
      finally{await runtimeClients.receipt.query('ROLLBACK TO SAVEPOINT ue_managed_final_owner_ledger_denial');await runtimeClients.receipt.query('RELEASE SAVEPOINT ue_managed_final_owner_ledger_denial')}
    }
    const bound=await bindCanonicalManagedForwardSource(source,runtimeClients,bundle)
    const finalQualification=await verifyForwardTarget(runtime,bundle,'FINAL',bound)
    const witness=await issueCanonicalManagedCurrentWitness(plan,runtimeClients,inputs)
    const envelope=await projectCanonicalCurrentAdmission(plan,witness,'replay-current')
    assertSourceAdmissionEnvelope(envelope,witness,plan,'replay-current');await runtime.query(envelope.sql)
    return{finalQualification,witness}
   })
  }finally{await runtime.query('ROLLBACK')}
 })()
 progress('packaged-snapshot')
 const priorCanonical=process.env.UE_CANONICAL_BOOTSTRAP_V2,priorEnvironment=process.env.UE_ENVIRONMENT
 let admission
 try{
  process.env.UE_CANONICAL_BOOTSTRAP_V2='1';process.env.UE_ENVIRONMENT='staging'
  await runtime.query('BEGIN READ ONLY')
  try{admission=await evaluateCatalogAdmissionSnapshot(async sql=>(await runtime.query(sql)).rows)}finally{await runtime.query('ROLLBACK')}
 }finally{if(priorCanonical===undefined)delete process.env.UE_CANONICAL_BOOTSTRAP_V2;else process.env.UE_CANONICAL_BOOTSTRAP_V2=priorCanonical;if(priorEnvironment===undefined)delete process.env.UE_ENVIRONMENT;else process.env.UE_ENVIRONMENT=priorEnvironment}
 assert.equal(admission.ok,true,'UE_MANAGED_CALLER_PACKAGED_SNAPSHOT_FAILED:'+admission.violations.join('|'))
 progress('default-pool')
 const beforePool=await assertOwnedManagedForwardFixture({operator,provider,runtime},args.fixture)
 assert.deepEqual(beforePool,fixtureAttestation,'UE_MANAGED_DEFAULT_POOL_FIXTURE_CHANGED')
 const actualTarget=(await runtime.query<CurrentAdmissionTargetIdentity>(CURRENT_ADMISSION_TARGET_QUERY)).rows
 assert.equal(actualTarget.length,1)
 const target={database:actualTarget[0].database,databaseOid:actualTarget[0].databaseOid,serverStarted:actualTarget[0].serverStarted,serverVersion:actualTarget[0].serverVersion}
 const runtimeUrl=new URL('postgresql://127.0.0.1:'+args.fixture.port+'/ue_v2_staging')
 assert(typeof runtime.password==='string'&&runtime.password.length>0,'UE_MANAGED_DEFAULT_POOL_ATTESTED_RUNTIME_CREDENTIAL_REQUIRED')
 assert.equal(runtime.password,Reflect.get(Reflect.get(runtime,'connectionParameters'),'password'))
 runtimeUrl.username='ue_staging_runtime';runtimeUrl.password=runtime.password
 const defaultPoolAdmission=runManagedDefaultPoolProof({runtimeUrl:runtimeUrl.toString(),port:args.fixture.port,target,candidateRoot:candidateSourceRoot})
 assert.deepEqual(await assertOwnedManagedForwardFixture({operator,provider,runtime},args.fixture),fixtureAttestation,'UE_MANAGED_DEFAULT_POOL_FIXTURE_CHANGED_AFTER_CHILD')
 await assertObservedMetadataPreserved(provider,baseline);await preservation.assertPreserved();assertCurrentSourceCommitments(plan)
 progress('complete')
 return {status:'PASS_DISPOSABLE_SOURCE_AUTHORIZED_MANAGED_FORWARD_UPGRADE',fixtureAttestation,sourcePlanFileSha256:args.currentPlan.sha256,sourcePlanDigest:bundle.sourcePlanDigest,sourceBundleSha256:inputs.forwardBundle.sha256,sourceGeometryProfileDigest:source.geometryProfileDigest,sourceProvenanceDigest:source.provenanceDigest,syntheticPreservation:{source:preservationSource,rows:preservation.rows,tenants:preservation.tenants,digest:preservation.digest,sequenceDigest:preservation.sequenceDigest},injectedAfterFinalSourceStatementRollback:true,injectedDdlPhase:bundle.statements[failureIndex].phase,fullNoBypassRehearsalRollback:true,originalMetadataPreserved:true,closedInitialMetadataLease:{originalAdminNoSuperuser:true,injectedNoBypassRollback:true,fullNoBypassRollback:true,forgedOpaqueLeaseRefused:true,replayedLeaseRefused:true,wrongMetadataDatabaseRefusedBeforeGrant:true,privilegedRuntimeLoginRefusedBeforeGrant:true,autocommitExecutorRefusedBeforeGrant:true,injectedMetadataReadFailureRolledBack:true,failedMetadataBackendClosed:true,initialBridgeRolledBackBeforeExecutor:true,finalOriginalAdminMetadataReadRolledBack:true,restrictedOriginalAdminCommitted:true,ownerDirectLedgerReadRefused:true,opaqueFinalMetadataReaderSucceeded:true},legacyExplicitProviderMetadataScopeRetainedForExistingBypassRegression:true,historicalPrefixExecuted:false,execution,finalQualification,witness:{mode:witness.mode,sourcePlanDigest:witness.sourcePlanDigest,phaseDigest:witness.phaseDigest,geometryProfileDigest:witness.geometryProfileDigest,historicalPrefix:witness.historicalPrefix},defaultPoolAdmission,packagedAdmission:{pipeline:'SAME_DEFAULT_SOURCE_SNAPSHOT_ON_REAL_RUNTIME_READ_ONLY_TRANSACTION',ok:admission.ok,violations:admission.violations},stagingAcceptance:false,businessJourneyAcceptance:false}
}
