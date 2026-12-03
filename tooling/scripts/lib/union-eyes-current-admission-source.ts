/** Source-created current metadata and opaque current-state witnesses.
 * These modes never manufacture historical migration prefixes or execute raw migrations. */
import {createHash} from 'node:crypto'
import {readFileSync,lstatSync} from 'node:fs'
import path from 'node:path'
import {isDeepStrictEqual} from 'node:util'
import type pg from 'pg'
import type {UpgradeObject} from './ue-v2-forward-upgrade'
import {assertCurrentSourceCommitments,hash,type V2Plan} from '../../../apps/union-eyes/scripts/bootstrap-v2/source'
import {applyV2,catalogDigest,inspectCatalog,type CatalogObject} from '../../../apps/union-eyes/scripts/bootstrap-v2/installer'
import {admissionQueries} from '../../../apps/union-eyes/lib/operations/catalog-admission-core.mjs'
import {CANONICAL_AUTH_QUERIES} from '../../../apps/union-eyes/lib/operations/canonical-catalog-admission'
import {SECURITY_COMPANION_POLICY_CATALOG_QUERY} from './union-eyes-security-companion-contract'
import {tableGeometryCatalogQuery} from './union-eyes-table-geometry'
import {INSTALLER_OWNER_CONTEXT_QUERY} from '../../../apps/union-eyes/db/auth/installer-owner-context'
import {completeCompanionContextInputs} from './union-eyes-companion-source-context'
import {sourceObservationValueSql} from './union-eyes-source-observation-spellings'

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
type CurrentMetadataBinding={mode:'fresh';receipt:Row}|{mode:'managed';receipt:Row;ledger:Row[]}
interface TargetIdentity {database:string;databaseOid:string;serverStarted:string;serverVersion:number;transactionId:string}
export interface CanonicalCurrentWitness {
 readonly version:typeof CANONICAL_CURRENT_WITNESS_VERSION
 readonly mode:CurrentMode
 readonly sourcePlanDigest:string
 readonly sourceInputsDigest:string
 readonly phaseDigest:string
 readonly historicalPrefix:null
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
const witnesses=new WeakMap<object,{plan:V2Plan;client:pg.Client;asset:CurrentAdmissionSourceAsset;assetSha256:string;metadata:CurrentMetadataBinding}>()
const envelopes=new WeakMap<object,{witness:CanonicalCurrentWitness;plan:V2Plan;stage:AdmissionStage}>()
const sha=(v:string)=>createHash('sha256').update(v).digest('hex')
const sorted=(values:readonly string[])=>[...values].sort()
const targetQuery=`SELECT pg_catalog.current_database() AS database,(SELECT oid::text FROM pg_catalog.pg_database WHERE datname=pg_catalog.current_database()) AS "databaseOid",pg_catalog.to_char(pg_catalog.pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') AS "serverStarted",pg_catalog.current_setting('server_version_num')::int AS "serverVersion",pg_catalog.pg_current_xact_id()::text AS "transactionId"`
const receiptQuery='SELECT contract_version,source_digest,catalog_digest FROM public.ue_v2_bootstrap_receipt WHERE singleton=true'
const ledgerPresenceQuery="SELECT EXISTS(SELECT FROM pg_namespace n JOIN pg_class c ON c.relnamespace=n.oid WHERE n.nspname='drizzle' AND c.relname='__drizzle_migrations') AS present"

/** Both constructor and consumer use the same fixed read-only statement identities. */
export function currentAdmissionObservationQueries(scope:readonly string[]) {
 return [...admissionQueries.map(q=>({name:'public:'+q.name,sql:q.sql})),
  ...Object.entries(CANONICAL_AUTH_QUERIES).map(([name,sql])=>({name:'auth:'+name,sql})),
  {name:'complete:policies',sql:SECURITY_COMPANION_POLICY_CATALOG_QUERY},
  {name:'complete:geometry',sql:tableGeometryCatalogQuery(scope)},
  {name:'complete:topology',sql:INSTALLER_OWNER_CONTEXT_QUERY},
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
 const asset=JSON.parse(bytes) as CurrentAdmissionSourceAsset,{inputs,scope}=await sourceInputs(plan)
 if(asset.version!==CURRENT_ADMISSION_SOURCE_VERSION||asset.postgresMajor!==16||!isDeepStrictEqual(asset.inputs,inputs)||!isDeepStrictEqual(asset.scope,scope)||!Array.isArray(asset.catalogue)||!asset.catalogue.length)
  throw Error('UE_CURRENT_ADMISSION_SOURCE_INPUTS_DRIFT')
 const queries=currentAdmissionObservationQueries(scope.tables)
 if(!Array.isArray(asset.observations)||asset.observations.length!==queries.length||asset.observations.some((q,i)=>q.name!==queries[i].name||q.sql!==queries[i].sql||!Array.isArray(q.rows)))
  throw Error('UE_CURRENT_ADMISSION_EXACT_SOURCE_QUERIES_REQUIRED')
 return {asset,digest}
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
  :[{name:'receipt:retained-original',sql:receiptQuery,rows:[metadata.receipt]},{name:'receipt:retained-ledger',sql:'SELECT id,hash,created_at FROM drizzle.__drizzle_migrations ORDER BY id',rows:metadata.ledger}]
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
function issue(mode:CurrentMode,plan:V2Plan,client:pg.Client,asset:CurrentAdmissionSourceAsset,assetSha256:string,target:TargetIdentity,provenance:unknown,metadata:CurrentMetadataBinding):CanonicalCurrentWitness{
 const sourcePlanDigest=hash(JSON.stringify(plan)),sourceInputsDigest=sha(JSON.stringify(asset.inputs))
 const witness=Object.freeze({version:CANONICAL_CURRENT_WITNESS_VERSION,mode,sourcePlanDigest,sourceInputsDigest,phaseDigest:sha(JSON.stringify({mode,sourcePlanDigest,sourceInputsDigest,target,provenance})),historicalPrefix:null,target:Object.freeze(target)})
 witnesses.set(witness,{plan,client,asset,assetSha256,metadata});return witness
}
/** A genuine current bootstrap receipt plus the whole source catalogue is mandatory. */
export async function issueCanonicalFreshCurrentWitness(plan:V2Plan,client:pg.Client):Promise<CanonicalCurrentWitness>{
 const {asset,digest}=await loadAsset(plan),target=await targetIdentity(client)
 await client.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('UE_BOOTSTRAP_V2'));SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ue-v2-staging-forward-upgrade',0))")
 if((await client.query(ledgerPresenceQuery)).rows[0]?.present!==false)throw Error('UE_FRESH_CURRENT_IS_NOT_HISTORICAL_LEDGER_MODE')
 const receipt=(await client.query(receiptQuery)).rows
 const expected={contract_version:'2.0',source_digest:hash(JSON.stringify(plan)),catalog_digest:catalogDigest(asset.catalogue)}
 if(!isDeepStrictEqual(receipt,[expected]))throw Error('UE_FRESH_CURRENT_BOOTSTRAP_RECEIPT_DRIFT')
 if(catalogDigest(await inspectCatalog(client))!==expected.catalog_digest)throw Error('UE_FRESH_CURRENT_COMPLETE_CATALOGUE_DRIFT')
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
/** Existing source/archive provenance is not a historical applied prefix.
 * The existing managed target verifier remains mandatory; neither a caller flag nor a new receipt blesses it. */
export async function issueCanonicalManagedCurrentWitness(plan:V2Plan,clients:{catalog:pg.Client;receipt:pg.Client;ledger:pg.Client},inputs:ManagedCurrentInputs):Promise<CanonicalCurrentWitness>{
 const {asset,digest}=await loadAsset(plan)
 const provenanceBytes=readFileSync(new URL('../../../'+MANAGED_PROVENANCE_SOURCE_PATH,import.meta.url),'utf8')
 if(sha(provenanceBytes)!==plan.sourceCommitments[MANAGED_PROVENANCE_SOURCE_PATH])throw Error('UE_MANAGED_SOURCE_PROVENANCE_COMMITMENT_REQUIRED')
 const approved=JSON.parse(provenanceBytes)
 if(approved.version!=='UE_REVIEWED_MANAGED_CURRENT_PROVENANCE/1')throw Error('UE_MANAGED_SOURCE_PROVENANCE_VERSION')
 reviewedBytes(inputs.baselineManifest)
 const {loadObservedForwardBaseline,observedLedgerNamespaceCatalog}=await import('./ue-observed-forward-baseline')
 const baseline=loadObservedForwardBaseline(inputs.baselineManifest.path,inputs.baselineManifest.sha256)
 if(baseline.manifest.applicationSourceSha!==approved.applicationSourceSha||baseline.manifest.artifactManifest.sha256!==approved.artifactManifestSha256||baseline.manifest.sourcePlan.sha256!==approved.sourcePlanFileSha256||baseline.sourcePlanDigest!==approved.sourcePlanDigest||baseline.metadataFileSha256!==approved.metadataFileSha256||!isDeepStrictEqual(Object.fromEntries(Object.entries(baseline.manifest.files).map(([name,file])=>[name,file.sha256])),approved.files)||!isDeepStrictEqual(baseline.bootstrap,approved.bootstrap)||baseline.ledger.length!==approved.ledgerRows)
  throw Error('UE_MANAGED_SOURCE_BASELINE_NOT_REVIEWED')
 const {retainedForwardProfile,planCanonicalForwardUpgrade}=await import('./ue-v2-forward-upgrade')
 const {verifyForwardTarget,forwardDigest,normalizeForwardCatalog,FORWARD_EVENT_CATALOG_QUERY}=await import('./ue-v2-forward-upgrade-runtime')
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
 const profile=retainedForwardProfile(bundle.before,currentObjects,reviewedBytes(inputs.currentDump))
 const statements=[...profile.prefix,...await planCanonicalForwardUpgrade({before:bundle.before,after:profile.target,dump:profile.dump}),...profile.suffix]
 if(forwardDigest(bundle.target)!==forwardDigest(profile.target)||forwardDigest(bundle.statements)!==forwardDigest(statements))throw Error('UE_MANAGED_CURRENT_BUNDLE_NOT_SOURCE_PRODUCED')
 const target=await targetIdentity(clients.catalog)
 if(!sameDatabase(target,await targetIdentity(clients.receipt))||!sameDatabase(target,await targetIdentity(clients.ledger)))throw Error('UE_MANAGED_CURRENT_CLIENT_TARGET_MISMATCH')
 await clients.catalog.query("SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('UE_BOOTSTRAP_V2'));SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('ue-v2-staging-forward-upgrade',0))")
 const observeMetadata=async()=>{
  const receipt=(await clients.receipt.query(receiptQuery)).rows
  const ledger=(await clients.ledger.query('SELECT id,hash,created_at FROM drizzle.__drizzle_migrations ORDER BY id')).rows
  if(!isDeepStrictEqual(receipt,[baseline.bootstrap])||!isDeepStrictEqual(ledger,baseline.ledger))throw Error('UE_MANAGED_ORIGINAL_BOOTSTRAP_OR_LEDGER_CHANGED')
 }
 await observeMetadata()
 const verified=await verifyForwardTarget(clients.catalog,bundle,'FINAL')
 await clients.catalog.query(renderCurrentSql(asset,target,{mode:'managed',receipt:baseline.bootstrap,ledger:baseline.ledger}))
 await observeMetadata()
 if(!isDeepStrictEqual(await targetIdentity(clients.catalog),target))throw Error('UE_MANAGED_CURRENT_TRANSACTION_OR_TARGET_CHANGED')
 return issue('CANONICAL_MANAGED_CURRENT',plan,clients.catalog,asset,digest,target,{baselineManifestSha256:baseline.manifestSha256,metadataSourceSha256:baseline.metadataFileSha256,forwardBundleSha256:inputs.forwardBundle.sha256,originalBootstrap:baseline.bootstrap,ledgerRows:baseline.ledger.length,qualification:verified,historicalExecutionWitness:false},{mode:'managed',receipt:baseline.bootstrap,ledger:baseline.ledger})
}
