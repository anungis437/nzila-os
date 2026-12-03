/** Canonical current-state replay precedes every historical-ledger mutation.
 * A bootstrap receipt never becomes a fabricated applied migration prefix. */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import {createRequire} from 'node:module'

const receiptPresenceSql="SELECT EXISTS(SELECT FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_class c ON c.relnamespace=n.oid WHERE n.nspname='public' AND c.relname='ue_v2_bootstrap_receipt' AND c.relkind='r') AS present"
const receiptSql='SELECT contract_version,source_digest,catalog_digest FROM public.ue_v2_bootstrap_receipt WHERE singleton=true'
let loading=false
function loadSource(repoRoot){
 assert(path.isAbsolute(repoRoot),'UE_CANONICAL_CURRENT_ABSOLUTE_SOURCE_ROOT_REQUIRED')
 assert(!loading,'UE_CANONICAL_CURRENT_SOURCE_LOADER_BUSY')
 loading=true
 const previous=process.env.TSX_TSCONFIG_PATH
 try{
  process.env.TSX_TSCONFIG_PATH=path.join(repoRoot,'apps/union-eyes/tsconfig.json')
  const load=createRequire(path.join(repoRoot,'package.json'))('tsx/cjs/api').require
  const source=load(path.join(repoRoot,'apps/union-eyes/scripts/bootstrap-v2/source.ts'),import.meta.url)
  const producer=load(path.join(repoRoot,'tooling/scripts/lib/union-eyes-current-admission-source.ts'),import.meta.url)
  const plan=JSON.parse(fs.readFileSync(path.join(repoRoot,'docs/union-eyes/bootstrap-v2/UE_CANONICAL_SCHEMA_V2_SOURCE_PLAN.json'),'utf8'))
  for(const name of ['tooling/scripts/lib/union-eyes-canonical-current-replay.mjs','tooling/scripts/lib/union-eyes-current-admission-source.ts',producer.CURRENT_ADMISSION_SOURCE_PATH,producer.MANAGED_PROVENANCE_SOURCE_PATH])
   assert(/^[a-f0-9]{64}$/.test(plan.sourceCommitments?.[name]??''),'UE_CANONICAL_CURRENT_SOURCE_COMMITMENT_REQUIRED')
  source.assertCurrentSourceCommitments(plan)
  return {plan,producer,source}
 }finally{
  if(previous===undefined)delete process.env.TSX_TSCONFIG_PATH
  else process.env.TSX_TSCONFIG_PATH=previous
  loading=false
 }
}

/** This entrypoint owns its metadata-only transaction and must be called before
 * extension installation, ledger creation, or raw platform/scoped execution.
 * Only the actual absence of a canonical receipt relation permits that path. */
export async function replayCanonicalCurrentIfPresent(client,{repoRoot,managedInputs,managedClients}={}){
 const presence=(await client.query(receiptPresenceSql)).rows
 assert(presence.length===1&&typeof presence[0].present==='boolean','UE_CANONICAL_RECEIPT_PRESENCE_REQUIRED')
 if(!presence[0].present)return null
 if(managedClients)assert(managedClients.catalog===client,'UE_CANONICAL_CURRENT_TRANSACTION_CLIENT_REQUIRED')
 const {plan,producer,source}=loadSource(repoRoot)
 const receipt=(await (managedClients?.receipt??client).query(receiptSql)).rows
 assert(receipt.length===1,'UE_CANONICAL_EXISTING_RECEIPT_REQUIRED_NO_RAW_FALLBACK')
 const fresh=receipt[0].source_digest===source.hash(JSON.stringify(plan))
 if(!fresh&&!managedInputs)throw Error('UE_CANONICAL_MANAGED_FORWARD_REVIEWED_PROOF_REQUIRED_NO_RAW_FALLBACK')
 await client.query('BEGIN')
 try{
  const witness=fresh
   ?await producer.issueCanonicalFreshCurrentWitness(plan,client)
   :await producer.issueCanonicalManagedCurrentWitness(plan,managedClients??{catalog:client,receipt:client,ledger:client},managedInputs)
  const envelope=await producer.projectCanonicalCurrentAdmission(plan,witness,'replay-current')
  producer.assertSourceAdmissionEnvelope(envelope,witness,plan,'replay-current')
  await client.query(envelope.sql)
  source.assertCurrentSourceCommitments(plan)
  await client.query('COMMIT')
  return Object.freeze({mode:witness.mode,sourcePlanDigest:witness.sourcePlanDigest,phaseDigest:witness.phaseDigest,historicalPrefix:null,applied:0,appliedTags:Object.freeze([]),canonicalCurrentReplayed:true})
 }catch(error){
  await client.query('ROLLBACK')
  throw error
 }
}
