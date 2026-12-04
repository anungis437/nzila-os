/** Source-created current metadata and opaque current-state witnesses.
 * These modes never manufacture historical migration prefixes or execute raw migrations. */
import {createHash} from 'node:crypto'
import {readFileSync,lstatSync} from 'node:fs'
import path from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import type pg from 'pg'
import type {UpgradeObject} from './ue-v2-forward-upgrade'
import {pendingReminderGeometrySourceStatements} from './ue-deadline-pending-index-retirement'
import {assertCurrentSourceCommitments,hash,type V2Plan} from '../../../apps/union-eyes/scripts/bootstrap-v2/source'
import {applyV2,catalogDigest,inspectCatalog,type CatalogObject} from '../../../apps/union-eyes/scripts/bootstrap-v2/installer'
import {admissionQueries,physicalTriggerViolations} from '../../../apps/union-eyes/lib/operations/catalog-admission-core.mjs'
import {CANONICAL_AUTH_QUERIES} from '../../../apps/union-eyes/lib/operations/canonical-catalog-admission'
import {SECURITY_COMPANION_POLICY_CATALOG_QUERY} from './union-eyes-security-companion-contract'
import {tableGeometryCatalogQuery, PREDECESSOR_GEOMETRY_SOURCE_PATH, type IndependentPredecessorGeometry, MANAGED_INSTALLED_PROFILE_SOURCE_PATH, type ManagedInstalledProfileRecipe} from './union-eyes-table-geometry'
import {INSTALLER_OWNER_CONTEXT_QUERY} from '../../../apps/union-eyes/db/auth/installer-owner-context'
import {completeCompanionContextInputs, createManagedCompanionSourceContext, assertCompleteCompanionGeometrySource, attachInstalledCompanionSourceProof, type InstalledCompanionSourceProof, type CompleteCompanionSourceContext} from './union-eyes-companion-source-context'
import {sourceObservationValueSql} from './union-eyes-source-observation-spellings'

import {CURRENT_ADMISSION_TARGET_QUERY,managedCurrentMetadataObservationSource,installedReceiptSourceDigest,installedOriginalMetadataSourceDigest,type CurrentAdmissionTargetIdentity as TargetIdentity} from './union-eyes-current-metadata-observation'
export {installedReceiptSourceDigest,installedOriginalMetadataSourceDigest} from './union-eyes-current-metadata-observation'

import { CATALOG_INSTALLED_PROFILE_CATALOG_QUERY, catalogInstalledProfileViolations } from '../../../apps/union-eyes/db/auth/catalog-installed-profile-source'
import {RUNTIME_LOGIN_BINDINGS,NATIVE_CLONE_LOGIN_BINDINGS,NATIVE_CLONE_DATABASE_PATTERN,nativeCloneLoginName,CANONICAL_RUNTIME_DATABASE} from './ue-runtime-canonical-auth.mjs'

export const CURRENT_ADMISSION_SOURCE_VERSION='UE_SOURCE_CREATED_CURRENT_ADMISSION_PG16/1'
export const CANONICAL_CURRENT_WITNESS_VERSION='UE_CANONICAL_CURRENT_SOURCE_WITNESS/1'
export const SOURCE_ADMISSION_ENVELOPE_VERSION='UE_SOURCE_ADMISSION_SQL_ENVELOPE/1'
export const MANAGED_PROVENANCE_SOURCE_PATH='apps/union-eyes/db/auth/canonical-managed-forward-provenance.json'
export const CURRENT_ADMISSION_SOURCE_PATH='apps/union-eyes/db/auth/current-admission-source-contract.json'
export type CurrentMode='CANONICAL_FRESH_CURRENT'|'CANONICAL_MANAGED_CURRENT'
export type AdmissionStage='preflight'|'main-before'|'main-after'|'replay-current'
type Row=Record<string,unknown>
interface SourceScope {tables:readonly string[];functions:readonly string[];triggers:readonly string[]}
export interface CurrentAdmissionSourceAsset {
 version:typeof CURRENT_ADMISSION_SOURCE_VERSION
 postgresMajor:16
 inputs:Awaited<ReturnType<typeof completeCompanionContextInputs>>
 scope:SourceScope
 catalogue:CatalogObject[]
 observations:{name:string;sql:string;rows:Row[]}[]
}
type CurrentMetadataReceipt={contract_version:string;source_digest:string;catalog_digest:string}
type CurrentMetadataLedgerRow={id:number;hash:string;created_at:string}
type CurrentMetadataBinding={mode:'fresh';receipt:CurrentMetadataReceipt}|{mode:'managed';receipt:CurrentMetadataReceipt;ledger:CurrentMetadataLedgerRow[]}
export interface CanonicalCurrentWitness {
 readonly version:typeof CANONICAL_CURRENT_WITNESS_VERSION
 readonly mode:CurrentMode
 readonly sourcePlanDigest:string
 readonly sourceInputsDigest:string
 readonly phaseDigest:string
 readonly historicalPrefix:null
 readonly geometryProfile:'FRESH_CURRENT'|'MANAGED_CURRENT'
 readonly geometryProfileDigest:string
 readonly target:Readonly<TargetIdentity>
}
export interface SourceAdmissionEnvelope {
 readonly version:typeof SOURCE_ADMISSION_ENVELOPE_VERSION
 readonly family:'case-person-identity'
 readonly stage:AdmissionStage
 readonly mode:CurrentMode
 readonly sourcePlanDigest:string
 readonly sourceInputsDigest:string
 readonly phaseDigest:string
 readonly qualifiedScope:Readonly<SourceScope>
 readonly sql:string
}
const freezeSource=<T>(value:T):T=>{
 if(value&&typeof value==='object'&&!Object.isFrozen(value)){for(const item of Object.values(value))freezeSource(item);Object.freeze(value)}
 return value
}
const witnesses=new WeakMap<object,{plan:V2Plan;client:pg.Client;asset:CurrentAdmissionSourceAsset;assetSha256:string;metadata:CurrentMetadataBinding;managed?:ManagedForwardExecutionContext}>()
const envelopes=new WeakMap<object,{witness:CanonicalCurrentWitness;plan:V2Plan;stage:AdmissionStage}>()
const sha=(v:string)=>createHash('sha256').update(v).digest('hex')
const sorted=(values:readonly string[])=>[...values].sort()
const targetQuery=CURRENT_ADMISSION_TARGET_QUERY
const receiptQuery='SELECT contract_version,source_digest,catalog_digest FROM public.ue_v2_bootstrap_receipt WHERE singleton=true'
const ledgerPresenceQuery="SELECT EXISTS(SELECT FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid WHERE n.nspname='drizzle' AND c.relname='__drizzle_migrations') AS present"

