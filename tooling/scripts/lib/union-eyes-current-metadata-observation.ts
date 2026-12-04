/** Pure source renderer for the existing fixed metadata purpose. It issues no witness or execution context. */
import {createHash} from 'node:crypto'
import {CATALOG_INSTALLED_PROFILE_QUERY,CATALOG_INSTALLED_TARGET_QUERY} from '../../../apps/union-eyes/db/auth/catalog-installed-profile-source'
export interface CurrentAdmissionTargetIdentity {database:string;databaseOid:string;serverStarted:string;serverVersion:number;transactionId:string}
export const CURRENT_ADMISSION_TARGET_QUERY=`SELECT pg_catalog.current_database() AS database,(SELECT oid::text FROM pg_catalog.pg_database WHERE datname=pg_catalog.current_database()) AS "databaseOid",pg_catalog.to_char(pg_catalog.pg_postmaster_start_time() AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US') AS "serverStarted",pg_catalog.current_setting('server_version_num')::int AS "serverVersion",pg_catalog.pg_current_xact_id()::text AS "transactionId"`
type Receipt={contract_version:string;source_digest:string;catalog_digest:string}
type Ledger=readonly {id:number;hash:string;created_at:string}[]
const sha=(value:string)=>createHash('sha256').update(value).digest('hex')
export function installedReceiptSourceDigest(receipt:Receipt){
 return sha(['UE_RECEIPT_METADATA/1',receipt.contract_version,receipt.source_digest,receipt.catalog_digest].join('\n'))
}
export function installedOriginalMetadataSourceDigest(receipt:Receipt,ledger:Ledger){
 return sha(['UE_INSTALLED_METADATA/1',installedReceiptSourceDigest(receipt),String(ledger.length),ledger.map(row=>`${row.id}:${row.hash}:${row.created_at}`).join('\n')].join('\n'))
}
const json=(value:unknown)=>`pg_catalog.convert_from(pg_catalog.decode('${Buffer.from(JSON.stringify(value),'utf8').toString('base64')}','base64'),'UTF8')::jsonb`
/** Expected values come from the validated original source; actual metadata stays behind its guarded purpose. */
export function managedCurrentMetadataObservationSource(receipt:Receipt,ledger:Ledger,target:CurrentAdmissionTargetIdentity){
 if(ledger.length!==40)throw Error('UE_MANAGED_CURRENT_COMPLETE_ORIGINAL_METADATA_REQUIRED')
 return {name:'receipt:retained-fixed-purpose',sql:`SELECT installed.proof-'target' AS metadata
 FROM (${CATALOG_INSTALLED_PROFILE_QUERY}) installed CROSS JOIN (${CATALOG_INSTALLED_TARGET_QUERY}) current_target
 WHERE installed.proof->'target'=current_target.target
 AND (SELECT pg_catalog.to_jsonb(identity) FROM (${CURRENT_ADMISSION_TARGET_QUERY}) identity)=${json(target)}`,
 rows:[{metadata:{version:'UE_FIXED_INSTALLED_SOURCE_PROOF/1',receiptRows:1,receiptDigest:installedReceiptSourceDigest(receipt),ledgerPresent:true,ledgerRows:40,metadataDigest:installedOriginalMetadataSourceDigest(receipt,ledger)}}]}
}
