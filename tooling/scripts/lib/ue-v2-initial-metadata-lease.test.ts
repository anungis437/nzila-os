/** Pure authority refusals. Real original-admin grant/read/rollback and full
 * preservation remain in the existing owned managed proof, never mocked green. */
import assert from 'node:assert/strict'
import test from 'node:test'
import type pg from 'pg'
import {assertOriginalManagedMetadataRelationRows,prepareCanonicalManagedForwardInitialMetadataLease,consumeCanonicalManagedForwardInitialMetadataLease,type ManagedForwardSourceContext,type ManagedForwardInitialMetadataLease} from './union-eyes-current-admission-source'
import type {ForwardUpgradeBundle} from './ue-v2-forward-upgrade-runtime'
const source={version:'UE_SOURCE_AUTHORIZED_MANAGED_FORWARD/1'} as ManagedForwardSourceContext
const bundle={} as ForwardUpgradeBundle
const exact=()=>[
 {schema:'drizzle',name:'__drizzle_migrations',owner:'uev2admin',kind:'r',rls:false,force:false,rules:false,method:'heap',columns:['id:23:-1','hash:25:-1','created_at:20:-1']},
 {schema:'public',name:'ue_v2_bootstrap_receipt',owner:'ue_v2_owner',kind:'r',rls:false,force:false,rules:false,method:'heap',columns:['singleton:16:-1','contract_version:25:-1','source_digest:25:-1','catalog_digest:25:-1']},
]
test('fixed metadata relations retain the existing owner and type identities',()=>assertOriginalManagedMetadataRelationRows(exact()))
test('foreign owners views rules RLS storage or column identities cannot precede an owner bridge',()=>{
 const mutations:Array<(rows:ReturnType<typeof exact>)=>void>=[rows=>{rows[0].owner='ue_v2_owner'},rows=>{rows[1].kind='v'},rows=>{rows[1].rules=true},rows=>{rows[1].rls=true},rows=>{rows[0].method='other'},rows=>{rows[0].columns[0]='id:25:-1'},rows=>{rows.pop()}];for(const mutation of mutations){const rows=exact();mutation(rows);assert.throws(()=>assertOriginalManagedMetadataRelationRows(rows),/RELATION_SOURCE_DRIFT/)}
})
test('a fabricated initial lease is rejected before any executor query or GRANT',async()=>{
 let queried=0;const client={query:async()=>{queried++;throw Error('Query must not execute')}} as unknown as pg.Client
 await assert.rejects(consumeCanonicalManagedForwardInitialMetadataLease(source,{version:'UE_ROLLED_BACK_ORIGINAL_METADATA_LEASE/1',sourcePlanDigest:'a'.repeat(64)} as ManagedForwardInitialMetadataLease,client,bundle),/OPAQUE_ROLLED_BACK_METADATA_LEASE_REQUIRED/)
 assert.equal(queried,0)
})
test('a fabricated SOURCE context cannot query or grant and its dedicated metadata connection closes',async()=>{
 let queried=0,closed=0;const metadata={query:async()=>{queried++;throw Error('Query must not execute')},end:async()=>{closed++}} as unknown as pg.Client
 await assert.rejects(prepareCanonicalManagedForwardInitialMetadataLease(source,{} as pg.Client,metadata,bundle),/OPAQUE_MANAGED_FORWARD_SOURCE_REQUIRED/)
 assert.equal(queried,0);assert.equal(closed,1)
})