/** Both constructor and consumer use the same fixed read-only statement identities. */
export function currentAdmissionObservationQueries(scope:readonly string[]) {
 return [...admissionQueries.map(q=>({name:'public:'+q.name,sql:q.sql})),
  ...Object.entries(CANONICAL_AUTH_QUERIES).map(([name,sql])=>({name:'auth:'+name,sql})),
  {name:'complete:policies',sql:SECURITY_COMPANION_POLICY_CATALOG_QUERY},
  {name:'complete:geometry',sql:tableGeometryCatalogQuery(scope)},
  {name:'complete:topology',sql:INSTALLER_OWNER_CONTEXT_QUERY},
  {name:'complete:installed-profile-privileges',sql:CATALOG_INSTALLED_PROFILE_CATALOG_QUERY},
 ]
}
async function sourceInputs(plan:V2Plan){
 const {currentSecuritySourceInputs}=await import('./union-eyes-current-security-programs')
 const source=await currentSecuritySourceInputs(plan)
 const inputs=await completeCompanionContextInputs(plan,source.sourcePrograms,source.physicalProgrammes,source.policyTables)
 const scope:SourceScope={tables:sorted(source.policyTables),functions:sorted(source.functions.map(f=>f.signature)),triggers:sorted(source.requiredPhysicalTriggers.map(t=>t.schema+'.'+t.table_name+':'+t.name))}
 return {source,inputs,scope}
}
/** Authoring only: observations must come from the independent source constructor. */
export async function createCurrentAdmissionSourceAsset(plan:V2Plan,observations:Readonly<Record<string,Row[]>>,catalogue:CatalogObject[]):Promise<CurrentAdmissionSourceAsset>{
 const {inputs,scope}=await sourceInputs(plan)
 return {version:CURRENT_ADMISSION_SOURCE_VERSION,postgresMajor:16,inputs,scope,catalogue,
  observations:currentAdmissionObservationQueries(scope.tables).map(query=>{
   const rows=observations[query.sql]
   if(!Array.isArray(rows))throw Error('UE_CURRENT_SOURCE_OBSERVATION_MISSING:'+query.name)
   return {...query,rows}
  }),
 }
}
async function loadAsset(plan:V2Plan){
 assertCurrentSourceCommitments(plan)
 const bytes=readFileSync(new URL('../../../'+CURRENT_ADMISSION_SOURCE_PATH,import.meta.url),'utf8')
 const digest=sha(bytes)
 if(digest!==plan.sourceCommitments[CURRENT_ADMISSION_SOURCE_PATH])throw Error('UE_CURRENT_ADMISSION_COMMITTED_SOURCE_REQUIRED')
 const asset=JSON.parse(bytes) as CurrentAdmissionSourceAsset,{inputs,scope,source}=await sourceInputs(plan)
 if(asset.version!==CURRENT_ADMISSION_SOURCE_VERSION||asset.postgresMajor!==16||!isDeepStrictEqual(asset.inputs,inputs)||!isDeepStrictEqual(asset.scope,scope)||!Array.isArray(asset.catalogue)||!asset.catalogue.length)
  throw Error('UE_CURRENT_ADMISSION_SOURCE_INPUTS_DRIFT')
 const queries=currentAdmissionObservationQueries(scope.tables)
 if(!Array.isArray(asset.observations)||asset.observations.length!==queries.length||asset.observations.some((q,i)=>q.name!==queries[i].name||q.sql!==queries[i].sql||!Array.isArray(q.rows)))
  throw Error('UE_CURRENT_ADMISSION_EXACT_SOURCE_QUERIES_REQUIRED')
 return {asset,digest,source}
}
/** Published SOURCE-only geometry for current schema census; accepts no target observations. */
export async function loadCurrentAdmissionCensusSource(plan: V2Plan) {
  const { asset, digest } = await loadAsset(plan)
  return freezeSource({
    version: 'UE_SELECTED_CURRENT_CENSUS_SOURCE/1' as const,
    sourcePlanDigest: hash(JSON.stringify(plan)),
    sourceAssetDigest: digest,
    catalogue: asset.catalogue,
  })
}

/** Closed SOURCE-only trigger observation for current migration admission.
 * The published rows are independently constructed; callers cannot supply a
 * target catalogue, query, expected rows or witness to this loader. */
export async function loadCurrentAdmissionPhysicalTriggerSource(plan:V2Plan){
 const {asset,source}=await loadAsset(plan)
 const observation=asset.observations.find(row=>row.name==='public:physicalTriggers')
 if(!observation||physicalTriggerViolations(source.requiredPhysicalTriggers,observation.rows,source.functions).length)
  throw Error('UE_CURRENT_ADMISSION_PHYSICAL_TRIGGER_SOURCE_DIFFERS')
 return freezeSource({name:observation.name,sql:observation.sql,rows:observation.rows})
}
function json(value:unknown){return `pg_catalog.convert_from(pg_catalog.decode('${Buffer.from(JSON.stringify(value),'utf8').toString('base64')}','base64'),'UTF8')::jsonb`}
function normalizedRows(name:string,rows:Row[]){
 return rows.map(row=>name==='public:currentFunctions'&&Array.isArray(row.executeAcl)?{...row,executeAcl:[...row.executeAcl].sort((a,b)=>JSON.stringify(a)<JSON.stringify(b)?-1:JSON.stringify(a)>JSON.stringify(b)?1:0)}:row)
}
function observationValue(name:string,sourceRows:readonly Row[]){
 const value=sourceObservationValueSql(name,sourceRows)
 return name==='public:currentFunctions'?`pg_catalog.jsonb_set(${value},'{executeAcl}',CASE WHEN pg_catalog.jsonb_typeof(${value}->'executeAcl')='array' THEN (SELECT pg_catalog.jsonb_agg(acl ORDER BY acl::text COLLATE "C") FROM pg_catalog.jsonb_array_elements(${value}->'executeAcl') acl) ELSE ${value}->'executeAcl' END)`:value
}
/** Source-only SQL renderer; it exposes no arbitrary executable query hook. */
function renderCurrentSql(asset:CurrentAdmissionSourceAsset,target:TargetIdentity,metadata:CurrentMetadataBinding){
 const metadataQueries=metadata.mode==='fresh'
  ?[{name:'receipt:current',sql:receiptQuery,rows:[metadata.receipt]},{name:'receipt:no-historical-ledger',sql:ledgerPresenceQuery,rows:[{present:false}]}]
  :[managedCurrentMetadataObservationSource(metadata.receipt,metadata.ledger,target)]
 const checks=[...asset.observations,...metadataQueries].map(q=>{
  const value=observationValue(q.name,q.rows)
  return `SELECT COALESCE(pg_catalog.jsonb_agg(value ORDER BY value::text COLLATE "C"),'[]'::jsonb) INTO actual FROM (SELECT ${value} AS value FROM (${q.sql}) source_row) source_values;\n IF actual IS DISTINCT FROM (SELECT COALESCE(pg_catalog.jsonb_agg(value ORDER BY value::text COLLATE "C"),'[]'::jsonb) FROM pg_catalog.jsonb_array_elements(${json(normalizedRows(q.name,q.rows))}) value) THEN RAISE EXCEPTION 'UE_CURRENT_SOURCE_FACET_DRIFT:${q.name}';END IF;`
 }).join('\n')
 const body=`DECLARE actual jsonb;BEGIN\n IF (SELECT pg_catalog.to_jsonb(target) FROM (${targetQuery}) target) IS DISTINCT FROM ${json(target)} THEN RAISE EXCEPTION 'UE_CURRENT_SOURCE_TARGET_CHANGED';END IF;\n${checks}\nEND;`
 let tag='$ue_source_current$';while(body.includes(tag))tag=tag.slice(0,-1)+'_$'
 return `DO ${tag}${body}${tag};`
}
async function targetIdentity(client:pg.Client):Promise<TargetIdentity>{
 const rows=(await client.query<TargetIdentity>(targetQuery)).rows
 if(rows.length!==1||rows[0].serverVersion<160000||rows[0].serverVersion>=170000)throw Error('UE_CURRENT_SOURCE_PG16_TARGET_REQUIRED')
 return rows[0]
}
function issue(mode:CurrentMode,plan:V2Plan,client:pg.Client,asset:CurrentAdmissionSourceAsset,assetSha256:string,target:TargetIdentity,provenance:unknown,metadata:CurrentMetadataBinding,managed?:ManagedForwardExecutionContext):CanonicalCurrentWitness{
 const sourcePlanDigest=hash(JSON.stringify(plan)),sourceInputsDigest=sha(JSON.stringify(asset.inputs))
 const geometryProfile=mode==='CANONICAL_MANAGED_CURRENT'?'MANAGED_CURRENT' as const:'FRESH_CURRENT' as const
 const geometryProfileDigest=sha(JSON.stringify(asset.observations.find(row=>row.name==='complete:geometry')?.rows))
 const witness=Object.freeze({version:CANONICAL_CURRENT_WITNESS_VERSION,mode,sourcePlanDigest,sourceInputsDigest,geometryProfile,geometryProfileDigest,phaseDigest:sha(JSON.stringify({mode,sourcePlanDigest,sourceInputsDigest,geometryProfile,geometryProfileDigest,target,provenance})),historicalPrefix:null,target:Object.freeze(target)})
 witnesses.set(witness,{plan,client,asset,assetSha256,metadata,managed});return witness
}
/** Closed login topology of the owned native QA fixture: the six runtime logins of
 * tooling/scripts/ue-runtime-up.mjs and, inside a per-file clone, that clone's four logins.
 * Each is checked for its exact attributes and its single SET-only edge, and only those
 * edges are added to the source catalogue; every other object is still compared exactly. */
export type FreshCurrentLoginProfile='SOURCE_ONLY'|'OWNED_NATIVE_QA'
async function ownedNativeQaLoginEdges(client:pg.Client):Promise<CatalogObject[]>{
 const target=(await client.query<{database:string;bootstrap:string}>("SELECT pg_catalog.current_database()::text AS database,(SELECT rolname::text FROM pg_catalog.pg_roles WHERE oid=10) AS bootstrap")).rows
 if(target.length!==1)throw Error('UE_FRESH_CURRENT_OWNED_NATIVE_QA_TARGET_REQUIRED')
 const {database,bootstrap}=target[0],clone=NATIVE_CLONE_DATABASE_PATTERN.test(database)
 if(!clone&&database!==CANONICAL_RUNTIME_DATABASE)throw Error('UE_FRESH_CURRENT_OWNED_NATIVE_QA_TARGET_REQUIRED')
 const bindings=[...RUNTIME_LOGIN_BINDINGS.map(binding=>({login:binding.role,target:binding.target})),
  ...(clone?NATIVE_CLONE_LOGIN_BINDINGS.map(binding=>({login:nativeCloneLoginName(database,binding.principal),target:binding.target})):[])]
 const logins=bindings.map(binding=>binding.login)
 const roles=(await client.query(`SELECT r.rolname::text AS name,r.rolcanlogin AS login,r.rolinherit AS inherit,r.rolsuper AS superuser,r.rolbypassrls AS bypassrls,
  r.rolcreatedb AS createdb,r.rolcreaterole AS createrole,r.rolreplication AS replication,
  (SELECT pg_catalog.count(*) FROM pg_catalog.pg_auth_members m WHERE m.member=r.oid)::integer AS memberships,
  (SELECT pg_catalog.count(*) FROM pg_catalog.pg_auth_members m WHERE m.roleid=r.oid)::integer AS members
  FROM pg_catalog.pg_roles r WHERE r.rolname=ANY($1::text[]) ORDER BY r.rolname COLLATE "C"`,[logins])).rows
 const expected=[...logins].sort().map(name=>({name,login:true,inherit:false,superuser:false,bypassrls:false,createdb:false,createrole:false,replication:false,memberships:1,members:0}))
 if(!isDeepStrictEqual(roles,expected))throw Error('UE_FRESH_CURRENT_OWNED_NATIVE_QA_LOGIN_TOPOLOGY_DRIFT')
 // Keys in PostgreSQL jsonb order, exactly as inspectCatalog reports a role_membership definition.
 return bindings.map(({login,target})=>({kind:'role_membership',id:target+':'+login,definition:{set:true,role:target,admin:false,member:login,grantor:bootstrap,inherit:false}}))
}
/** A genuine current bootstrap receipt plus the whole source catalogue is mandatory. */
export async function issueCanonicalFreshCurrentWitness(plan:V2Plan,client:pg.Client,loginProfile:FreshCurrentLoginProfile='SOURCE_ONLY'):Promise<CanonicalCurrentWitness>{
 if(loginProfile!=='SOURCE_ONLY'&&loginProfile!=='OWNED_NATIVE_QA')throw Error('UE_FRESH_CURRENT_LOGIN_PROFILE_REQUIRED')
 const {asset,digest}=await loadAsset(plan),target=await targetIdentity(client)
 await client.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('UE_BOOTSTRAP_V2'));SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ue-v2-staging-forward-upgrade',0))")
 if((await client.query(ledgerPresenceQuery)).rows[0]?.present!==false)throw Error('UE_FRESH_CURRENT_IS_NOT_HISTORICAL_LEDGER_MODE')
 const receipt=(await client.query(receiptQuery)).rows
 const expected={contract_version:'2.0',source_digest:hash(JSON.stringify(plan)),catalog_digest:catalogDigest(asset.catalogue)}
 if(!isDeepStrictEqual(receipt,[expected]))throw Error('UE_FRESH_CURRENT_BOOTSTRAP_RECEIPT_DRIFT')
 const loginEdges=loginProfile==='OWNED_NATIVE_QA'?await ownedNativeQaLoginEdges(client):[]
 const catalogue=[...asset.catalogue,...loginEdges].sort((a,b)=>`${a.kind}:${a.id}`.localeCompare(`${b.kind}:${b.id}`))
 if(catalogDigest(await inspectCatalog(client))!==catalogDigest(catalogue))throw Error('UE_FRESH_CURRENT_COMPLETE_CATALOGUE_DRIFT')
 await client.query(renderCurrentSql(asset,target,{mode:'fresh',receipt:expected}))
 if(!isDeepStrictEqual((await client.query(receiptQuery)).rows,receipt)||!isDeepStrictEqual(await targetIdentity(client),target))throw Error('UE_FRESH_CURRENT_OBSERVATION_CHANGED')
 return issue('CANONICAL_FRESH_CURRENT',plan,client,asset,digest,target,{receipt:expected,historicalLedger:'ABSENT'},{mode:'fresh',receipt:expected})
}
/** The existing owned fixture may choose this actual installer before adding
 * its restricted runtime logins. Expected objects come only from source. */
export async function installCanonicalCurrentSource(plan:V2Plan,client:pg.Client){
 const {asset}=await loadAsset(plan)
 const installation=await applyV2(client,plan,asset.catalogue)
 await client.query('BEGIN')
 try{
  const witness=await issueCanonicalFreshCurrentWitness(plan,client)
  const envelope=await projectCanonicalCurrentAdmission(plan,witness)
  assertSourceAdmissionEnvelope(envelope,witness,plan,'replay-current')
  await client.query(envelope.sql)
  await client.query('COMMIT')
  return Object.freeze({installation:installation.result,mode:witness.mode,sourcePlanDigest:witness.sourcePlanDigest,sourceInputsDigest:witness.sourceInputsDigest,phaseDigest:witness.phaseDigest,historicalPrefix:null,profile:'OPERATOR_REFERENCE' as const})
 }catch(error){await client.query('ROLLBACK');throw error}
}
export function assertCanonicalCurrentWitness(value:unknown,plan:V2Plan):asserts value is CanonicalCurrentWitness{
 if(!value||typeof value!=='object'||!witnesses.has(value))throw Error('UE_OPAQUE_CANONICAL_CURRENT_WITNESS_REQUIRED')
 const witness=value as CanonicalCurrentWitness,stored=witnesses.get(value)!
 if(stored.plan!==plan||witness.version!==CANONICAL_CURRENT_WITNESS_VERSION||witness.sourcePlanDigest!==hash(JSON.stringify(plan)))throw Error('UE_CANONICAL_CURRENT_WITNESS_PLAN_CHANGED')
 assertCurrentSourceCommitments(plan)
}
/** Current mode is read-only replay. Raw predecessor/mutation stages require a historical witness. */
export async function projectCanonicalCurrentAdmission(plan:V2Plan,witness:unknown,stage:AdmissionStage='replay-current'):Promise<SourceAdmissionEnvelope>{
 assertCanonicalCurrentWitness(witness,plan)
 if(stage!=='replay-current')throw Error('UE_CANONICAL_CURRENT_CANNOT_EXECUTE_HISTORICAL_RAW_STAGE')
 const stored=witnesses.get(witness)!,loaded=await loadAsset(plan)
 if(loaded.digest!==stored.assetSha256)throw Error('UE_CURRENT_ADMISSION_ASSET_CHANGED')
 if(stored.managed)await assertCanonicalManagedForwardExecution(stored.managed,stored.client,managedExecutions.get(stored.managed)!.sourceBundle,'FINAL')
 if(witness.geometryProfileDigest!==sha(JSON.stringify(stored.asset.observations.find(row=>row.name==='complete:geometry')?.rows)))throw Error('UE_CURRENT_ADMISSION_GEOMETRY_PROFILE_CHANGED')
 const envelope=Object.freeze({version:SOURCE_ADMISSION_ENVELOPE_VERSION,family:'case-person-identity' as const,stage,mode:witness.mode,sourcePlanDigest:witness.sourcePlanDigest,sourceInputsDigest:witness.sourceInputsDigest,phaseDigest:witness.phaseDigest,qualifiedScope:Object.freeze({tables:Object.freeze([...stored.asset.scope.tables]),functions:Object.freeze([...stored.asset.scope.functions]),triggers:Object.freeze([...stored.asset.scope.triggers])}),sql:renderCurrentSql(stored.asset,witness.target,stored.metadata)})
 envelopes.set(envelope,{witness,plan,stage});return envelope
}
export function assertSourceAdmissionEnvelope(value:unknown,witness:unknown,plan:V2Plan,stage:AdmissionStage):asserts value is SourceAdmissionEnvelope{
 assertCanonicalCurrentWitness(witness,plan)
 if(!value||typeof value!=='object'||!envelopes.has(value))throw Error('UE_OPAQUE_SOURCE_ADMISSION_ENVELOPE_REQUIRED')
 const saved=envelopes.get(value)!,envelope=value as SourceAdmissionEnvelope
 if(saved.witness!==witness||saved.plan!==plan||saved.stage!==stage||envelope.phaseDigest!==witness.phaseDigest||envelope.sourcePlanDigest!==witness.sourcePlanDigest)throw Error('UE_SOURCE_ADMISSION_ENVELOPE_BINDING_CHANGED')
}

interface ReviewedFile {path:string;sha256:string}
export interface ManagedCurrentInputs {
 baselineManifest:ReviewedFile
 baselineLayout?:ReviewedFile
 currentDump:ReviewedFile
 forwardBundle:ReviewedFile
}
function reviewedBytes(file:ReviewedFile){
 if(!path.isAbsolute(file.path)||!lstatSync(file.path).isFile()||!/^[a-f0-9]{64}$/.test(file.sha256))throw Error('UE_MANAGED_REVIEWED_SOURCE_FILE_REQUIRED')
 const bytes=readFileSync(file.path,'utf8')
 if(sha(bytes)!==file.sha256)throw Error('UE_MANAGED_REVIEWED_SOURCE_FILE_CHANGED')
 return bytes
}
function sameDatabase(a:TargetIdentity,b:TargetIdentity){return ['database','databaseOid','serverStarted','serverVersion'].every(key=>a[key as keyof TargetIdentity]===b[key as keyof TargetIdentity])}
export interface ManagedForwardSourceContext {
 readonly version:'UE_SOURCE_AUTHORIZED_MANAGED_FORWARD/1'
 readonly sourcePlanDigest:string
 readonly sourceBundleDigest:string
 readonly geometryProfileDigest:string
 readonly provenanceDigest:string
}
export interface ManagedForwardExecutionContext {
 readonly version:'UE_BOUND_MANAGED_FORWARD_EXECUTION/1'
 readonly sourcePlanDigest:string
 readonly sourceBundleDigest:string
 readonly geometryProfileDigest:string
 readonly target:Readonly<TargetIdentity>
}
type ManagedClients={catalog:pg.Client;receipt:pg.Client;ledger:pg.Client}
// Enrollment exists only during this module's rolled-back metadata callback.
const originalMetadataReadClients=new WeakSet<object>()
/** A completed, rolled-back original-metadata read is permission for only the
 * executor's fixed owner bridge. It is never an installed/execution witness. */
export interface ManagedForwardInitialMetadataLease {
 readonly version:'UE_ROLLED_BACK_ORIGINAL_METADATA_LEASE/1'
 readonly sourcePlanDigest:string
}
const initialMetadataLeases=new WeakMap<object,{source:ManagedForwardSourceContext;bundleDigest:string;target:TargetIdentity;profile:unknown;state:'ROLLED_BACK'|'CONSUMING'|'CONSUMED';client?:pg.Client;transactionId?:string}>()
// These are the same two immutable metadata relations and column identities
// required by the existing installed-profile purpose. No caller SQL is accepted.
const originalMetadataRelationsQuery=`SELECT n.nspname AS schema,c.relname AS name,pg_catalog.pg_get_userbyid(c.relowner) AS owner,
 c.relkind::text AS kind,c.relrowsecurity AS rls,c.relforcerowsecurity AS force,c.relhasrules AS rules,am.amname AS method,
 ARRAY(SELECT a.attname::text||':'||a.atttypid::text||':'||a.atttypmod::text FROM pg_catalog.pg_attribute a
 WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_am am ON am.oid=c.relam
 WHERE (n.nspname='public' AND c.relname='ue_v2_bootstrap_receipt') OR (n.nspname='drizzle' AND c.relname='__drizzle_migrations') ORDER BY n.nspname,c.relname`
const originalMetadataRelations=[
 {schema:'drizzle',name:'__drizzle_migrations',owner:'uev2admin',kind:'r',rls:false,force:false,rules:false,method:'heap',columns:['id:23:-1','hash:25:-1','created_at:20:-1']},
 {schema:'public',name:'ue_v2_bootstrap_receipt',owner:'ue_v2_owner',kind:'r',rls:false,force:false,rules:false,method:'heap',columns:['singleton:16:-1','contract_version:25:-1','source_digest:25:-1','catalog_digest:25:-1']},
]
export function assertOriginalManagedMetadataRelationRows(rows:unknown){
 if(!isDeepStrictEqual(rows,originalMetadataRelations))throw Error('UE_MANAGED_INITIAL_METADATA_RELATION_SOURCE_DRIFT')
}
async function assertOriginalMetadataRelations(client:pg.Client){assertOriginalManagedMetadataRelationRows((await client.query(originalMetadataRelationsQuery)).rows)}
async function assertOriginalOperator(client:pg.Client){
 const {assertForwardOperator,FORWARD_OPERATOR_QUERY}=await import('./ue-v2-forward-upgrade-runtime')
 return assertForwardOperator((await client.query(FORWARD_OPERATOR_QUERY)).rows[0])
}
async function assertManagedPhaseCatalogue(source:ManagedForwardSourceContext,runtime:pg.Client,bundle:ManagedBundle,phase:'BEFORE'|'FINAL'){
 await assertManagedForwardSource(source,bundle)
 const {readForwardCatalog,forwardDigest,normalizeForwardCatalog,forwardTargetReference}=await import('./ue-v2-forward-upgrade-runtime')
 // BEFORE is the observed managed preimage itself. FINAL is the source reference (target plus
 // retained objects) projected onto the same declared managed PG16 role graph that the
 // post-upgrade verifier enforces: operator-granted source edges, creator and login edges.
 const {projectManagedPg16SourceCatalog}=await import('./ue-managed-pg16-catalog.mjs')
 const expected=phase==='BEFORE'?bundle.before:projectManagedPg16SourceCatalog(forwardTargetReference(bundle).reference,'FINAL')
 if(forwardDigest(normalizeForwardCatalog(await readForwardCatalog(runtime,bundle.catalogQueries)))!==forwardDigest(normalizeForwardCatalog(expected)))throw Error('UE_MANAGED_INITIAL_METADATA_FULL_SOURCE_PREIMAGE_DRIFT')
}
/** The caller supplies a dedicated original-admin connection, never a provider
 * account. Only source checks, fixed GRANT/SET and original-metadata SELECTs
 * run here. Every path rolls back/closes before an opaque lease is published. */
async function withOriginalMetadataRead<T>(source:ManagedForwardSourceContext,runtime:pg.Client,metadata:pg.Client,bundle:ManagedBundle,phase:'BEFORE'|'FINAL',operation:(clients:ManagedClients)=>Promise<T>){
 let transaction=false,value:T|undefined,primary:unknown,runtimeIdentity:TargetIdentity|undefined,profile:Awaited<ReturnType<typeof assertOriginalOperator>>|undefined
 try{
  const saved=await assertManagedForwardSource(source,bundle)
  if(!saved.publishedRecipeValidated||runtime===metadata)throw Error('UE_MANAGED_INITIAL_METADATA_SOURCE_AND_DISTINCT_CLIENT_REQUIRED')
  const runtimeProfile=(await runtime.query("SELECT current_user::text AS actor,session_user::text AS login,(SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname=current_user) AS privileged,(SELECT rolsuper OR rolbypassrls FROM pg_catalog.pg_roles WHERE rolname=session_user) AS login_privileged,current_setting('transaction_read_only') AS read_only,current_setting('transaction_isolation') AS isolation")).rows
  if(runtimeProfile.length!==1||runtimeProfile[0].actor!=='union_eyes_runtime'||runtimeProfile[0].login!=='ue_staging_runtime'||runtimeProfile[0].privileged!==false||runtimeProfile[0].login_privileged!==false||runtimeProfile[0].read_only!=='on'||runtimeProfile[0].isolation!=='repeatable read')throw Error('UE_MANAGED_INITIAL_METADATA_REAL_RUNTIME_REQUIRED')
  runtimeIdentity=await targetIdentity(runtime);const metadataIdentity=await targetIdentity(metadata)
  if(!sameDatabase(runtimeIdentity,metadataIdentity))throw Error('UE_MANAGED_INITIAL_METADATA_WRONG_TARGET')
  profile=await assertOriginalOperator(metadata)
  await assertManagedPhaseCatalogue(source,runtime,bundle,phase)
  await assertOriginalMetadataRelations(metadata)
  await metadata.query('BEGIN');transaction=true
  await metadata.query("SET LOCAL lock_timeout='10s';SET LOCAL statement_timeout='60s';SET LOCAL search_path=pg_catalog,public")
  const {FORWARD_OWNER_SET_BRIDGE_SQL}=await import('./ue-v2-forward-upgrade-runtime')
  await metadata.query(FORWARD_OWNER_SET_BRIDGE_SQL)
  await metadata.query('SET LOCAL ROLE ue_v2_owner')
  await assertOriginalMetadataRelations(metadata)
  await assertOriginalManagedMetadata(saved,{catalog:metadata,receipt:metadata,ledger:metadata},true)
  const clients={catalog:runtime,receipt:metadata,ledger:metadata};originalMetadataReadClients.add(clients)
  try{value=await operation(clients)}finally{originalMetadataReadClients.delete(clients)}
 }catch(error){primary=error}
 finally{
  try{if(transaction)await metadata.query('ROLLBACK');if(profile&&!isDeepStrictEqual(await assertOriginalOperator(metadata),profile))throw Error('UE_MANAGED_INITIAL_METADATA_OPERATOR_PROFILE_CHANGED')}
  catch(error){primary=primary?new AggregateError([primary,error],'UE_MANAGED_INITIAL_METADATA_ROLLBACK_FAILED'):error}
  try{await metadata.end()}
  catch(error){primary=primary?new AggregateError([primary,error],'UE_MANAGED_INITIAL_METADATA_CLOSE_FAILED'):error}
 }
 // A failed rollback never emits a lease, even if disconnect removed the edge.
 if(primary)throw primary
 if(!runtimeIdentity||!profile)throw Error('UE_MANAGED_INITIAL_METADATA_OBSERVATION_INCOMPLETE')
 await assertManagedPhaseCatalogue(source,runtime,bundle,phase)
 return{value:value as T,target:runtimeIdentity,profile}
}
export async function prepareCanonicalManagedForwardInitialMetadataLease(source:ManagedForwardSourceContext,runtime:pg.Client,metadata:pg.Client,bundle:ManagedBundle):Promise<ManagedForwardInitialMetadataLease>{
 const observed=await withOriginalMetadataRead(source,runtime,metadata,bundle,'BEFORE',async()=>undefined)
 const {forwardDigest}=await import('./ue-v2-forward-upgrade-runtime')
 const lease=Object.freeze({version:'UE_ROLLED_BACK_ORIGINAL_METADATA_LEASE/1' as const,sourcePlanDigest:source.sourcePlanDigest})
 initialMetadataLeases.set(lease,{source,bundleDigest:forwardDigest(bundle),target:observed.target,profile:observed.profile,state:'ROLLED_BACK'})
 return lease
}
/** Only the existing executor consumes this one-use closed lease, immediately
 * before its source-fixed bridge. It must freshly bind original metadata on
 * its own transaction after that bridge, before any forward statement. */
export async function consumeCanonicalManagedForwardInitialMetadataLease(source:ManagedForwardSourceContext,lease:ManagedForwardInitialMetadataLease,client:pg.Client,bundle:ManagedBundle){
 const issued=initialMetadataLeases.get(lease),{forwardDigest}=await import('./ue-v2-forward-upgrade-runtime')
 if(!issued||issued.source!==source||issued.state!=='ROLLED_BACK'||issued.bundleDigest!==forwardDigest(bundle))throw Error('UE_OPAQUE_ROLLED_BACK_METADATA_LEASE_REQUIRED')
 issued.state='CONSUMING'
 try{
  await assertManagedForwardSource(source,bundle)
  const target=await targetIdentity(client)
  if(!sameDatabase(issued.target,target)||!isDeepStrictEqual(await assertOriginalOperator(client),issued.profile))throw Error('UE_MANAGED_INITIAL_METADATA_EXECUTION_TARGET_DRIFT')
  // Reuse the exact source target reader: distinct autocommit SELECTs cannot
  // retain one transactionId. Refuse before the executor's fixed GRANT.
  if((await targetIdentity(client)).transactionId!==target.transactionId)throw Error('UE_MANAGED_INITIAL_METADATA_EXPLICIT_TRANSACTION_REQUIRED')
  issued.state='CONSUMED';issued.client=client;issued.transactionId=target.transactionId
 }catch(error){initialMetadataLeases.delete(lease);throw error}
}
export async function bindCanonicalManagedForwardAfterInitialMetadataLease(source:ManagedForwardSourceContext,lease:ManagedForwardInitialMetadataLease,client:pg.Client,bundle:ManagedBundle){
 const issued=initialMetadataLeases.get(lease)
 if(!issued||issued.source!==source||issued.state!=='CONSUMED'||issued.client!==client)throw Error('UE_MANAGED_INITIAL_METADATA_EXECUTION_TRANSACTION_DRIFT')
 // Claim once synchronously, before any asynchronous target/catalogue read.
 initialMetadataLeases.delete(lease)
 if((await targetIdentity(client)).transactionId!==issued.transactionId)throw Error('UE_MANAGED_INITIAL_METADATA_EXECUTION_TRANSACTION_DRIFT')
 await assertOriginalMetadataRelations(client)
 return bindManagedForwardSource(source,{catalog:client,receipt:client,ledger:client},bundle,true)
}
/** Post-commit managed admission uses the real runtime catalogue and an exact
 * original-admin metadata scope. Its temporary SET edge always rolls back. */
export async function withCanonicalManagedForwardFinalMetadataRead<T>(source:ManagedForwardSourceContext,runtime:pg.Client,metadata:pg.Client,bundle:ManagedBundle,operation:(clients:ManagedClients)=>Promise<T>){
 return(await withOriginalMetadataRead(source,runtime,metadata,bundle,'FINAL',operation)).value
}
type ManagedBundle=import('./ue-v2-forward-upgrade-runtime').ForwardUpgradeBundle
type PreparedManagedSource={
 plan:V2Plan;inputs:ManagedCurrentInputs;asset:CurrentAdmissionSourceAsset;assetSha256:string;
 baseline:import('./ue-observed-forward-baseline').ObservedForwardBaseline;bundle:ManagedBundle;freshGeometryArtifactSha256:string;publishedRecipeValidated:boolean;provenanceDigest:string;
 currentSecurity:NonNullable<import('../../../apps/union-eyes/lib/operations/canonical-catalog-admission').CurrentOverlay['currentSecurity']>
}
const managedSources=new WeakMap<object,PreparedManagedSource>()
const managedExecutions=new WeakMap<object,{source:ManagedForwardSourceContext;sourceBundle:ManagedBundle;clients:ManagedClients;operatorTransaction?:true;metadataVerified?:true}>()

/** Source authorization only: reviewed old source + independently constructed current source + exact current planner.
 * No target is queried here and this object is neither an installed witness nor an applied migration prefix. */
async function prepareManagedForwardSourceData(plan:V2Plan,inputs:ManagedCurrentInputs):Promise<{saved:PreparedManagedSource;fresh:CompleteCompanionSourceContext}>{
 const {asset,digest}=await loadAsset(plan)
 const provenanceBytes=readFileSync(new URL('../../../'+MANAGED_PROVENANCE_SOURCE_PATH,import.meta.url),'utf8')
 if(sha(provenanceBytes)!==plan.sourceCommitments[MANAGED_PROVENANCE_SOURCE_PATH])throw Error('UE_MANAGED_SOURCE_PROVENANCE_COMMITMENT_REQUIRED')
 const approved=JSON.parse(provenanceBytes)
 if(approved.version!=='UE_REVIEWED_MANAGED_CURRENT_PROVENANCE/1'||approved.ledgerRows!==40)throw Error('UE_MANAGED_SOURCE_PROVENANCE_VERSION')
 reviewedBytes(inputs.baselineManifest)
 const {loadObservedForwardBaseline,observedLedgerNamespaceCatalog}=await import('./ue-observed-forward-baseline')
 const baseline=loadObservedForwardBaseline(inputs.baselineManifest.path,inputs.baselineManifest.sha256,inputs.baselineLayout)
 if(baseline.manifest.applicationSourceSha!==approved.applicationSourceSha||baseline.manifest.artifactManifest.sha256!==approved.artifactManifestSha256||baseline.manifest.sourcePlan.sha256!==approved.sourcePlanFileSha256||baseline.sourcePlanDigest!==approved.sourcePlanDigest||baseline.metadataFileSha256!==approved.metadataFileSha256||!isDeepStrictEqual(Object.fromEntries(Object.entries(baseline.manifest.files).map(([name,file])=>[name,file.sha256])),approved.files)||!isDeepStrictEqual(baseline.bootstrap,approved.bootstrap)||baseline.ledger.length!==approved.ledgerRows)
  throw Error('UE_MANAGED_SOURCE_BASELINE_NOT_REVIEWED')
 const {retainedForwardProfile,planCanonicalForwardUpgrade,managedCatalogMetadataReadStatement}=await import('./ue-v2-forward-upgrade')
 const {forwardDigest,normalizeForwardCatalog,FORWARD_EVENT_CATALOG_QUERY}=await import('./ue-v2-forward-upgrade-runtime')
 const {RETAINED_AUDIT_CATALOG_QUERY}=await import('./ue-v2-retained-audit-acl')
 const {projectManagedPg16SourceCatalog}=await import('./ue-managed-pg16-catalog.mjs')
 const bundle=JSON.parse(reviewedBytes(inputs.forwardBundle)) as import('./ue-v2-forward-upgrade-runtime').ForwardUpgradeBundle
 if(bundle.version!==1||bundle.sourcePlanDigest!==hash(JSON.stringify(plan)))throw Error('UE_MANAGED_CURRENT_BUNDLE_SOURCE_PLAN_DRIFT')
 // Neither a reviewed path/hash nor target metadata may introduce executable
 // observation SQL or invent the retained predecessor. Rebuild both from the
 // existing shipped inspector and the independently pinned recovered source.
 const expectedQueries:string[]=[]
 await inspectCatalog({query:async(sql:string)=>sql.includes('server_version_num')?{rows:[{version:'160012'}]}:(expectedQueries.push(sql),{rows:[]})} as unknown as pg.Client)
 expectedQueries.push(FORWARD_EVENT_CATALOG_QUERY,RETAINED_AUDIT_CATALOG_QUERY)
 if(!isDeepStrictEqual(bundle.catalogQueries,expectedQueries))throw Error('UE_MANAGED_CURRENT_SOURCE_QUERY_PROGRAMME_DRIFT')
 if(forwardDigest(normalizeForwardCatalog(bundle.before))!==forwardDigest(normalizeForwardCatalog([...projectManagedPg16SourceCatalog(baseline.catalog,'FINAL'),...observedLedgerNamespaceCatalog()])))throw Error('UE_MANAGED_CURRENT_REVIEWED_PREDECESSOR_DRIFT')
 const currentObjects=asset.catalogue.map(object=>{
  // PostgreSQL emits the complete default-ACL definition as text. The existing
  // forward planner preserves that source object without inspecting owner fields.
  if(object.kind==='default_acl'&&typeof object.definition==='string')return object as unknown as UpgradeObject
  if(!object.definition||typeof object.definition!=='object'||Array.isArray(object.definition))throw Error('UE_MANAGED_SOURCE_CATALOGUE_OBJECT_REQUIRED')
  return {...object,definition:object.definition as Record<string,unknown>} satisfies UpgradeObject
 })
 const profile=await retainedForwardProfile(bundle.before,currentObjects,reviewedBytes(inputs.currentDump),{sourceCatalogue:baseline.catalog})
 const statements=[...profile.prefix,...await planCanonicalForwardUpgrade({before:bundle.before,after:profile.target,dump:profile.dump}),...profile.suffix]
 if(forwardDigest(bundle.target)!==forwardDigest(profile.target)||forwardDigest(bundle.statements)!==forwardDigest(statements))throw Error('UE_MANAGED_CURRENT_BUNDLE_NOT_SOURCE_PRODUCED')
 const predecessorBytes=readFileSync(new URL('../../../'+PREDECESSOR_GEOMETRY_SOURCE_PATH,import.meta.url),'utf8')
 if(!/^[a-f0-9]{64}$/.test(plan.sourceCommitments[PREDECESSOR_GEOMETRY_SOURCE_PATH]??'')||sha(predecessorBytes)!==plan.sourceCommitments[PREDECESSOR_GEOMETRY_SOURCE_PATH])
  throw Error('UE_MANAGED_PREDECESSOR_GEOMETRY_SOURCE_COMMITMENT_REQUIRED')
 const {currentSecurityProjection,currentSecurityInspectionSource}=await import('./union-eyes-current-security-programs')
 const freshSecurity=currentSecurityInspectionSource(plan,await currentSecurityProjection(plan))
 const fresh=freshSecurity.completeCompanionSource
 if(!fresh)throw Error('UE_MANAGED_COMPLETE_CURRENT_SOURCE_REQUIRED')
 const predecessor=JSON.parse(predecessorBytes) as IndependentPredecessorGeometry
 const metadataPrefix=managedCatalogMetadataReadStatement(bundle.before,bundle.target)
 if(!metadataPrefix||!predecessor.managedMetadataSource||predecessor.managedMetadataSource.prefixSqlSha256!==sha(metadataPrefix.sql)||
  predecessor.managedMetadataSource.querySha256!==sha(CATALOG_INSTALLED_PROFILE_CATALOG_QUERY)||
  catalogInstalledProfileViolations(predecessor.managedMetadataSource.privileges).length)
  throw Error('UE_MANAGED_METADATA_INDEPENDENT_SOURCE_PROOF_REQUIRED')
 const completeCompanionSource=await createManagedCompanionSourceContext(fresh,{
  predecessor,predecessorSha256:sha(predecessorBytes),
  baseline:{manifestSha256:baseline.manifestSha256,sourcePlanDigest:baseline.sourcePlanDigest,
   schemaSqlSha256:baseline.manifest.files['schema.sql'].sha256,restoreSqlSha256:baseline.manifest.files['schema-restore.sql'].sha256},
  before:bundle.before,statements:bundle.statements,
 })
 const geometry=await assertCompleteCompanionGeometrySource(completeCompanionSource)
 const selectedAsset:CurrentAdmissionSourceAsset={...asset,observations:asset.observations.map(row=>row.name==='complete:geometry'?{...row,rows:geometry.tables as unknown as Row[]}:row.name==='complete:installed-profile-privileges'?{...row,rows:predecessor.managedMetadataSource!.privileges}:row)}
 const saved:PreparedManagedSource={plan,inputs:structuredClone(inputs),asset:selectedAsset,assetSha256:digest,baseline:freezeSource(baseline),bundle:freezeSource(bundle),
  freshGeometryArtifactSha256:fresh.geometryArtifactSha256,publishedRecipeValidated:false,
  provenanceDigest:sha(JSON.stringify({baselineManifestSha256:baseline.manifestSha256,metadataSourceSha256:baseline.metadataFileSha256,
   predecessorGeometrySha256:sha(predecessorBytes),freshAdmissionSourceSha256:digest,managedGeometrySha256:completeCompanionSource.geometryArtifactSha256})),
  currentSecurity:freezeSource({...freshSecurity,completeCompanionSource})}
 return {saved,fresh}
}

/** Only this execution preparation path consumes a published installed recipe and
 * enrolls an opaque source context. The authoring API below returns pure data only. */
export async function prepareCanonicalManagedForwardSource(plan:V2Plan,inputs:ManagedCurrentInputs):Promise<ManagedForwardSourceContext>{
 const {saved,fresh}=await prepareManagedForwardSourceData(plan,inputs)
 const complete=saved.currentSecurity.completeCompanionSource!
 if(plan.sourceCommitments[MANAGED_INSTALLED_PROFILE_SOURCE_PATH]){
  const published=await buildInstalledCompanionSourceProof(plan)
  await attachInstalledCompanionSourceProof(fresh,published)
  const recipe=JSON.parse(published.managed!.recipeArtifactBytes) as ManagedInstalledProfileRecipe
  if(recipe.managedGeometryArtifactSha256!==complete.geometryArtifactSha256)throw Error('UE_MANAGED_PUBLISHED_RECIPE_NOT_CURRENT_FORWARD_SOURCE')
  saved.publishedRecipeValidated=true
 }
 const {forwardDigest}=await import('./ue-v2-forward-upgrade-runtime')
 const context:ManagedForwardSourceContext=Object.freeze({version:'UE_SOURCE_AUTHORIZED_MANAGED_FORWARD/1',sourcePlanDigest:hash(JSON.stringify(plan)),
  sourceBundleDigest:forwardDigest(saved.bundle),geometryProfileDigest:complete.geometryArtifactSha256,provenanceDigest:saved.provenanceDigest})
 managedSources.set(context,saved)
 return context
}

async function assertManagedForwardSource(context:ManagedForwardSourceContext,bundle:ManagedBundle){
 const saved=managedSources.get(context)
 if(!saved||context.version!=='UE_SOURCE_AUTHORIZED_MANAGED_FORWARD/1')throw Error('UE_OPAQUE_MANAGED_FORWARD_SOURCE_REQUIRED')
 const {forwardDigest}=await import('./ue-v2-forward-upgrade-runtime')
 if(context.sourcePlanDigest!==hash(JSON.stringify(saved.plan))||context.sourceBundleDigest!==forwardDigest(bundle)||context.sourceBundleDigest!==forwardDigest(saved.bundle))
  throw Error('UE_MANAGED_FORWARD_SOURCE_OR_BUNDLE_CHANGED')
 assertCurrentSourceCommitments(saved.plan)
 for(const input of Object.values(saved.inputs))reviewedBytes(input)
 const loaded=await loadAsset(saved.plan)
 if(loaded.digest!==saved.assetSha256)throw Error('UE_MANAGED_FRESH_SOURCE_ASSET_CHANGED')
 const complete=saved.currentSecurity.completeCompanionSource!
 await assertCompleteCompanionGeometrySource(complete)
 if(complete.geometryArtifactSha256!==context.geometryProfileDigest)throw Error('UE_MANAGED_WHOLE_GEOMETRY_PROFILE_CHANGED')
 return saved
}
/** The receipt and original ledger have different owners. One savepoint scopes
 * fixed source roles and restores the caller's owner/search_path even on SQL
 * refusal. Every read stays on the actual write transaction, including locks. */
async function readManagedOperatorMetadata(client:pg.Client){
 const identity=(await client.query<{actor:string;login:string}>("SELECT current_user::text AS actor,session_user::text AS login")).rows
 if(identity.length!==1||identity[0].actor!=='ue_v2_owner'||identity[0].login!=='uev2admin')throw Error('UE_MANAGED_METADATA_OPERATOR_OWNER_CONTEXT_REQUIRED')
 await client.query('SAVEPOINT ue_managed_metadata_observation')
 let failed=false,failure:unknown
 try{
  await client.query('SET LOCAL search_path=pg_catalog,public')
  const receipt=(await client.query(receiptQuery)).rows
  await client.query('SET LOCAL ROLE uev2admin')
  const ledger=(await client.query('SELECT id,hash,created_at FROM drizzle.__drizzle_migrations ORDER BY id')).rows
  return {receipt,ledger}
 }catch(error){failed=true;failure=error;throw error}
 finally{
  try{await client.query('ROLLBACK TO SAVEPOINT ue_managed_metadata_observation');await client.query('RELEASE SAVEPOINT ue_managed_metadata_observation')}
  catch(restoreError){
   if(failed)throw new AggregateError([failure,restoreError],'UE_MANAGED_METADATA_OBSERVATION_RESTORE_FAILED',{cause:failure})
   throw restoreError
  }
 }
}
async function assertOriginalManagedMetadata(saved:PreparedManagedSource,clients:ManagedClients,operatorTransaction?:true){
 const {receipt,ledger}=operatorTransaction
  ?await readManagedOperatorMetadata(clients.catalog)
  :originalMetadataReadClients.has(clients)
   ?await readManagedOperatorMetadata(clients.receipt)
   :{receipt:(await clients.receipt.query(receiptQuery)).rows,ledger:(await clients.ledger.query('SELECT id,hash,created_at FROM drizzle.__drizzle_migrations ORDER BY id')).rows}
 if(saved.baseline.ledger.length!==40||!isDeepStrictEqual(receipt,[saved.baseline.bootstrap])||!isDeepStrictEqual(ledger,saved.baseline.ledger))
  throw Error('UE_MANAGED_ORIGINAL_BOOTSTRAP_OR_LEDGER_CHANGED')
}

/** Actual original metadata and one live target/transaction bind source authorization before any DDL.
 * A serialized object, mode/environment flag, new receipt, or catalogue observation cannot select a profile. */
export async function bindCanonicalManagedForwardSource(context:ManagedForwardSourceContext,clients:ManagedClients,bundle:ManagedBundle):Promise<ManagedForwardExecutionContext>{
 return bindManagedForwardSource(context,clients,bundle)
}
async function bindManagedForwardSource(context:ManagedForwardSourceContext,clients:ManagedClients,bundle:ManagedBundle,operatorTransaction?:true):Promise<ManagedForwardExecutionContext>{
 const saved=await assertManagedForwardSource(context,bundle)
 if(!saved.publishedRecipeValidated)throw Error('UE_MANAGED_PUBLISHED_INSTALLED_RECIPE_REQUIRED_BEFORE_EXECUTION')
 await clients.catalog.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('UE_BOOTSTRAP_V2'));SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ue-v2-staging-forward-upgrade',0))")
 const target=await targetIdentity(clients.catalog)
 if(!sameDatabase(target,await targetIdentity(clients.receipt))||!sameDatabase(target,await targetIdentity(clients.ledger)))throw Error('UE_MANAGED_CURRENT_CLIENT_TARGET_MISMATCH')
 await assertOriginalManagedMetadata(saved,clients,operatorTransaction)
 if(!isDeepStrictEqual(await targetIdentity(clients.catalog),target))throw Error('UE_MANAGED_FORWARD_TRANSACTION_CHANGED_DURING_BINDING')
 const bound:ManagedForwardExecutionContext=Object.freeze({version:'UE_BOUND_MANAGED_FORWARD_EXECUTION/1',sourcePlanDigest:context.sourcePlanDigest,
  sourceBundleDigest:context.sourceBundleDigest,geometryProfileDigest:context.geometryProfileDigest,target:Object.freeze(target)})
 managedExecutions.set(bound,{source:context,sourceBundle:saved.bundle,clients,operatorTransaction})
 return bound
}

/** The initial pre-GRANT binding already proved actual original metadata and
 * bound this operator transaction. Once its existing owner SET bridge is open,
 * replace every metadata port with this same connection and read it all again.
 * The provider-bound context is invalidated rather than reused after DDL. */
export async function rebindCanonicalManagedForwardTransaction(context:ManagedForwardExecutionContext,client:pg.Client,bundle:ManagedBundle):Promise<ManagedForwardExecutionContext>{
 const bound=managedExecutions.get(context)
 if(!bound||bound.clients.catalog!==client||bound.operatorTransaction)throw Error('UE_OPAQUE_MANAGED_INITIAL_EXECUTION_REQUIRED')
 if(!isDeepStrictEqual(await targetIdentity(client),context.target))throw Error('UE_MANAGED_FORWARD_TARGET_TRANSACTION_OR_PROFILE_CHANGED')
 managedExecutions.delete(context)
 const rebound=await bindManagedForwardSource(bound.source,{catalog:client,receipt:client,ledger:client},bundle,true)
 return rebound
}

/** After fixed role-bridge cleanup, metadata has already been verified in the
 * owner window. Recheck every source/input commitment and exact TX identity;
 * this narrower assertion cannot issue an installed witness or admission. */
export async function assertCanonicalManagedForwardCleanup(context:ManagedForwardExecutionContext,client:pg.Client,bundle:ManagedBundle){
 const bound=managedExecutions.get(context)
 if(!bound||bound.clients.catalog!==client||!bound.operatorTransaction||!bound.metadataVerified)throw Error('UE_MANAGED_VERIFIED_WRITE_TRANSACTION_REQUIRED')
 const saved=await assertManagedForwardSource(bound.source,bundle)
 if(!saved.publishedRecipeValidated)throw Error('UE_MANAGED_PUBLISHED_INSTALLED_RECIPE_REQUIRED_BEFORE_EXECUTION')
 const identity=(await client.query<{actor:string;login:string}>("SELECT current_user::text AS actor,session_user::text AS login")).rows
 if(identity.length!==1||identity[0].actor!=='uev2admin'||identity[0].login!=='uev2admin')throw Error('UE_MANAGED_CLEANUP_OPERATOR_CONTEXT_REQUIRED')
 if(context.sourcePlanDigest!==bound.source.sourcePlanDigest||context.sourceBundleDigest!==bound.source.sourceBundleDigest||context.geometryProfileDigest!==bound.source.geometryProfileDigest||!isDeepStrictEqual(await targetIdentity(client),context.target))throw Error('UE_MANAGED_FORWARD_TARGET_TRANSACTION_OR_PROFILE_CHANGED')
}

/** Used at both executor phases and by installed witness/envelope issuance; source and original metadata are rechecked. */
export async function assertCanonicalManagedForwardExecution(context:ManagedForwardExecutionContext,client:pg.Client,bundle:ManagedBundle,phase:'RESTORE_OPEN'|'FINAL'){
 const bound=managedExecutions.get(context)
 if(!bound||context.version!=='UE_BOUND_MANAGED_FORWARD_EXECUTION/1'||bound.clients.catalog!==client||!['RESTORE_OPEN','FINAL'].includes(phase))
  throw Error('UE_OPAQUE_MANAGED_FORWARD_EXECUTION_REQUIRED')
 const saved=await assertManagedForwardSource(bound.source,bundle)
 if(!saved.publishedRecipeValidated)throw Error('UE_MANAGED_PUBLISHED_INSTALLED_RECIPE_REQUIRED_BEFORE_EXECUTION')
 if(context.sourcePlanDigest!==bound.source.sourcePlanDigest||context.sourceBundleDigest!==bound.source.sourceBundleDigest||
  context.geometryProfileDigest!==bound.source.geometryProfileDigest||!isDeepStrictEqual(await targetIdentity(client),context.target))
  throw Error('UE_MANAGED_FORWARD_TARGET_TRANSACTION_OR_PROFILE_CHANGED')
 if(!sameDatabase(context.target,await targetIdentity(bound.clients.receipt))||!sameDatabase(context.target,await targetIdentity(bound.clients.ledger)))
  throw Error('UE_MANAGED_CURRENT_CLIENT_TARGET_MISMATCH')
 await assertOriginalManagedMetadata(saved,bound.clients,bound.operatorTransaction)
 if(!isDeepStrictEqual(await targetIdentity(client),context.target))throw Error('UE_MANAGED_FORWARD_TARGET_TRANSACTION_CHANGED_AFTER_METADATA')
 if(bound.operatorTransaction&&phase==='RESTORE_OPEN')bound.metadataVerified=true
 return saved.currentSecurity
}

/** A managed installed witness is issued only after full exact admission under the source-authorized whole profile. */
export async function issueCanonicalManagedCurrentWitness(plan:V2Plan,clients:ManagedClients,inputs:ManagedCurrentInputs):Promise<CanonicalCurrentWitness>{
 const source=await prepareCanonicalManagedForwardSource(plan,inputs),saved=managedSources.get(source)!
 const execution=await bindCanonicalManagedForwardSource(source,clients,saved.bundle)
 const {verifyForwardTarget}=await import('./ue-v2-forward-upgrade-runtime')
 const verified=await verifyForwardTarget(clients.catalog,saved.bundle,'FINAL',execution)
 await clients.catalog.query(renderCurrentSql(saved.asset,execution.target,{mode:'managed',receipt:saved.baseline.bootstrap,ledger:saved.baseline.ledger}))
 await assertCanonicalManagedForwardExecution(execution,clients.catalog,saved.bundle,'FINAL')
 return issue('CANONICAL_MANAGED_CURRENT',plan,clients.catalog,saved.asset,saved.assetSha256,execution.target,
  {baselineManifestSha256:saved.baseline.manifestSha256,metadataSourceSha256:saved.baseline.metadataFileSha256,
   forwardBundleSha256:inputs.forwardBundle.sha256,managedSourceProvenanceDigest:source.provenanceDigest,
   geometryProfileDigest:source.geometryProfileDigest,originalBootstrap:saved.baseline.bootstrap,ledgerRows:saved.baseline.ledger.length,
   qualification:verified,historicalExecutionWitness:false},
  {mode:'managed',receipt:saved.baseline.bootstrap,ledger:saved.baseline.ledger},execution)
}


/** Authoring entrypoint only: existing reviewed source inputs plus independently source-created old geometry/metadata ACL.
 * Returns public schema metadata and source hashes; no private path, observed target input, credential or business row. */
export async function createManagedInstalledProfileSourceRecipe(plan:V2Plan,inputs:ManagedCurrentInputs):Promise<ManagedInstalledProfileRecipe>{
 const {saved}=await prepareManagedForwardSourceData(plan,inputs)
 const complete=saved.currentSecurity.completeCompanionSource!
 const predecessorBytes=readFileSync(new URL('../../../'+PREDECESSOR_GEOMETRY_SOURCE_PATH,import.meta.url),'utf8')
 const predecessor=JSON.parse(predecessorBytes) as IndependentPredecessorGeometry
 return {version:'UE_SOURCE_MANAGED_INSTALLED_PROFILE_PG16/1',postgresMajor:16,currentInputs:saved.asset.inputs,
  freshGeometryArtifactSha256:saved.freshGeometryArtifactSha256,predecessorGeometryArtifactSha256:sha(predecessorBytes),
  geometryInputs:{baseline:{manifestSha256:saved.baseline.manifestSha256,sourcePlanDigest:saved.baseline.sourcePlanDigest,
    schemaSqlSha256:saved.baseline.manifest.files['schema.sql'].sha256,restoreSqlSha256:saved.baseline.manifest.files['schema-restore.sql'].sha256},
   before:saved.bundle.before.map(({kind,id})=>({kind,id})),
   statements:pendingReminderGeometrySourceStatements(saved.bundle.before,saved.bundle.target,saved.bundle.statements)},
  managedGeometryArtifactSha256:complete.geometryArtifactSha256,
  originalMetadata:{receiptDigest:installedReceiptSourceDigest(saved.baseline.bootstrap),metadataDigest:installedOriginalMetadataSourceDigest(saved.baseline.bootstrap,saved.baseline.ledger),
   ledgerRows:40,metadataSourceSha256:saved.baseline.metadataFileSha256},
  metadataPrivileges:structuredClone(predecessor.managedMetadataSource!.privileges),
 }
}

/** Publish only source-committed proof bytes into the existing application catalogue overlay. */
export async function buildInstalledCompanionSourceProof(plan:V2Plan):Promise<InstalledCompanionSourceProof>{
 const {asset}=await loadAsset(plan)
 const proof:InstalledCompanionSourceProof={sourcePlanDigest:hash(JSON.stringify(plan)),freshReceiptDigest:installedReceiptSourceDigest({
  contract_version:'2.0',source_digest:hash(JSON.stringify(plan)),catalog_digest:catalogDigest(asset.catalogue)})}
 const read=(name:string)=>{
  const bytes=readFileSync(new URL('../../../'+name,import.meta.url),'utf8')
  if(!/^[a-f0-9]{64}$/.test(plan.sourceCommitments[name]??'')||sha(bytes)!==plan.sourceCommitments[name])throw Error('UE_INSTALLED_PROFILE_COMMITTED_SOURCE_REQUIRED:'+name)
  return bytes
 }
 if(!plan.sourceCommitments[MANAGED_INSTALLED_PROFILE_SOURCE_PATH]||!plan.sourceCommitments[PREDECESSOR_GEOMETRY_SOURCE_PATH])throw Error('UE_PACKAGED_COMPLETE_FRESH_AND_MANAGED_SOURCE_PROFILES_REQUIRED')
 {
  const recipeArtifactBytes=read(MANAGED_INSTALLED_PROFILE_SOURCE_PATH),predecessorArtifactBytes=read(PREDECESSOR_GEOMETRY_SOURCE_PATH)
  const approved=JSON.parse(read(MANAGED_PROVENANCE_SOURCE_PATH))
  if(approved.version!=='UE_REVIEWED_MANAGED_CURRENT_PROVENANCE/1'||approved.ledgerRows!==40)throw Error('UE_INSTALLED_MANAGED_APPROVED_ORIGINAL_SOURCE_REQUIRED')
  proof.managed={recipeArtifactBytes,recipeArtifactSha256:sha(recipeArtifactBytes),predecessorArtifactBytes,predecessorArtifactSha256:sha(predecessorArtifactBytes),
   approvedOriginalSource:{sourcePlanDigest:approved.sourcePlanDigest,schemaSqlSha256:approved.files['schema.sql'],restoreSqlSha256:approved.files['schema-restore.sql'],
    receiptDigest:installedReceiptSourceDigest(approved.bootstrap),metadataSourceSha256:approved.metadataFileSha256,ledgerRows:40}}

 }
 return proof
}
